// Servis çalışanı: uygulamanın kabuğunu saklar, bağlantı yokken de açılmasını sağlar.
// Sunucu istekleri (/api) hiçbir zaman önbelleğe alınmaz: skor her zaman canlı veridir.
const CACHE = 'dart-gecesi-v1'

// Uygulamanın yayınlandığı klasör: alan adının kökü ("/") ya da bir alt klasör ("/dart/")
const BASE = new URL('./', self.location).pathname
const SHELL = BASE
const ASSETS = `${BASE}assets/`

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll([SHELL, `${BASE}manifest.webmanifest`, `${BASE}favicon.svg`]))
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

// Her açılışta sayfa, yüklediği dosyaların listesini gönderir: hepsi saklanır,
// listede olmayan eski sürüm dosyaları (adında özet taşıyan assets/ dosyaları) silinir.
self.addEventListener('message', (event) => {
  const urls = event.data && event.data.type === 'cache' && Array.isArray(event.data.urls) ? event.data.urls : []
  const wanted = urls.filter((u) => typeof u === 'string' && sameOriginFile(new URL(u, self.location.origin))).map((u) => new URL(u, self.location.origin).href)
  if (wanted.length === 0) return
  event.waitUntil(
    caches.open(CACHE).then(async (cache) => {
      await Promise.allSettled(wanted.map((u) => cache.add(u)))
      if (!wanted.some((u) => new URL(u).pathname.startsWith(ASSETS))) return
      const keep = new Set(wanted)
      for (const request of await cache.keys()) {
        if (new URL(request.url).pathname.startsWith(ASSETS) && !keep.has(request.url)) await cache.delete(request)
      }
    }),
  )
})

self.addEventListener('fetch', (event) => {
  const { request } = event
  const url = new URL(request.url)
  if (request.method !== 'GET' || !sameOriginFile(url)) return
  if (request.mode === 'navigate') {
    // Sayfa: önce ağ (yeni sürüm hemen gelsin), ağ yoksa saklanan kabuk
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok) caches.open(CACHE).then((cache) => cache.put(SHELL, response.clone()))
          return response.clone()
        })
        .catch(() => caches.match(SHELL).then((hit) => hit || Response.error())),
    )
    return
  }
  // Dosyalar: saklanan varsa hemen o; arkada yenisi alınır. Adında özet olan dosyalar zaten değişmez.
  event.respondWith(
    caches.match(request).then((hit) => {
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
