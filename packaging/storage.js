/* 城堡物语 · 小红书小工具存储适配
 * 容器 9.46+ 提供 Storage API（window.xhs.miniTool.getStorage / setStorage），浏览器 localStorage 仅作降级。
 * 本脚本在游戏启动前把存档读回内存，并向游戏暴露同步的 window.CastleStore（getItem / setItem）；
 * 写入会防抖后异步落盘到容器 Storage，同时尽力镜像到 localStorage（兼容旧存档、容器不可用时仍可用）。
 * 容器能力不存在时什么都不做，游戏自动沿用 localStorage。
 * 纯经典脚本、ES5 语法。
 */
(function () {
  "use strict";
  var KEYS = ["castle-story-save-v4", "castle-story-muted", "castle-story-prefs-v1"];
  var HYDRATE_TIMEOUT = 2500;
  var WRITE_DELAY = 350;

  var mt = window.xhs && window.xhs.miniTool;
  if (!mt || typeof mt.getStorage !== "function" || typeof mt.setStorage !== "function") return;

  var ls = null;
  try { ls = window.localStorage; } catch (e) { ls = null; }

  var mem = {};
  var dirty = {};
  var inflight = false;
  var timer = 0;

  function lsGet(k) { try { return ls ? ls.getItem(k) : null; } catch (e) { return null; } }
  function lsSet(k, v) { try { if (ls) ls.setItem(k, v); } catch (e) { /* 配额不足等，忽略 */ } }

  // 容器 Storage 的 data 必须是 JSON 字符串：统一包一层 {v: 原始字符串}
  function pack(v) { return JSON.stringify({ v: v }); }
  function unpack(res) {
    if (!res || res.data === undefined || res.data === null) return null;
    try {
      var o = JSON.parse(res.data);
      return o && typeof o.v === "string" ? o.v : null;
    } catch (e) { return null; }
  }

  function flush() {
    timer = 0;
    if (inflight) { timer = setTimeout(flush, WRITE_DELAY); return; }
    var keys = Object.keys(dirty);
    if (!keys.length) return;
    inflight = true;
    var pending = keys.length;
    function done() { if (--pending === 0) { inflight = false; if (Object.keys(dirty).length && !timer) timer = setTimeout(flush, WRITE_DELAY); } }
    keys.forEach(function (k) {
      var val = mem[k];
      delete dirty[k];
      var p;
      try { p = mt.setStorage({ key: k, data: pack(val) }); } catch (e) { p = null; }
      if (p && typeof p.then === "function") p.then(done, function () { lsSet(k, val); done(); });
      else done();
    });
  }
  function schedule() { if (!timer) timer = setTimeout(flush, WRITE_DELAY); }

  window.CastleStore = {
    getItem: function (k) { return Object.prototype.hasOwnProperty.call(mem, k) ? mem[k] : null; },
    setItem: function (k, v) {
      v = String(v);
      mem[k] = v;
      dirty[k] = true;
      lsSet(k, v);
      schedule();
      return true;
    },
    flush: flush
  };

  // 切到后台 / 关闭前尽快落盘
  document.addEventListener("visibilitychange", function () { if (document.hidden) flush(); });
  window.addEventListener("pagehide", flush);

  function readOne(k) {
    return new Promise(function (resolve) {
      var settled = false;
      function finish(v) { if (settled) return; settled = true; resolve(v); }
      var t = setTimeout(function () { finish(undefined); }, HYDRATE_TIMEOUT);
      var p;
      try { p = mt.getStorage({ key: k }); } catch (e) { p = null; }
      if (!p || typeof p.then !== "function") { clearTimeout(t); finish(undefined); return; }
      p.then(function (res) { clearTimeout(t); finish(unpack(res)); },
             function () { clearTimeout(t); finish(undefined); });
    });
  }

  window.__castleBoot = Promise.all(KEYS.map(readOne)).then(function (vals) {
    KEYS.forEach(function (k, i) {
      var v = vals[i];
      if (typeof v === "string") { mem[k] = v; return; }
      // 容器里没有 -> 迁移 localStorage 里的旧数据
      var old = lsGet(k);
      if (old !== null) { mem[k] = old; if (v === null) { dirty[k] = true; } }
    });
    if (Object.keys(dirty).length) schedule();
  });
})();
