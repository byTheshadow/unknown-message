#!/usr/bin/env node
/* 未读信号 PWA 静态一致性检查（无浏览器也能跑）
 *
 * 用法：node tools/check-precache.js
 * 退出码 0 = 全过，1 = 有问题（详情打到 stderr）。
 *
 * 查的是「漏一个就白屏」这类错误：
 *   1. index.html 直接加载的 css / script / img
 *   2. 从这些脚本出发、按 import 递归出去的模块闭包（模块是按需 import 的，页面里看不到）
 *   3. sw.js 的 PRECACHE 与上面两边双向对齐，且条目真的存在于磁盘
 *   4. manifest 的 start_url / scope / 图标，apple-touch-icon 是否不透明
 *   5. 版本化缓存名、安装声明、.nojekyll
 */
'use strict';

var fs = require('fs');
var path = require('path');

var ROOT = path.dirname(__dirname);
var problems = [];
var notes = [];

function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}
function exists(rel) {
  if (rel === './') return true;
  return fs.existsSync(path.join(ROOT, rel.replace(/^\.\//, '')));
}
function uniq(list) {
  return list.filter(function (v, i) { return list.indexOf(v) === i; });
}
function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');
}
function toPosix(p) {
  return p.split(path.sep).join('/');
}

var html = read('index.html');
var sw = read('sw.js');
var pwa = read('js/pwa.js');
var manifestDir = 'manifest.webmanifest';
var manifest = JSON.parse(read(manifestDir));
var swCode = stripComments(sw);

/* ---------- 1. index.html 里真正加载的资源 ---------- */
var cssRefs = [];
var jsRefs = [];
var imgRefs = [];

html.replace(/<link[^>]*rel="stylesheet"[^>]*>/g, function (tag) {
  var m = /href="([^"]+)"/.exec(tag);
  if (m) cssRefs.push(m[1]);
  return tag;
});
html.replace(/<script[^>]*src="([^"]+)"[^>]*>/g, function (_tag, src) {
  jsRefs.push(src);
  return _tag;
});
html.replace(/<img[^>]*src="([^"]+)"[^>]*>/g, function (_tag, src) {
  imgRefs.push(src);
  return _tag;
});

cssRefs = uniq(cssRefs);
jsRefs = uniq(jsRefs);
imgRefs = uniq(imgRefs);

/* ---------- 2. 从入口脚本递归收集 ESM 依赖闭包 ---------- */
var moduleRefs = [];
function resolveModule(fromFile, spec) {
  if (!/^\.\.?\//.test(spec)) return null; /* 裸模块名不该出现，交给下面的检查 */
  var dir = path.posix.dirname(fromFile);
  var joined = path.posix.normalize(path.posix.join(dir, spec));
  return './' + joined.replace(/^\.\//, '');
}
function walkModule(rel, seen) {
  if (seen.indexOf(rel) !== -1) return;
  seen.push(rel);
  if (!exists(rel)) {
    problems.push('import 指向的文件不存在：' + rel);
    return;
  }
  var src = stripComments(read(rel));
  var re = /(?:from|import|import\()\s*['"]([^'"]+)['"]/g;
  var m;
  while ((m = re.exec(src))) {
    var target = resolveModule(rel, m[1]);
    if (target) {
      moduleRefs.push(target);
      walkModule(target, seen);
    } else if (!/^(https?:)?\/\//.test(m[1])) {
      problems.push(rel + ' 里有非相对 import（会把离线打穿）：' + m[1]);
    }
  }
}
jsRefs.forEach(function (ref) { walkModule(ref, []); });
moduleRefs = uniq(moduleRefs);

var pageLoaded = uniq(cssRefs.concat(jsRefs).concat(imgRefs).concat(moduleRefs));

/* ---------- 3. sw.js 的缓存名与预缓存清单 ---------- */
var cacheName = (function () {
  var m = /var\s+CACHE\s*=\s*'([^']+)'/.exec(swCode);
  return m ? m[1] : null;
})();
if (!cacheName) problems.push('sw.js 里找不到 var CACHE');
else if (!/^unknown-message-v\d+-\d{8}$/.test(cacheName)) {
  problems.push('缓存名必须形如 unknown-message-v<整数>-<YYYYMMDD>，当前：' + cacheName);
}

var precache = [];
(function () {
  var block = /var\s+PRECACHE\s*=\s*\[([\s\S]*?)\]/.exec(swCode);
  if (!block) {
    problems.push('sw.js 里找不到 PRECACHE 数组');
    return;
  }
  var re = /'([^']+)'/g;
  var m;
  while ((m = re.exec(block[1]))) precache.push(m[1]);
})();
precache = uniq(precache);

