/* 未读信号 · UNKNOWN-MESSAGE —— PWA 注册
 * 经典脚本（不是 module）：注册这件事不参与 ESM 依赖图，也不必等模块全部就位。
 * 规矩：只有 http / https 才注册；注册失败一律静默，页面照常可用。
 */
(function () {
  'use strict';

  if (!('serviceWorker' in navigator)) return;

  /* 原生壳（android/）里不注册 SW：资产已经打进包里，
   * 注册只会让升级后继续吃旧缓存。壳会注入这个桥接对象。 */
  if (window.UnknownMessageAndroid) return;

  /* file:// 下模块脚本已被 CORS 拦死，注册也没意义，直接返回 */
  var protocol = location.protocol;
  if (protocol !== 'http:' && protocol !== 'https:') return;

  function requestPersist() {
    try {
      if (navigator.storage && typeof navigator.storage.persist === 'function') {
        /* 返回 false 表示只给了 best-effort 存储：不提示、不重试 */
        var task = navigator.storage.persist();
        if (task && typeof task.catch === 'function') task.catch(function () {});
      }
    } catch (error) {
      /* 静默 */
    }
  }

  function register() {
    var pending;
    try {
      pending = navigator.serviceWorker.register('./sw.js', { scope: './' });
    } catch (error) {
      return; /* 静默：无 SW 容器 / 被策略禁用都不该惊动使用者 */
    }

    if (!pending || typeof pending.then !== 'function') return;

    pending
      .then(function () {
        /* 首次成功打开后争取一次持久化存储，避免存档被系统回收 */
        requestPersist();
      })
      .catch(function () {
        /* 静默 */
      });
  }

  if (document.readyState === 'complete') register();
  else window.addEventListener('load', register);
})();
