#!/usr/bin/env node
/* 把仓库根的网页打成单个 HTML：双击即可打开，不依赖目录结构、不联网。
 *
 * 用法：node tools/build-single-file.js [输出路径]   默认 dist/unknown-message-single.html
 *
 * 为什么不用 esbuild：本项目的模块图是 5 个文件、全静态 import、无循环、无动态 import、
 * 无 export default / export *，css 里也没有 url()。为这点东西引一个 bundler（还是要联网装）
 * 不值当，所以这里用零依赖的方式展开 ESM：
 *   - 每个模块变成一个工厂函数，挂在一个 __require 注册表上（懒执行、天然处理依赖顺序）；
 *   - import 改写成 var ... = __require(id)，export 改写成先去掉关键字、再在末尾 return 出名字。
 *
 * 单文件版刻意丢掉的东西：manifest、apple 图标、pwa.js、sw.js —— 本地文件里它们没有意义。
 */
'use strict';

var fs = require('fs');
var path = require('path');

var ROOT = path.dirname(__dirname);
var ENTRY = './js/app.js';
var OUT = process.argv[2] || path.join(ROOT, 'dist', 'unknown-message-single.html');

var problems = [];

function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

function resolveId(fromId, spec) {
  var joined = path.posix.normalize(path.posix.join(path.posix.dirname(fromId), spec));
  return joined.indexOf('.') === 0 ? joined : './' + joined;
}

var IMPORT_RE = /^[ \t]*import\s+(?:([A-Za-z_$][\w$]*)\s*,\s*)?(?:\*\s+as\s+([A-Za-z_$][\w$]*)|(\{[\s\S]*?\})|([A-Za-z_$][\w$]*))\s+from\s*['"]([^'"]+)['"][ \t]*;?/gm;
var EXPORT_RE = /^[ \t]*export\s+(const|let|var|function|class)\s+([A-Za-z_$][\w$]*)/gm;

var factories = [];
var seen = {};
var meta = {}; /* id -> { imports: [{depId, names}], exports: [name] } */

