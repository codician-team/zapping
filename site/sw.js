// Zapping service worker: lets the installed app open without a connection.
//
// Rules, in order:
//   - Anything that is not a same-origin GET is left alone.
//   - The mint's API is never cached. A stale answer from a mint is worse
//     than no answer.
//   - Fonts never change, so they are served from the cache first.
//   - Everything else is fetched from the network when there is one, and the
//     copy in the cache is used only when there is not. A new version of the
//     site therefore shows up on the next load, with no stale pages.
//
// Hand-over and request links carry their secrets after the "#", which is
// never sent in a request, so they cannot end up in this cache.

const VERSION = "zapping-shell-v12";
const SHELL = [
  "/", "/poll/", "/cash/", "/heist/", "/play/", "/audit/", "/paper/", "/use-cases/", "/survey/", "/pay/", "/tip/", "/app/", "/widgets/", "/gift/", "/legal/",
  "/css/zap.css", "/css/heist.css", "/css/poll.css",
  "/js/core.js", "/js/ui.js", "/js/purse.js", "/js/wallet.js", "/js/audit.js", "/js/guilloche.js", "/js/medallion.js", "/js/prove-worker.js", "/js/gift.js", "/js/widgets.js", "/js/pay.js", "/js/tip.js", "/js/cases.js", "/vendor/qrcode.js",
  "/js/member.js", "/js/poll/ballot.js", "/js/poll/room.js", "/js/poll/ring.js", "/js/poll/ask.js", "/js/poll/page.js", "/js/poll/home.js", "/js/poll/picture.js",
  "/js/heist/page.js", "/js/heist/teaser.js", "/js/heist/web.js", "/js/heist/curves.js", "/js/heist/toymint.js", "/js/heist/cracker.js", "/js/heist/crack-worker.js", "/js/heist/crack.wasm",
  "/fonts/bodoni-normal-latin.woff2", "/fonts/bodoni-italic-latin.woff2",
  "/fonts/newsreader-normal-latin.woff2", "/fonts/newsreader-italic-latin.woff2",
  "/fonts/martian-normal-latin.woff2",
  "/favicon.svg", "/manifest.webmanifest", "/icons/icon-192.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(VERSION).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

// Pages are kept under their plain path. Links to polls, notes and payment
// codes carry a secret after the "#", and it must not be stored with them.
const plain = (request) => { const u = new URL(request.url); return u.origin + u.pathname; };

async function networkFirst(request) {
  const cache = await caches.open(VERSION);
  try {
    const fresh = await fetch(request);
    if (fresh.ok && fresh.type === "basic") cache.put(plain(request), fresh.clone());
    return fresh;
  } catch (err) {
    const kept = await cache.match(plain(request));
    if (kept) return kept;
    if (request.mode === "navigate") {
      const home = await cache.match("/play/");
      if (home) return home;
    }
    throw err;
  }
}

async function cacheFirst(request) {
  const cache = await caches.open(VERSION);
  const kept = await cache.match(request);
  if (kept) return kept;
  const fresh = await fetch(request);
  if (fresh.ok) cache.put(request, fresh.clone());
  return fresh;
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/api/")) return;
  event.respondWith(url.pathname.startsWith("/fonts/") ? cacheFirst(request) : networkFirst(request));
});
