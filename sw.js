// Servis çalışanı: uygulamanın kabuğunu saklar, bağlantı yokken de açılmasını sağlar.
// Sunucu istekleri (/api) hiçbir zaman önbelleğe alınmaz: skor her zaman canlı veridir.
const CACHE = 'dart-gecesi-v1'

// Uygulamanın yayınlandığı klasör: alan adının kökü ("/") ya da bir alt klasör ("/dart/")
const BASE = new URL('./', self.location).pathname
const SHELL = BASE
const ASSETS = `${BASE}assets/`
// Yeni sürümün sayfası, gerektirdiği dosyalar da saklanana kadar burada bekler; ancak ondan sonra kabuğun yerine geçer.
// Hemen geçseydi ve dosyalar gelmeden bağlantı kopsaydı, bağlantısız açılışta kabuk telefonda olmayan dosyaları isterdi.
const NEXT = `${BASE}__sonraki-kabuk`

const isAsset = (u) => new URL(u).pathname.startsWith(ASSETS)

/** Bir sayfanın (HTML) gösterdiği sürüm dosyaları: assets/ altındaki betik ve stil adresleri */
const assetsOf = (html) =>
  [...html.matchAll(/(?:src|href)="([^"]+)"/g)]
    .map((m) => new URL(m[1], new URL(BASE, self.location.origin)))
    .filter((u) => u.origin === self.location.origin && u.pathname.startsWith(ASSETS))
    .map((u) => u.href)

// Önbelleği değiştiren işler sırayla yürür: iki sekmenin işleri iç içe geçip birbirinin dosyasını silmesin,
// bekleyen sayfa yazılmadan terfiye bakılmasın
let queue = Promise.resolve()
const inTurn = (work) => (queue = queue.then(work, work))

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then(async (cache) => {
        // Kabuk yalnızca ilk kurulumda buradan saklanır. Bu dosya güncellenip yeniden kurulurken eski kabuk yerinde
        // kalır: yeni sayfa, öbür sürüm geçişlerindeki gibi dosyaları saklandıktan sonra kabuk olur.
        const have = await cache.match(SHELL)
        await cache.addAll([...(have ? [] : [SHELL]), `${BASE}manifest.webmanifest`, `${BASE}favicon.svg`])
        // Devralınan kabuğun dosyalarından eksik olan varsa şimdi tamamlanır (önceki sürümün çalışanı kabuğu
        // dosyalarını beklemeden yazıyordu). Alınamazsa kurulum yine tamamlanır; sayfa açıldıkça saklanırlar.
        const need = have ? assetsOf(await have.text()) : []
        await Promise.allSettled(need.map((u) => cache.match(u, { ignoreVary: true }).then((hit) => hit || cache.add(u))))
      })
      .then(() => self.skipWaiting()),
  )
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  )
})

const sameOriginFile = (url) => url.origin === self.location.origin && url.pathname.startsWith(BASE) && !url.pathname.startsWith('/api/')

// Her açılışta sayfa, yüklediği dosyaların listesini gönderir: hepsi saklanır.
// Bekleyen sayfa, kendi gösterdiği dosyaların hepsi saklandıysa kabuğun yerine geçer. Ölçü sayfanın kendi
// dosyalarıdır, bu iletinin listesi değil: ileti başka bir sekmeden, başka bir sürümden gelmiş olabilir.
// Kabuk gerçekten değiştiyse (yeni sürüm) eski sürümlerin dosyaları silinir; değişmediyse hiçbir şey silinmez:
// bir ekranda kullanılıp saklanmış yazı tipi ya da sonradan yüklenen parça, bu açılışta istenmedi diye gitmesin.
self.addEventListener('message', (event) => {
  const urls = event.data && event.data.type === 'cache' && Array.isArray(event.data.urls) ? event.data.urls : []
  const wanted = urls.filter((u) => typeof u === 'string' && sameOriginFile(new URL(u, self.location.origin))).map((u) => new URL(u, self.location.origin).href)
  if (wanted.length === 0) return
  event.waitUntil(
    inTurn(async () => {
      const cache = await caches.open(CACHE)
      await Promise.allSettled(wanted.map((u) => cache.add(u)))
      const next = await cache.match(NEXT)
      if (!next) return
      const html = await next.clone().text()
      const needs = assetsOf(html)
      const have = await Promise.all(needs.map((u) => cache.match(u, { ignoreVary: true })))
      if (needs.length === 0 || !have.every(Boolean)) return
      const shell = await cache.match(SHELL)
      const changed = !shell || (await shell.text()) !== html
      await cache.put(SHELL, next)
      await cache.delete(NEXT)
      if (!changed) return
      const keep = new Set([...wanted, ...needs])
      for (const request of await cache.keys()) {
        if (isAsset(request.url) && !keep.has(request.url)) await cache.delete(request)
      }
    }),
  )
})

self.addEventListener('fetch', (event) => {
  const { request } = event
  const url = new URL(request.url)
  if (request.method !== 'GET' || !sameOriginFile(url)) return
  if (request.mode === 'navigate') {
    // Sayfa: önce ağ (yeni sürüm hemen gelsin), ağ yoksa saklanan kabuk.
    // Gelen sayfa beklemeye alınır; dosyaları saklanınca kabuk olur (yukarıdaki 'message').
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone()
            const kept = inTurn(() => caches.open(CACHE).then((cache) => cache.put(NEXT, copy)))
            try {
              event.waitUntil(kept)
            } catch {
              // Olay kapanmışsa iş yine sürer; yalnızca çalışanın o ana kadar uyanık kalması garanti edilmez
            }
          }
          return response
        })
        .catch(() => caches.match(SHELL).then((hit) => hit || Response.error())),
    )
    return
  }
  // Dosyalar: saklanan varsa hemen o; arkada yenisi alınır. Adında özet olan dosyalar zaten değişmez.
  // Eşleşme yalnızca adrese bakar: sunucu "Vary" başlığı gönderiyorsa sayfanın isteğiyle saklarken yapılan
  // isteğin başlıkları tutmayabilir ve saklanan dosya bağlantı yokken bulunamazdı.
  event.respondWith(
    caches.match(request, { ignoreVary: true }).then((hit) => {
      const fresh = fetch(request)
        .then((response) => {
          if (response.ok) caches.open(CACHE).then((cache) => cache.put(request, response.clone()))
          return response.clone()
        })
        .catch(() => hit || Response.error())
      return hit || fresh
    }),
  )
})
