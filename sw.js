/* 未读信号 · UNKNOWN-MESSAGE —— Service Worker
 * 策略：预缓存 cache-first；导航请求回落 ./index.html；整包同版本。
 * 不做「立即接管」（抢占式激活）：正在等回讯的人不该被换掉资源，新版本留到下次冷启动。
 * 缓存名一旦改动即整包换版；旧版本在 activate 里清掉。
 */
'use strict';

var CACHE = 'unknown-message-v4-20261201';

/* 模块脚本是按需 import 的：5 个 js 漏一个就白屏，
 * 所以这里必须是页面运行所需的完整清单，而不是「首页看得见的那些」。 */
var PRECACHE = [
  './',
  './index.html',
  './manifest.webmanifest',

  './css/base.css',
  './css/loading.css',
  './css/home.css',
  './css/question.css',
  './css/question-layout.css',
  './css/settings.css',

  './js/app.js',
  './js/question.js',
  './js/settings.js',
  './js/data/cards.js',
  './js/utils/storage.js',
  './js/pwa.js',

  './assets/phone.svg',

  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './icons/apple-touch-icon-180.png'
];

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(CACHE).then(function (cache) {
      return cache.addAll(PRECACHE);
    })
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(
        keys
          .filter(function (key) {
            return key !== CACHE && key.indexOf('unknown-message-') === 0;
          })
          .map(function (key) {
            return caches.delete(key);
          })
      );
    })
  );
});

self.addEventListener('fetch', function (event) {
  var request = event.request;

  if (request.method !== 'GET') return;

  var url;
  try {
    url = new URL(request.url);
  } catch (error) {
    return;
  }

  /* 只管本站；外链一律交给网络 */
  if (url.origin !== self.location.origin) return;

  /* 导航请求：先给缓存里的外壳，断网也能开 */
  if (request.mode === 'navigate') {
    event.respondWith(
      caches.match('./index.html', { ignoreSearch: true }).then(function (hit) {
        return hit || fetch(request);
      })
    );
    return;
  }

  event.respondWith(
    caches.match(request).then(function (hit) {
      if (hit) return hit;

      return fetch(request).then(function (response) {
        /* 只兜自己下发的同源资源；不透明响应与错误响应不入缓存 */
        if (response && response.ok && response.type === 'basic') {
          var copy = response.clone();
          caches.open(CACHE).then(function (cache) {
            cache.put(request, copy);
          }).catch(function () {});
        }
        return response;
      });
    })
  );
});