/* ---------- 4. 清单与页面双向对齐 ---------- */
pageLoaded.forEach(function (ref) {
  if (precache.indexOf(ref) === -1) problems.push('页面会加载但未预缓存（离线会缺资源）：' + ref);
});
precache.forEach(function (entry) {
  if (!exists(entry)) problems.push('预缓存条目不存在于磁盘：' + entry);
  if (/^\.\/(css|js|assets)\//.test(entry) && pageLoaded.indexOf(entry) === -1) {
    problems.push('预缓存里有、但页面/模块图里到不了（清单过期？）：' + entry);
  }
});
if (precache.indexOf('./') === -1) problems.push('预缓存缺少 "./"（导航回落的根）');
if (precache.indexOf('./index.html') === -1) problems.push('预缓存缺少 "./index.html"');
if (precache.indexOf('./' + manifestDir) === -1) problems.push('预缓存缺少 "./' + manifestDir + '"');

/* ---------- 5. manifest ---------- */
if (manifest.start_url !== './') problems.push('manifest.start_url 必须是 "./"，当前：' + manifest.start_url);
if (manifest.scope !== './') problems.push('manifest.scope 必须是 "./"，当前：' + manifest.scope);
if (manifest.id !== './') problems.push('manifest.id 必须是 "./"，当前：' + manifest.id);
if (manifest.display !== 'standalone') problems.push('manifest.display 必须是 "standalone"');

var sizesWanted = ['192x192', '512x512'];
var iconSrcs = [];
(manifest.icons || []).forEach(function (icon) {
  iconSrcs.push(icon.src);
  if (!exists(icon.src)) problems.push('manifest 图标不存在：' + icon.src);
  if (precache.indexOf(icon.src) === -1) problems.push('manifest 图标未预缓存：' + icon.src);
});
sizesWanted.forEach(function (size) {
  var hit = (manifest.icons || []).some(function (icon) { return icon.sizes === size; });
  if (!hit) problems.push('manifest 缺少 ' + size + ' 图标');
});
if (!(manifest.icons || []).some(function (icon) { return /maskable/.test(icon.purpose || ''); })) {
  problems.push('manifest 缺少 purpose: maskable 的图标');
}
if ((manifest.theme_color || '').toLowerCase() !== '#f2f2ef') {
  problems.push('manifest.theme_color 应与页面纸面 #f2f2ef 一致，当前：' + manifest.theme_color);
}

