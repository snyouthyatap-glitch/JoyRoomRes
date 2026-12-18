// 현장 화면을 앱으로 설치할 수 있게 하는 서비스 워커.
// 화면 파일은 항상 인터넷에서 새로 받고(network-first), 인터넷이 끊겼을 때만 저장해 둔 것을 쓴다.
// 서버(Apps Script) 요청은 다른 주소라 건드리지 않는다. 이용자 정보는 저장하지 않는다.
const CACHE = "club-room-shell-v1";
const SHELL = ["./", "./index.html", "./js/config.js", "./manifest.webmanifest", "./icons/icon-192.png"];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin) return;
  // 주소 뒤의 ?k=(현장키), ?v=(새 버전 확인)는 빼고 파일 주소로만 저장한다.
  const key = url.origin + url.pathname;
  event.respondWith(
    fetch(request, { cache: "no-store" })
      .then((response) => {
        if (response.ok) {
          const copy = response.clone();
          caches.open(CACHE).then((cache) => cache.put(key, copy));
        }
        return response;
      })
      .catch(() => caches.match(key).then((hit) => hit || caches.match("./")))
  );
});
