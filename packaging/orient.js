/* 城堡物语 · 打包版横屏适配
 * 目标：无论宿主是竖屏（小红书容器 / 手机竖持）还是横屏，游戏始终以「横屏」呈现。
 *  - 竖屏时把整页（body）旋转 90°，逻辑尺寸 = 屏幕长边 × 屏幕短边；
 *  - 同时在 <html> 上写入 class 与 CSS 变量，mobile.css 依赖它们做紧凑布局；
 *  - 提供 window.__castleView.point / rect，供游戏把屏幕坐标换算成页面内部坐标。
 * 纯经典脚本、无外部依赖，ES5 语法。
 */
(function () {
  "use strict";
  var root = document.documentElement;
  var V = window.__castleView = {
    rot: false,      // 是否处于「竖屏旋转为横屏」
    compact: false,  // 是否使用手机紧凑布局（账房为抽屉）
    lw: 0, lh: 0,    // 逻辑（横屏）宽高
    pw: 0, ph: 0     // 物理视口宽高
  };

  // 屏幕坐标 -> 页面内部坐标（页面旋转时 X/Y 互换）
  V.point = function (cx, cy) {
    return V.rot ? { x: cy, y: V.pw - cx } : { x: cx, y: cy };
  };
  // 元素在页面内部坐标系中的矩形
  V.rect = function (el) {
    var r = el.getBoundingClientRect();
    if (!V.rot) return r;
    var left = r.top, top = V.pw - r.right, w = r.height, h = r.width;
    return { left: left, top: top, width: w, height: h, right: left + w, bottom: top + h, x: left, y: top };
  };

  function isTouch() {
    return (navigator.maxTouchPoints || 0) > 0 || "ontouchstart" in window;
  }

  function apply() {
    var pw = window.innerWidth || root.clientWidth || 0;
    var ph = window.innerHeight || root.clientHeight || 0;
    if (!pw || !ph) return;
    var touch = isTouch();
    var rot = ph > pw && pw <= 1100 && (pw <= 900 || touch);
    var lw = rot ? ph : pw;
    var lh = rot ? pw : ph;
    var compact = lw <= 1080 || (lh <= 620 && touch);

    V.rot = rot; V.compact = compact;
    V.lw = lw; V.lh = lh; V.pw = pw; V.ph = ph;

    var cl = root.classList;
    if (rot) cl.add("rot-land"); else cl.remove("rot-land");
    if (compact) cl.add("m-compact"); else cl.remove("m-compact");
    if (lh <= 340) cl.add("m-short"); else cl.remove("m-short");
    if (lw <= 700) cl.add("m-narrow"); else cl.remove("m-narrow");

    var st = root.style;
    st.setProperty("--app-w", lw + "px");
    st.setProperty("--app-h", lh + "px");
    st.setProperty("--lvw", (lw / 100) + "px");
    st.setProperty("--lvh", (lh / 100) + "px");
  }

  var timers = [];
  function settle() {
    apply();
    // 部分 WebView 在转屏 / 地址栏变化后会晚一点才给出最终尺寸
    for (var i = 0; i < timers.length; i++) clearTimeout(timers[i]);
    timers = [setTimeout(apply, 120), setTimeout(apply, 360)];
  }

  apply();
  window.addEventListener("resize", apply);
  window.addEventListener("orientationchange", settle);
  window.addEventListener("pageshow", settle);
  if (window.visualViewport && window.visualViewport.addEventListener) {
    window.visualViewport.addEventListener("resize", apply);
  }
  document.addEventListener("DOMContentLoaded", settle);
})();
