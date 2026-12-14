// Meu Financeiro — service worker v2
// - App (html/js/css/ícones): rede primeiro, cache como reserva => atualizações chegam sozinhas, e funciona offline.
// - vendor/ (Tesseract, idioma português, pdf.js): cache primeiro, pois são arquivos grandes que não mudam.
const VERSION = 'meu-financeiro-v2.2.2';          // troque ao publicar arquivos novos do app
const VENDOR = 'meu-financeiro-vendor-v1';       // leitor offline: só troque se mexer na pasta vendor/
const SHELL = [
  './', './index.html', './app.js', './ocr.js', './parser.js',
  './manifest.webmanifest', './icon-192.png', './icon-512.png', './icon-maskable-512.png'
];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(VERSION).then(c => c.addAll(SHELL)));
  self.skipWaiting();
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    // guarda os arquivos do leitor offline que estavam em caches de versões antigas
    const vend = await caches.open(VENDOR);
    for (const k of await caches.keys()) {
      if (k === VERSION || k === VENDOR) continue;
      const old = await caches.open(k);
      for (const req of await old.keys()) {
        if (new URL(req.url).pathname.includes('/vendor/') && !(await vend.match(req))) {
          const res = await old.match(req);
          if (res) await vend.put(req, res);
        }
      }
      await caches.delete(k);
    }
  })());
  self.clients.claim();
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;

  if (url.pathname.includes('/vendor/')) {
    event.respondWith(
      caches.match(req).then(hit => hit || fetch(req).then(res => {
        if (res && res.status === 200) { const copy = res.clone(); caches.open(VENDOR).then(c => c.put(req, copy)); }
        return res;
      }))
    );
    return;
  }

  event.respondWith(
    fetch(req).then(res => {
      if (res && res.status === 200 && res.type === 'basic') { const copy = res.clone(); caches.open(VERSION).then(c => c.put(req, copy)); }
      return res;
    }).catch(() =>
      caches.match(req, { ignoreSearch: true }).then(hit => hit || (req.mode === 'navigate' ? caches.match('./index.html') : Response.error()))
    )
  );
});
