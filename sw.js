// SW_BUILD is stamped at BUILD time as "<UTC timestamp>-<short commit>"
// (e.g. '20261003T1432Z-f4aef4f') by the swBuildStamp plugin in
// vite.config.mjs, which replaces the '__SW_BUILD__' placeholder below. Do
// not hand-edit it. The commit is GITHUB_SHA in CI (the commit actually
// deployed) or `git rev-parse --short HEAD` locally (+ "-dirty" for
// uncommitted changes). Stamping at build time, not commit time, means no
// per-clone git-hook setup can be forgotten: an earlier pre-commit-hook
// design silently stopped stamping on a clone without
// `core.hooksPath` configured, freezing this value for weeks.
//
// It exists because the browser's service-worker update check only detects
// a new version by byte-diffing THIS file's own content against what's
// currently registered — it does not look inside files this script imports.
// A new stamp per build guarantees the bytes change, so the "Update Now"
// banner (index.html's registration script -> init.js's initUpdateBanner)
// fires, and CACHE_NAME changes, so the previous build's cache is dropped
// on activation.
//
// This is also the app's only version concept shown to humans: the
// home-page footer and export metadata both read it straight out of Cache
// Storage (see js/app.js's getRunningBuild()) rather than duplicating it in
// a separately maintained constant.
//
// The app's shell assets (this list, below) are all precached, including
// the lazily imported lightbox chunks, so a new worker silently taking over
// mid-session has always been low-risk here. The gated-activation pattern
// below (waiting worker + SKIP_WAITING message on user consent) is adopted
// for predictability of *when* control transfers, not because that was an
// active bug for this app's architecture.
const SW_BUILD = '__SW_BUILD__';

const CACHE_NAME = `plant-asset-${SW_BUILD}`;

// The app shell — every hashed build asset (JS/CSS bundle, HTML, icons,
// manifest, vendor scripts) plus its precache revision. Injected at build
// time by vite-plugin-pwa's `injectManifest` strategy, which replaces this
// exact placeholder expression with a literal array derived from the real
// Vite output — so unlike the hand-maintained list this used to be, it can
// never drift out of sync with what actually got built.
const PRECACHE = self.__WB_MANIFEST.map(entry =>
  (typeof entry === 'string' ? { url: entry, revision: null } : entry));
const SCOPE = self.registration.scope;
const INDEX_URL = new URL('index.html', SCOPE).href;
const SHELL_URLS = new Set(PRECACHE.map(entry => new URL(entry.url, SCOPE).href));

// Every precached file must come from THIS build. A plain cache.addAll() used
// to let the browser answer from its HTTP cache, and GitHub Pages sends HTML
// with max-age=600: after a deploy the new worker could precache the
// previous build's index.html, whose hashed bundle the deploy had deleted.
// Once "Update Now" activated the new worker (deleting the old cache), the
// page loaded that old HTML, its script 404'd, and the app was blank. So:
// bypass the HTTP cache (cache: 'reload'), add the precache revision as a
// query string so a CDN edge can't answer with a stale copy either, and check
// that the index.html we got only points at bundles in this build's list.
async function fetchShellEntry({ url, revision }) {
  const fetchUrl = new URL(url, SCOPE);
  if (revision) fetchUrl.searchParams.set('__WB_REVISION__', revision);
  let response = await fetch(fetchUrl, { cache: 'reload' });
  if (!response.ok) throw new Error(`precache: ${url} returned ${response.status}`);
  // A redirected response can't be used to answer a navigation.
  if (response.redirected) {
    response = new Response(await response.blob(),
      { status: response.status, statusText: response.statusText, headers: response.headers });
  }
  if (new URL(url, SCOPE).href === INDEX_URL) {
    const html = await response.clone().text();
    for (const [asset] of html.matchAll(/assets\/[^"'\s?#)]+\.(?:js|css)/g)) {
      if (!SHELL_URLS.has(new URL(asset, SCOPE).href)) {
        throw new Error(`precache: index.html is from another build (${asset} is not in this one)`);
      }
    }
  }
  return response;
}

// Pre-cache the full app shell on install. Everything is fetched before
// anything is written, so if any file fails the install fails with nothing
// cached: no banner, the current version keeps running, and the next update
// check (on focus, or hourly) tries again.
//
// Deliberately does NOT call
// self.skipWaiting() here — a new worker parks in the `waiting` state until
// the page's "Update Now" banner sends it a SKIP_WAITING message (see the
// 'message' handler below), so activation only happens once the user has
// actually consented. (A first-ever install, with no existing controller in
// scope, still activates immediately on its own — skipWaiting() only matters
// for forcing takeover while an old worker is still controlling open tabs.)
self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const responses = await Promise.all(PRECACHE.map(fetchShellEntry));
    const cache = await caches.open(CACHE_NAME);
    await Promise.all(PRECACHE.map((entry, i) => cache.put(new URL(entry.url, SCOPE).href, responses[i])));
  })());
});

// Delete caches from previous SW versions on activate. clients.claim() here
// is what makes 'controllerchange' fire promptly on an already-open tab once
// this worker activates — without it the reload-on-consent flow in
// index.html would have nothing reliable to hook into until the tab's next
// navigation. Under the gated-activation pattern this only runs after the
// user has consented (via SKIP_WAITING below) or all old-version tabs have
// closed, so it's no longer "taking control before consent."
self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(
        keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k))
      ))
      .then(() => self.clients.claim())
  );
});

// The page's "Update Now" button sends this once the user has consented to
// activating a waiting update (see index.html's registration script and
// js/init.js's initUpdateBanner).
self.addEventListener('message', event => {
  if (event.data?.type === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return;
  if (!event.request.url.startsWith(self.location.origin)) return;

  // The app shell is served from this build's cache only and is never
  // revalidated: a new build always comes with a new worker and cache.
  // Revalidating used to write the NEXT build's index.html into this build's
  // cache, pointing at bundles this cache doesn't have (a blank page offline).
  // Opening the app (scope root or index.html, any query) gets the precached
  // index.html, so the page and its bundles always come from the same build.
  const url = new URL(event.request.url);
  const path = url.origin + url.pathname;
  const shellKey = event.request.mode === 'navigate' && (path === SCOPE || path === INDEX_URL)
    ? INDEX_URL
    : SHELL_URLS.has(event.request.url) ? event.request.url : null;
  if (shellKey) {
    event.respondWith(
      caches.open(CACHE_NAME)
        .then(cache => cache.match(shellKey))
        .then(cached => cached || fetch(event.request))
    );
    return;
  }

  // Anything else: cache-first with background revalidation (stale-while-revalidate)
  event.respondWith(
    caches.open(CACHE_NAME).then(cache =>
      cache.match(event.request).then(cached => {
        const networkFetch = fetch(event.request)
          .then(response => {
            if (response && response.status === 200)
              cache.put(event.request, response.clone());
            return response;
          })
          .catch(() => null);
        return cached || networkFetch;
      })
    )
  );
});