function transform(id) {
  if (seen[id]) return;
  seen[id] = true;

  var src = read(id.replace(/^\.\//, ''));
  if (/^\s*export\s+default/m.test(src)) problems.push(id + ' 用了 export default，本脚本不支持');
  if (/^\s*export\s+\{/m.test(src)) problems.push(id + ' 用了 export { } 语句，本脚本不支持');
  if (/export\s+\*\s+from/.test(src)) problems.push(id + ' 用了 export * from，本脚本不支持');
  if (/\bimport\s*\(/.test(src)) problems.push(id + ' 里有动态 import()，本脚本不支持');

  var deps = [];
  var head = [];
  var importNames = [];

  src = src.replace(IMPORT_RE, function (whole, def, ns, named, defShort, spec) {
    var depId = resolveId(id, spec);
    deps.push(depId);
    if (ns) {
      head.push('var ' + ns + ' = __require(' + JSON.stringify(depId) + ');');
    } else if (named) {
      var names = named.slice(1, -1)
        .split(',')
        .map(function (s) { return s.trim(); })
        .filter(Boolean);
      importNames.push({ depId: depId, names: names });
      head.push('var { ' + names.join(', ') + ' } = __require(' + JSON.stringify(depId) + ');');
    } else if (def || defShort) {
      head.push('var ' + (def || defShort) + ' = __require(' + JSON.stringify(depId) + ').default;');
    }
    return '';
  });

  var exported = [];
  src = src.replace(EXPORT_RE, function (whole, kind, name) {
    exported.push(name);
    return kind + ' ' + name;
  });

  var body = head.join('\n') + (head.length ? '\n' : '') + src.trim() + '\n';
  body += 'return { ' + exported.map(function (n) { return n + ': ' + n; }).join(', ') + ' };\n';

  factories.push({ id: id, body: body });
  meta[id] = { imports: importNames, exports: exported };
  deps.forEach(transform);
}

transform(ENTRY);

/* 静态连线检查：每个按名字 import 的东西，目标模块必须真的 export 了它。
 * 少了这一步，漏写/写错的名字只会得到 undefined，运行时才炸。 */
Object.keys(meta).forEach(function (id) {
  meta[id].imports.forEach(function (item) {
    var target = meta[item.depId];
    if (!target) {
      problems.push(id + ' 引用了未参与打包的模块：' + item.depId);
      return;
    }
    item.names.forEach(function (name) {
      if (target.exports.indexOf(name) === -1) {
        problems.push(id + ' 从 ' + item.depId + ' 取 ' + name + '，但那个模块没有导出它');
      }
    });
  });
});

var bundle = "'use strict';\n(function () {\n"
  + '  var __cache = {};\n  var __factories = {};\n'
  + factories.map(function (f) {
    return '  __factories[' + JSON.stringify(f.id) + '] = function () {\n'
      + f.body.split('\n').map(function (line) { return line ? '    ' + line : ''; }).join('\n')
      + '\n  };';
  }).join('\n')
  + '\n  function __require(id) {\n'
  + '    if (__cache[id]) return __cache[id];\n'
  + '    var factory = __factories[id];\n'
  + "    if (!factory) throw new Error('module not found: ' + id);\n"
  + '    __cache[id] = factory();\n'
  + '    return __cache[id];\n'
  + '  }\n'
  + '  __require(' + JSON.stringify(ENTRY) + ');\n'
  + '})();\n';

/* 语法自检：只编译，不执行 */
try {
  new Function(bundle);
} catch (error) {
  problems.push('打包后的脚本语法不合法：' + error.message);
}

/* ---------- 组装 HTML ---------- */
var html = read('index.html');
var inlined = { css: 0, js: 0, img: 0 };

/* 1. 样式表 -> <style>，保持原顺序 */
html = html.replace(/<link[^>]*rel="stylesheet"[^>]*href="([^"]+)"[^>]*>/g, function (tag, href) {
  var css = read(href.replace(/^\.\//, ''));
  if (/<\/style/i.test(css)) problems.push('CSS 里出现 </style：' + href);
  if (/url\(/.test(css)) problems.push('CSS 里有 url()，单文件需要额外内联：' + href);
  inlined.css++;
  return '<style>\n/* ' + href + ' */\n' + css.trim() + '\n</style>';
});

/* 2. 模块入口 -> 内联脚本（去掉 type=module，整段已经是一个 IIFE） */
html = html.replace(/<script[^>]*type="module"[^>]*src="\.\/js\/app\.js"[^>]*><\/script>/g, function () {
  inlined.js++;
  return '<script>\n' + bundle + '</script>';
});

/* 3. 图片 -> data URI */
html = html.replace(/src="\.\/assets\/phone\.svg"/g, function () {
  var svg = read('assets/phone.svg');
  inlined.img++;
  return 'src="data:image/svg+xml;base64,' + Buffer.from(svg, 'utf8').toString('base64') + '"';
});

/* 4. 去掉本地文件里没有意义的 PWA 声明 */
html = html
  .replace(/[ \t]*<!-- PWA：应用清单与安装相关声明 -->\n/, '')
  .replace(/[ \t]*<link[^>]*rel="manifest"[^>]*>\n?/g, '')
  .replace(/[ \t]*<link[^>]*rel="apple-touch-icon"[^>]*>\n?/g, '')
  .replace(/[ \t]*<meta[^>]*name="apple-mobile-web-app-[^"]*"[^>]*>\n?/g, '')
  .replace(/[ \t]*<meta[^>]*name="mobile-web-app-capable"[^>]*>\n?/g, '')
  .replace(/[ \t]*<!-- PWA：Service Worker 注册[^>]*-->\n?/g, '')
  .replace(/[ \t]*<script[^>]*src="\.\/js\/pwa\.js"[^>]*><\/script>\n?/g, '');

/* 5. 生成标记 */
html = html.replace(/<!DOCTYPE html>/i, '<!DOCTYPE html>\n<!-- 单文件版：由 tools/build-single-file.js 从仓库根生成，勿手改 -->');

/* ---------- 收尾检查 ---------- */
if (/<\/script/i.test(bundle)) problems.push('打包脚本里出现 </script');
if (/<(script|link)[^>]+(src|href)="\.\//.test(html)) problems.push('还有未内联的 ./ 资源引用');
if (/type="module"/.test(html)) problems.push('还有 type="module"');
if (inlined.css !== 6) problems.push('内联的样式表数量不是 6，而是 ' + inlined.css);
if (inlined.js !== 1) problems.push('没找到模块入口脚本');
if (inlined.img !== 1) problems.push('内联的图片数量不是 1，而是 ' + inlined.img);

if (problems.length) {
  console.error('FAIL —— ' + problems.length + ' 个问题：');
  problems.forEach(function (p) { console.error('  - ' + p); });
  process.exit(1);
}

fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, html, 'utf8');

var kb = (fs.statSync(OUT).size / 1024).toFixed(1);
console.log('  模块 ' + factories.length + ' 个：' + factories.map(function (f) { return f.id; }).join(', '));
console.log('  内联 css ' + inlined.css + ' / script ' + inlined.js + ' / img ' + inlined.img);
console.log('  输出 ' + path.relative(ROOT, OUT) + '  ' + kb + ' KB');
console.log('\nSINGLE FILE OK');