/* ---------- 6. apple-touch-icon：iOS 不吃带 alpha 的 PNG ---------- */
var appleHref = (function () {
  var m = /<link[^>]*rel="apple-touch-icon"[^>]*href="([^"]+)"/.exec(html);
  return m ? m[1] : null;
})();
if (!appleHref) {
  problems.push('index.html 缺少 apple-touch-icon');
} else {
  if (!exists(appleHref)) problems.push('apple-touch-icon 文件不存在：' + appleHref);
  if (precache.indexOf(appleHref) === -1) problems.push('apple-touch-icon 未预缓存：' + appleHref);
  if (exists(appleHref)) {
    var png = fs.readFileSync(path.join(ROOT, appleHref.replace(/^\.\//, '')));
    var isPng = png.slice(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    if (!isPng) problems.push('apple-touch-icon 不是 PNG：' + appleHref);
    else if (png[25] !== 0 && png[25] !== 2) {
      problems.push('apple-touch-icon 必须是不带 alpha 的 PNG（色型 0 灰度 / 2 真彩），当前色型 ' + png[25]);
    }
    var pngSize = png.readUInt32BE(16) + 'x' + png.readUInt32BE(20);
    if (pngSize !== '180x180') problems.push('apple-touch-icon 尺寸应为 180x180，当前 ' + pngSize);
  }
}

/* ---------- 7. 页面安装声明 ---------- */
if (!/<link[^>]*rel="manifest"[^>]*href="\.\/manifest\.webmanifest"/.test(html)) {
  problems.push('index.html 缺少 <link rel="manifest" href="./manifest.webmanifest">');
}
if (!/<meta[^>]*name="mobile-web-app-capable"[^>]*content="yes"/.test(html)) {
  problems.push('index.html 缺少 mobile-web-app-capable');
}
if (!/<meta[^>]*name="apple-mobile-web-app-capable"[^>]*content="yes"/.test(html)) {
  problems.push('index.html 缺少 apple-mobile-web-app-capable');
}
var themeColors = [].concat(
  html.match(/<meta[^>]*name="theme-color"[^>]*>/g) || []
);
if (!themeColors.some(function (t) { return /prefers-color-scheme:\s*light/.test(t); }) ||
    !themeColors.some(function (t) { return /prefers-color-scheme:\s*dark/.test(t); })) {
  problems.push('theme-color 应给出 light / dark 两条媒体查询版本');
}

/* ---------- 8. 注册脚本 ---------- */
if (jsRefs.indexOf('./js/pwa.js') === -1) problems.push('index.html 没有加载 ./js/pwa.js');
if (/<script[^>]*type="module"[^>]*src="\.\/js\/pwa\.js"/.test(html)) {
  problems.push('./js/pwa.js 必须是经典脚本，不能是 type="module"');
}
if (!/serviceWorker\.register\(\s*'\.\/sw\.js'\s*,\s*\{\s*scope:\s*'\.\/'\s*\}/.test(pwa)) {
  problems.push("js/pwa.js 应调用 register('./sw.js', { scope: './' })");
}
if (!/protocol\s*!==\s*'http:'/.test(pwa) || !/protocol\s*!==\s*'https:'/.test(pwa)) {
  problems.push('js/pwa.js 应只在 http / https 下注册');
}
if (/localStorage/.test(stripComments(pwa))) {
  problems.push('js/pwa.js 不该碰 localStorage（不新增存储键）');
}

/* ---------- 9. SW 行为约束 ---------- */
if (/skipWaiting/.test(swCode) || /clients\.claim/.test(swCode)) {
  problems.push('sw.js 不应调用 skipWaiting / clients.claim（等回讯的人不该被换掉资源）');
}
if (!/addEventListener\('install'/.test(swCode)) problems.push('sw.js 缺少 install 处理');
if (!/addEventListener\('activate'/.test(swCode)) problems.push('sw.js 缺少 activate 处理');
if (!/addEventListener\('fetch'/.test(swCode)) problems.push('sw.js 缺少 fetch 处理');
if (!/caches\.delete/.test(swCode)) problems.push('sw.js 的 activate 里应删除旧缓存');

/* ---------- 10. 仓库卫生 ---------- */
if (!fs.existsSync(path.join(ROOT, '.nojekyll'))) problems.push('缺少 .nojekyll');
if (fs.existsSync(path.join(ROOT, 'package.json'))) problems.push('PWA 阶段不该引入 package.json（构建链）');

/* ---------- 报告 ---------- */
notes.push('index.html：css ' + cssRefs.length + ' / script ' + jsRefs.length +
  ' / img ' + imgRefs.length + ' → 模块闭包 ' + moduleRefs.length + ' 个');
var missing = pageLoaded.filter(function (ref) { return precache.indexOf(ref) === -1; });
notes.push('预缓存 ' + precache.length + ' 项，缓存名 ' + cacheName);
notes.push('页面所需资源合计 ' + pageLoaded.length + ' 项，未命中 ' + missing.length + ' 项');

notes.forEach(function (n) { console.log('  ' + n); });

if (problems.length) {
  console.error('\nFAIL —— ' + problems.length + ' 个问题：');
  problems.forEach(function (p) { console.error('  - ' + p); });
  process.exit(1);
}

console.log('\nPRECACHE OK');
