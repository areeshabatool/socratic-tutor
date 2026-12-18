/* Socratic Tutor service worker, served from /sw.js so it controls the whole site.
   It caches ONLY the app shell (the offline page, styles, script, icons, quotes) so the
   app opens fast. Nothing under /api/ is ever cached: the tutor always uses the network.
   Bump CACHE_VERSION whenever the shell changes so every device gets the update. */
var CACHE_VERSION = "v11";
var CACHE = "tutor-shell-" + CACHE_VERSION;
var OFFLINE_URL = "/offline";
var SHELL = [
  OFFLINE_URL,
  "/static/css/app.css",
  "/static/js/app.js",
  "/static/js/tour.js",
  "/static/data/quotes.json",
  "/static/manifest.webmanifest",
  "/static/icons/icon-192.png",
  "/static/icons/icon-512.png",
  "/static/icons/icon-maskable-512.png",
  "/static/icons/apple-touch-icon.png",
  "/static/icons/favicon-32.png"
];

self.addEventListener("install", function (event) {
  event.waitUntil(
    caches.open(CACHE)
      .then(function (cache) { return cache.addAll(SHELL); })
      .then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener("activate", function (event) {
  event.waitUntil(
    caches.keys()
      .then(function (keys) {
        return Promise.all(keys.map(function (key) {
          if (key.indexOf("tutor-shell-") === 0 && key !== CACHE) return caches.delete(key);
          return null;
        }));
      })
      .then(function () { return self.clients.claim(); })
  );
});

function isShell(url) {
  return SHELL.indexOf(url.pathname) !== -1;
}

self.addEventListener("fetch", function (event) {
  var req = event.request;
  if (req.method !== "GET") return;                    // posts (chat, voice, PIN) go straight out
  var url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.indexOf("/api/") === 0) return;     // never cached: always the network

  if (req.mode === "navigate") {
    // Pages: the network first (always the latest), the friendly offline page without internet.
    event.respondWith(
      fetch(req).catch(function () {
        return caches.match(OFFLINE_URL);
      })
    );
    return;
  }

  if (!isShell(url)) return;                           // anything else: the network, uncached
  // Shell files: answer from the cache at once, refresh the copy in the background.
  event.respondWith(
    caches.open(CACHE).then(function (cache) {
      return cache.match(req, { ignoreSearch: true }).then(function (cached) {
        var fresh = fetch(req).then(function (res) {
          if (res.ok) cache.put(req, res.clone());
          return res;
        });
        if (cached) {
          fresh.catch(function () { return null; });
          return cached;
        }
        return fresh;
      });
    })
  );
});
