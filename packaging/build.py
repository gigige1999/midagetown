#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""城堡物语 · 打包脚本：从源码生成 PC 版 与 小红书小工具版 两个 zip。

用法（在项目根目录）：  python3 packaging/build.py

规则
- 两个包都：去掉调试模式（按钮 / 面板 / 快捷键 / 开发辅助 API / 帮助文案 / 样式），竖屏自动旋转为横屏，
  手机横屏下账房为抽屉；线上（源码 index.html）保持不变、仍保留调试模式。
- 小红书包额外：按小工具规范处理（脚本全部外置、无 ?v= 查询串、字体改为包内 woff2、viewport 含
  viewport-fit=cover、Chrome 61 CSS 兜底、优先使用容器 Storage API 存档），不含 README。
"""
import os
import re
import shutil
import sys
import zipfile
import base64

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PKG = os.path.join(ROOT, "packaging")
JS_FILES = ["data.js", "icons.js", "audio.js", "scene.js", "cover.js", "game.js"]

PC_README = """《城堡物语 · 废墟上的王冠》PC 版

运行：解压后双击 index.html（Chrome / Edge / Firefox / Safari）。
更稳存档：在该目录运行 python3 -m http.server 8080，访问 http://127.0.0.1:8080
说明：纯前端、无联网、无内购、无广告；存档在浏览器 localStorage。
横屏：手机 / 平板竖屏打开会自动旋转为横屏；手机横屏下账房以右侧抽屉展开（点右缘「账房」标签，或在右缘向左滑；点遮罩 / 向右滑收起）。
快捷键：1/2/3 调速，Ctrl/⌘+B 收起或展开账房，Esc 关闭弹窗。
"""


def read(path):
    with open(path, encoding="utf-8") as f:
        return f.read()


def write(path, text):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        f.write(text)


# ---------------------------------------------------------------- CSS 解析
def _skip_string(s, i):
    q = s[i]
    i += 1
    while i < len(s):
        if s[i] == "\\":
            i += 2
            continue
        if s[i] == q:
            return i + 1
        i += 1
    return i


def _find_block_end(s, i):
    """s[i] 为 '{'，返回匹配 '}' 的下标。"""
    depth = 0
    n = len(s)
    while i < n:
        c = s[i]
        if c in "\"'":
            i = _skip_string(s, i)
            continue
        if c == "/" and s.startswith("/*", i):
            j = s.find("*/", i + 2)
            i = n if j < 0 else j + 2
            continue
        if c == "{":
            depth += 1
        elif c == "}":
            depth -= 1
            if depth == 0:
                return i
        i += 1
    return n - 1


def parse_css(s):
    """解析为节点列表：('text', raw) / ('rule', selector, body) / ('at', prelude, children|None, body|None)"""
    nodes = []
    i, n = 0, len(s)
    while i < n:
        # 空白与注释原样保留
        m = re.compile(r"(?:\s+|/\*.*?\*/)+", re.S).match(s, i)
        if m:
            nodes.append(("text", m.group(0)))
            i = m.end()
            continue
        # 读 prelude 到 '{' 或 ';'
        j = i
        while j < n and s[j] not in "{;":
            if s[j] in "\"'":
                j = _skip_string(s, j)
                continue
            if s[j] == "(":
                depth = 0
                while j < n:
                    if s[j] in "\"'":
                        j = _skip_string(s, j)
                        continue
                    if s[j] == "(":
                        depth += 1
                    elif s[j] == ")":
                        depth -= 1
                        if depth == 0:
                            j += 1
                            break
                    j += 1
                continue
            j += 1
        if j >= n:
            nodes.append(("text", s[i:]))
            break
        if s[j] == ";":
            nodes.append(("text", s[i:j + 1]))
            i = j + 1
            continue
        prelude = s[i:j]
        end = _find_block_end(s, j)
        body = s[j + 1:end]
        i = end + 1
        head = prelude.strip()
        if head.startswith("@"):
            name = re.match(r"@([\w-]+)", head).group(1).lower()
            if name in ("media", "supports", "layer", "document"):
                nodes.append(("at", prelude, parse_css(body), None))
            else:
                nodes.append(("at", prelude, None, body))
        else:
            nodes.append(("rule", prelude, body))
    return nodes


def serialize_css(nodes):
    out = []
    for nd in nodes:
        if nd[0] == "text":
            out.append(nd[1])
        elif nd[0] == "rule":
            out.append(nd[1] + "{" + nd[2] + "}")
        else:
            if nd[2] is not None:
                out.append(nd[1] + "{" + serialize_css(nd[2]) + "}")
            else:
                out.append(nd[1] + "{" + nd[3] + "}")
    return "".join(out)


def map_css(nodes, fn):
    """对每个 rule / at 节点调用 fn(node)->node|None（None 表示删除），at 内部递归。"""
    res = []
    for nd in nodes:
        if nd[0] == "at" and nd[2] is not None:
            kids = map_css(nd[2], fn)
            if not any(k[0] != "text" for k in kids):
                continue
            nd = ("at", nd[1], kids, None)
        r = fn(nd) if nd[0] in ("rule", "at") else nd
        if r is not None:
            res.append(r)
    return res


# ---------------------------------------------------------------- CSS 变换
def split_decls(body):
    decls, cur, depth, i = [], "", 0, 0
    while i < len(body):
        c = body[i]
        if c in "\"'":
            j = _skip_string(body, i)
            cur += body[i:j]
            i = j
            continue
        if c == "(":
            depth += 1
        elif c == ")":
            depth -= 1
        if c == ";" and depth == 0:
            decls.append(cur)
            cur = ""
        else:
            cur += c
        i += 1
    if cur.strip():
        decls.append(cur)
    return decls


def split_args(s):
    args, cur, depth = [], "", 0
    for c in s:
        if c == "(":
            depth += 1
        elif c == ")":
            depth -= 1
        if c == "," and depth == 0:
            args.append(cur.strip())
            cur = ""
        else:
            cur += c
    args.append(cur.strip())
    return args


FUNC_RE = re.compile(r"(?<![\w-])(clamp|min|max)\(")


def _find_close(s, i):
    depth = 0
    for k in range(i, len(s)):
        if s[k] == "(":
            depth += 1
        elif s[k] == ")":
            depth -= 1
            if depth == 0:
                return k
    return -1


def resolve_math_fallback(value):
    """把 clamp()/min()/max() 替换为 Chrome 61 能解析的固定值（仅作旧内核兜底）。"""
    for _ in range(20):
        m = FUNC_RE.search(value)
        if not m:
            break
        # 取最内层：若括号内还有函数，先处理内层
        open_i = m.end() - 1
        close_i = _find_close(value, open_i)
        if close_i < 0:
            break
        inner = value[open_i + 1:close_i]
        if FUNC_RE.search(inner):
            # 先替换内层，下一轮再处理外层
            inner_fixed = resolve_math_fallback(inner)
            value = value[:open_i + 1] + inner_fixed + value[close_i:]
            continue
        args = split_args(inner)
        fn = m.group(1)
        if fn == "clamp" and len(args) == 3:
            pick = args[1]
        elif fn == "min":
            rel = [a for a in args if re.search(r"(vw|vh|%)\s*$", a)]
            pick = rel[0] if rel else args[0]
        else:  # max
            ab = [a for a in args if re.search(r"px\s*$", a)]
            pick = ab[0] if ab else args[0]
        value = value[:m.start()] + pick + value[close_i + 1:]
    return value


def expand_inset(value):
    v = value.strip()
    imp = ""
    if v.endswith("!important"):
        v = v[: -len("!important")].strip()
        imp = " !important"
    parts = v.split()
    if len(parts) == 1:
        t = r = b = l = parts[0]
    elif len(parts) == 2:
        t = b = parts[0]
        r = l = parts[1]
    elif len(parts) == 3:
        t, r, b = parts
        l = r
    else:
        t, r, b, l = parts[:4]
    return ["top: %s%s" % (t, imp), "right: %s%s" % (r, imp), "bottom: %s%s" % (b, imp), "left: %s%s" % (l, imp)]


def compat_body(body):
    """Chrome 61 兜底：inset 展开；clamp/min/max 在其前面补一条固定值声明。"""
    out = []
    for d in split_decls(body):
        if ":" not in d:
            out.append(d)
            continue
        prop, _, value = d.partition(":")
        p = prop.strip()
        lead = re.match(r"\s*", d).group(0)
        if p == "inset" and "var(" not in value:
            out.extend(lead + x for x in expand_inset(value))
            continue
        if FUNC_RE.search(value) and not p.startswith("--"):
            fb = resolve_math_fallback(value)
            if fb != value:
                out.append(lead + p + ":" + fb)
        out.append(d)
    # 保持原有的 "; " 风格
    text = ";".join(out)
    if body.rstrip().endswith(";") and not text.rstrip().endswith(";"):
        text += ";"
    return text


def strip_debug_css(nodes):
    def fn(nd):
        if nd[0] == "rule":
            sels = [x for x in nd[1].split(",") if "debug" not in x]
            if not sels:
                return None
            if len(sels) != len(nd[1].split(",")):
                return ("rule", ",".join(sels), nd[2])
        return nd
    return map_css(nodes, fn)


def strip_portrait_rotate(nodes):
    """去掉源码里旧的「竖屏旋转」整块，由 mobile.css + orient.js 接管。"""
    def fn(nd):
        if nd[0] == "at" and nd[2] is not None and "orientation" in nd[1] and "portrait" in nd[1]:
            if "rotate(90deg)" in serialize_css(nd[2]):
                return None
        return nd
    return map_css(nodes, fn)


def extract_fonts(css, out_dir, prefix="fonts"):
    """把 data:font 内嵌字体写成独立 woff2 文件（容器 CSP 只允许包内字体文件）。"""
    files = {}
    counter = [0]

    def repl(m):
        counter[0] += 1
        name = "%s/pixel-%d.woff2" % (prefix, counter[0])
        files[name] = base64.b64decode(m.group(1))
        return 'url("%s") format("woff2")' % name

    css = re.sub(r'url\(\s*"data:font/woff2;base64,([A-Za-z0-9+/=]+)"\s*\)', repl, css)
    for name, data in files.items():
        p = os.path.join(out_dir, name)
        os.makedirs(os.path.dirname(p), exist_ok=True)
        with open(p, "wb") as f:
            f.write(data)
    return css


def build_css(src, target, out_dir):
    css = extract_fonts(src, out_dir)
    nodes = parse_css(css)
    nodes = strip_debug_css(nodes)
    nodes = strip_portrait_rotate(nodes)
    if target == "xhs":
        def fn(nd):
            if nd[0] == "rule":
                return ("rule", nd[1], compat_body(nd[2]))
            return nd
        nodes = map_css(nodes, fn)
    return serialize_css(nodes)


# ---------------------------------------------------------------- JS 变换
def cut_function(src, start_marker):
    """删除以 start_marker 开头的 function 整体（按花括号配平）。"""
    i = src.index(start_marker)
    j = src.index("{", i)
    end = _find_block_end(src, j)
    # 吞掉后面的换行
    k = end + 1
    while k < len(src) and src[k] in " \t":
        k += 1
    if k < len(src) and src[k] == "\n":
        k += 1
    return src[:i] + src[k:]


def strip_debug_js(js):
    # 1) 键盘快捷键
    js, n = re.subn(r"[ \t]*if \(e\.key === \"`\" \|\| \(e\.ctrlKey && e\.shiftKey && e\.key\.toLowerCase\(\) === \"d\"\)\) \{[^\n]*\n", "", js)
    assert n == 1, "debug hotkey"
    # 2) data-action 分发
    js, n = re.subn(r"[ \t]*else if \(action === \"debug-toggle\"\) setDebugMode\(!ui\.debugMode\);\n", "", js)
    assert n == 1, "debug-toggle"
    js, n = re.subn(r"[ \t]*else if \(action\.indexOf\(\"debug-\"\) === 0\) debugAction\(action\);\n", "", js)
    assert n == 1, "debug-*"
    # 3) 函数本体
    js = cut_function(js, "  function setDebugMode(on) {")
    js = cut_function(js, "  function debugAction(action) {")
    # 4) 帮助文案里的「⑭ 调试模式」整条
    js, n = re.subn(r"[ \t]*'<div class=\"help-item\">(?:(?!</div></div>').)*调试模式(?:(?!</div></div>').)*</div></div>' \+\n", "", js)
    assert n == 1, "help debug item"
    # 5) 控制台开发辅助 API（window.CastleGame）
    i = js.index("  /* =========================================================\n     开发辅助")
    j = js.index("  window.CastleGame = {", i)
    end = _find_block_end(js, js.index("{", j))
    k = end + 1
    while k < len(js) and js[k] in "; \t":
        k += 1
    if k < len(js) and js[k] == "\n":
        k += 1
    js = js[:i] + js[k:]
    # 6) 默认就是关闭
    assert "setDebugMode" not in js and "debugAction" not in js and "CastleGame" not in js
    return js


# ---------------------------------------------------------------- HTML 变换
def build_html(src, target):
    h = src
    # 调试按钮 / 面板
    h, n = re.subn(r"\n?[ \t]*<button class=\"square-btn debug-toggle\"[\s\S]*?</button>", "", h)
    assert n == 1, "debug button"
    a = h.index('  <div class="debug-panel"')
    b = h.index('  <div id="modalRoot">')
    h = h[:a] + h[b:]
    # 去掉缓存查询串
    h = re.sub(r"(href|src)=\"([^\"?]+)\?v=[^\"]*\"", r'\1="\2"', h)
    # viewport
    h = re.sub(r'<meta name="viewport" content="[^"]*">',
               '<meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no, viewport-fit=cover">', h)
    # 样式 + 横屏脚本
    h = h.replace('<link rel="stylesheet" href="styles.css">',
                  '<link rel="stylesheet" href="styles.css">\n  <link rel="stylesheet" href="mobile.css">\n  <script src="js/orient.js"></script>')
    assert "mobile.css" in h
    if target == "xhs":
        h = h.replace('  <script src="js/data.js"></script>', '  <script src="js/storage.js"></script>\n  <script src="js/data.js"></script>')
        assert "storage.js" in h
    assert "debug" not in h.lower(), "html still has debug"
    return h


def patch_xhs_game(js):
    """仅小红书版：点「去居民页」等切页按钮时，若账房抽屉是收起的（弹窗里点击时），自动展开抽屉，
    否则页签其实已切换，但用户看不到、感觉“没有跳转”。"""
    a = '        ui.tab = el.dataset.tab;\n        updateTabs();\n        renderLedger(true);\n'
    assert js.count(a) == 1, "tab action"
    b = '        ui.tab = el.dataset.tab;\n        if (isDrawerMode() && ui.sidebarCollapsed) setSidebarCollapsed(false);\n        updateTabs();\n        renderLedger(true);\n'
    return js.replace(a, b)


# ---------------------------------------------------------------- 输出
def make_package(target, out_dir, zip_path):
    if os.path.isdir(out_dir):
        shutil.rmtree(out_dir)
    os.makedirs(os.path.join(out_dir, "js"))

    write(os.path.join(out_dir, "index.html"), build_html(read(os.path.join(ROOT, "index.html")), target))
    write(os.path.join(out_dir, "styles.css"), build_css(read(os.path.join(ROOT, "styles.css")), target, out_dir))
    shutil.copy(os.path.join(PKG, "mobile.css"), os.path.join(out_dir, "mobile.css"))

    for name in JS_FILES:
        txt = read(os.path.join(ROOT, "js", name))
        if name == "game.js":
            txt = strip_debug_js(txt)
            if target == "xhs":
                txt = patch_xhs_game(txt)
        write(os.path.join(out_dir, "js", name), txt)
    shutil.copy(os.path.join(PKG, "orient.js"), os.path.join(out_dir, "js", "orient.js"))
    if target == "xhs":
        shutil.copy(os.path.join(PKG, "storage.js"), os.path.join(out_dir, "js", "storage.js"))
    else:
        write(os.path.join(out_dir, "README.txt"), PC_README)

    # zip：index.html 在根目录
    if os.path.exists(zip_path):
        os.remove(zip_path)
    with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as z:
        files = []
        for base, dirs, names in os.walk(out_dir):
            dirs.sort()
            for nme in sorted(names):
                if nme == ".DS_Store":
                    continue
                full = os.path.join(base, nme)
                files.append((os.path.relpath(full, out_dir).replace(os.sep, "/"), full))
        files.sort(key=lambda t: (t[0] != "index.html", t[0]))
        for arc, full in files:
            z.write(full, arc)
    return zip_path


def main():
    only_xhs = "--xhs" in sys.argv[1:]
    outs = []
    if not only_xhs:
        outs.append(make_package("pc", os.path.join(ROOT, "pc-build"), os.path.join(ROOT, "castle-story-pc.zip")))
    outs.append(make_package("xhs", os.path.join(ROOT, "xhs-build"), os.path.join(ROOT, "castle-story-xhs.zip")))
    for p in outs:
        print("%-28s %8.1f KB" % (os.path.basename(p), os.path.getsize(p) / 1024.0))


if __name__ == "__main__":
    sys.exit(main())
