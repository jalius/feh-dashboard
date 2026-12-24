/* Offline copy of the live dashboard. Online, the newest page is always fetched first, so an update shows on the next
 * reload; with no signal (or none within WAIT_MS) the saved copy opens instead. Only the files below are handled:
 * everything else on the site goes straight to the network. If index.html ever loads another file, add it here. */
const CACHE = 'feh-live-1', WAIT_MS = 2500;
const FILES = ['index.html', 'readiness.js', 'manifest.webmanifest', 'icon-180.png', 'icon-192.png', 'icon-512.png'];
const at = f => new URL(f, self.registration.scope).href;

self.addEventListener('install', e => {
  self.skipWaiting();
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES.map(f => new Request(at(f), { cache: 'no-cache' })))));
});
self.addEventListener('activate', e => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k.startsWith('feh-live-') && k !== CACHE) await caches.delete(k);
  await self.clients.claim();
})()));

/* The page and its rules file must come from the same place: a new page with old rules (or the reverse) would judge the pack
 * wrongly. So the page decides, and its files follow it. */
let saved = false;                          // the page was opened from the saved copy
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  const url = e.request.url.split(/[?#]/)[0];
  const key = url === self.registration.scope ? at('index.html') : url;
  if (!FILES.some(f => at(f) === key) || /analysis\.html/.test(e.request.referrer || '')) return;
  const page = key === at('index.html');
  const fresh = fetch(key, { cache: 'no-store' }).then(async r => {
    if (!r.ok || r.redirected) throw new Error('not the dashboard');       // an error or sign-in page never replaces the copy
    const copy = r.clone(); await (await caches.open(CACHE)).put(key, copy);
    return r;
  });
  e.waitUntil(fresh.catch(() => {}));                                      // a slow answer still updates the copy
  e.respondWith((async () => {
    if (!page && saved) { const c = await caches.match(key); if (c) return c; }
    const late = new Promise((_, no) => setTimeout(no, page ? WAIT_MS : 15000, new Error('slow')));
    try { const r = await Promise.race([fresh, late]); if (page) saved = false; return r; }
    catch (err) { const c = await caches.match(key); if (page) saved = !!c; return c || fresh; }
  })());
});
