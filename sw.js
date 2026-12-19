/* 坚守阵地复刻版 · Service Worker
   策略：页面导航网络优先（拿到新版就换），静态资源缓存优先后台更新；/api/ 一律不缓存。
   发版时 deploy/release.sh 会把 fr-<版本> 换掉，旧缓存自动清理。 */
const CACHE = 'fr-1.0.67';
const SHELL = ['./', './icon-192.png', './icon-512.png', './assets/sprite-atlas.png'];

self.addEventListener('install', e => {
  e.waitUntil((async () => {
    const c = await caches.open(CACHE);
    /* 逐个 add，单个失败不影响整体（图集在某些部署里可能由 nginx 单独提供） */
    await Promise.all(SHELL.map(u => c.add(new Request(u, { cache: 'reload' })).catch(() => {})));
    self.skipWaiting();
  })());
});

self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;
  if (url.pathname.includes('/api/')) return;          // 榜单/账号永远走网络

  if (req.mode === 'navigate') {
    e.respondWith((async () => {
      try {
        const net = await Promise.race([
          fetch(req),
          new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 4000))
        ]);
        const c = await caches.open(CACHE);
        c.put('./', net.clone()).catch(() => {});
        return net;
      } catch (err) {
        const c = await caches.open(CACHE);
        return (await c.match('./')) || (await c.match(req)) || Response.error();
      }
    })());
    return;
  }

  e.respondWith((async () => {
    const c = await caches.open(CACHE);
    const hit = await c.match(req);
    const netP = fetch(req).then(r => { if (r && r.ok) c.put(req, r.clone()).catch(() => {}); return r; }).catch(() => null);
    return hit || (await netP) || Response.error();
  })());
});
