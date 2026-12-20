#!/usr/bin/env python3
"""真实 Edge WebView2 桌面窗口端到端测试（pywebview）。

验证：窗口外壳、侧栏流光、三页面加载、封面候选真实预览/下载、旧 Node ALAC 服务在线。
运行：python tests/e2e_pywebview.py
"""

from __future__ import annotations

import json
import shutil
import sys
import time
from pathlib import Path

APP_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(APP_DIR))

import app as workbench  # noqa: E402
import server as wb_server  # noqa: E402
import webview  # noqa: E402

RESULTS = APP_DIR / "test_results" / "gui_run"
WINDOW_TITLE = "音乐工作台 · GUI"


def main() -> int:
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass
    if RESULTS.exists():
        shutil.rmtree(RESULTS)
    RESULTS.mkdir(parents=True)
    checks: list[dict] = []

    def check(name: str, ok: bool, detail: str = "") -> None:
        checks.append({"name": name, "passed": bool(ok), "detail": str(detail)})
        print(("[PASS] " if ok else "[FAIL] ") + name + (" :: " + detail if detail else ""), flush=True)

    node = wb_server.AlacNodeService()
    alac_ok = node.start()
    gateway = wb_server.start_gateway(node, 0)
    url = f"http://127.0.0.1:{gateway.port}/"
    print("gateway", url, "node", node.base_url, flush=True)
    api = workbench.NativeApi()
    window = webview.create_window(
        WINDOW_TITLE, url=url, js_api=api, width=1360, height=920, min_size=(1080, 720),
        background_color="#F3F9FF", text_select=True,
    )
    api.bind_window(window)
    def evaluate(code: str):
        return window.evaluate_js(code)

    def wait_js(expression: str, timeout: float = 40.0, desc: str = ""):
        end = time.time() + timeout
        last = None
        while time.time() < end:
            try:
                value = evaluate(expression)
                last = value
                if value:
                    return value
            except Exception as exc:
                last = str(exc)
            time.sleep(0.15)
        raise RuntimeError(f"wait_js timeout {desc}: {last}")

    def scenario() -> None:
        try:
            wait_js("document.readyState === 'complete' && window.MWQShell && window.MWQShell.current() === 'cover'", desc="shell ready")
            wait_js("document.querySelector('#page-cover iframe') && document.querySelector('#page-cover iframe').contentWindow.CoverUI && !document.querySelector('#page-cover').classList.contains('loading')", desc="cover iframe ready")
            time.sleep(1.0)
            bounds = evaluate("({width:window.outerWidth,height:window.outerHeight,innerWidth:window.innerWidth,innerHeight:window.innerHeight})")
            check("pywebview / Edge WebView2 原生窗口启动", isinstance(bounds, dict) and bounds.get("width", 0) >= 1300 and bounds.get("height", 0) >= 860, f"{window.title} {bounds}")
            check("ALAC 原 Node 服务由 GUI 托管并健康", alac_ok and node.port is not None, f"http://127.0.0.1:{node.port} / api/status app=music-workbench")
            check("默认页面为浅蓝封面获取", str(evaluate("MWQShell.current()")) == "cover" and str(evaluate("document.body.dataset.page")) == "cover", f"viewport {window.width}×{window.height}")
            native_top = evaluate("Object.keys(window.pywebview.api || {})")
            native_cover = evaluate("Object.keys(document.querySelector('#page-cover iframe').contentWindow.pywebview?.api || {})")
            check("原生对话框 API 已注入顶层", isinstance(native_top, list) and "pick_cover_files" in native_top, str(native_top))
            check("原生对话框 API 在封面 iframe 中可用", isinstance(native_cover, list) and "pick_cover_files" in native_cover, str(native_cover))
            evaluate("window.__nativePing=null;document.querySelector('#page-cover iframe').contentWindow.pywebview.api.native_ping().then(r=>window.__nativePing=r).catch(e=>window.__nativePing={error:String(e)});true")
            ping = wait_js("window.__nativePing", timeout=8, desc="native ping RPC")
            check("封面 iframe → 顶层 pywebview 原生调用桥可用", isinstance(ping, dict) and ping.get("ok") and ping.get("native"), str(ping))
            initial_rail = evaluate("(()=>{const r=document.querySelector('.rail');const cs=getComputedStyle(r);const rect=r.getBoundingClientRect();const edge=document.getElementById('railEdge').getBoundingClientRect();return {open:document.body.classList.contains('rail-open'),opacity:cs.opacity,pointer:cs.pointerEvents,right:Math.round(rect.right),stageMargin:getComputedStyle(document.querySelector('.stage')).marginLeft,edgeWidth:Math.round(edge.width),edgeZ:getComputedStyle(document.getElementById('railEdge')).zIndex};})()")
            check("左侧导航默认自动隐藏，舞台占满整窗；保留左缘感应条", not initial_rail.get("open") and initial_rail.get("opacity") == "0" and initial_rail.get("pointer") == "none" and initial_rail.get("right", 1) <= 0 and initial_rail.get("stageMargin") == "0px" and initial_rail.get("edgeWidth", 0) >= 8,
                  str(initial_rail))

            # 模拟鼠标进入左缘感应条：侧栏应弹出并把页面平滑推入同一块画布。
            evaluate("document.getElementById('railEdge').dispatchEvent(new MouseEvent('mouseenter',{bubbles:false}));true")
            wait_js("document.body.classList.contains('rail-open') && getComputedStyle(document.querySelector('.rail')).opacity === '1'", timeout=4, desc="rail opens at left edge")
            time.sleep(0.48)
            shown_rail = evaluate("(()=>{const r=document.querySelector('.rail');const cs=getComputedStyle(r);const rect=r.getBoundingClientRect();return {open:document.body.classList.contains('rail-open'),opacity:cs.opacity,pointer:cs.pointerEvents,left:Math.round(rect.left),stageMargin:getComputedStyle(document.querySelector('.stage')).marginLeft};})()")
            check("鼠标抵达左边缘侧栏弹出，页面同步让位", shown_rail.get("open") and shown_rail.get("opacity") == "1" and shown_rail.get("pointer") == "auto" and abs(shown_rail.get("left", -99)) <= 1 and shown_rail.get("stageMargin") == "112px",
                  str(shown_rail))

            idle = evaluate("(()=>[...document.querySelectorAll('.nav-item')].map(el=>{const label=el.querySelector('.nav-label');const l=getComputedStyle(label);const b=getComputedStyle(el,'::before');const a=getComputedStyle(el,'::after');return {page:el.dataset.page,text:el.innerText.trim(),childCount:el.children.length,childClass:label.className,writing:l.writingMode,labelAnim:l.animationName,labelTransform:l.transform,beforeAnim:b.animationName,beforeOpacity:b.opacity,afterAnim:a.animationName,afterOpacity:a.opacity,extraDom:el.querySelectorAll('.nav-ripple,.nav-index,.nav-underline').length};}))()")
            idle_ok = isinstance(idle, list) and len(idle) == 3 and [x.get("text") for x in idle] == ["音乐解密", "ALAC 转换", "封面获取"]
            if idle_ok:
                for item in idle:
                    idle_ok = idle_ok and item.get("childCount") == 1 and item.get("childClass") == "nav-label" and item.get("extraDom") == 0 and item.get("writing") == "horizontal-tb" and item.get("labelAnim") == "none" and item.get("labelTransform") == "none" and item.get("beforeAnim") == "none" and item.get("beforeOpacity") == "0" and item.get("afterAnim") == "none" and item.get("afterOpacity") == "0"
            check("侧栏仅保留三组静态原文字：无编号/波纹节点/下划线/常驻动画", idle_ok, str(idle))

            # 鼠标进入每个文字区域：才开启该页主题色的自由光雾 + 细光丝，文字完全静止。
            flowing = evaluate("(()=>[...document.querySelectorAll('.nav-item')].map(el=>{el.dispatchEvent(new MouseEvent('mouseenter',{bubbles:false}));const label=el.querySelector('.nav-label');const l=getComputedStyle(label);const b=getComputedStyle(el,'::before');const a=getComputedStyle(el,'::after');return {page:el.dataset.page,color:getComputedStyle(el).getPropertyValue('--item-color').trim(),flowing:el.classList.contains('is-flowing'),labelAnim:l.animationName,labelTransform:l.transform,labelColor:l.color,mistAnim:b.animationName,mistDuration:b.animationDuration,mistDelay:b.animationDelay,mistTiming:b.animationTimingFunction,mistIterations:b.animationIterationCount,mistRadius:b.borderRadius,mistBorder:b.borderTopStyle,mistShadow:b.boxShadow,mistBackground:b.backgroundImage,threadAnim:a.animationName,threadDuration:a.animationDuration,threadDelay:a.animationDelay,threadTiming:a.animationTimingFunction,threadIterations:a.animationIterationCount,threadRadius:a.borderRadius,threadBorder:a.borderTopStyle,threadShadow:a.boxShadow,threadBackground:a.backgroundImage};}))()")
            expected_colors = {"decrypt": "#53e3cf", "alac": "#ff4b43", "cover": "#45b4ff"}
            flowing_ok = isinstance(flowing, list) and len(flowing) == 3
            if flowing_ok:
                for item in flowing:
                    flowing_ok = (flowing_ok and item.get("flowing") and item.get("color") == expected_colors[item.get("page")]
                                  and item.get("labelAnim") == "none" and item.get("labelTransform") == "none"
                                  and item.get("mistAnim") == "wind-mist-drift" and item.get("mistDuration") == "4.2s" and item.get("mistDelay") == "-0.55s" and item.get("mistTiming") == "linear" and item.get("mistIterations") == "infinite" and item.get("mistRadius") == "0px" and item.get("mistBorder") == "none" and item.get("mistShadow") == "none" and "radial-gradient" in item.get("mistBackground", "")
                                  and item.get("threadAnim") == "wind-threads-drift" and item.get("threadDuration") == "2.95s" and item.get("threadDelay") == "-0.35s" and item.get("threadTiming") == "linear" and item.get("threadIterations") == "infinite" and item.get("threadRadius") == "0px" and item.get("threadBorder") == "none" and item.get("threadShadow") == "none" and "linear-gradient" in item.get("threadBackground", ""))
            check("悬停时对应主题色自由光雾/光丝无限循环，文字零动画且无任何边框圆角轮廓", flowing_ok, str([{k: v for k, v in x.items() if k not in {"mistBackground", "threadBackground"}} for x in flowing] if isinstance(flowing, list) else flowing))
            stopped = evaluate("(()=>{const items=[...document.querySelectorAll('.nav-item')];items.forEach(el=>el.dispatchEvent(new MouseEvent('mouseleave',{bubbles:false})));return items.map(el=>({page:el.dataset.page,flowing:el.classList.contains('is-flowing'),before:getComputedStyle(el,'::before').animationName,after:getComputedStyle(el,'::after').animationName,label:getComputedStyle(el.querySelector('.nav-label')).animationName}));})()")
            check("鼠标移开立即停止流光，只留静态文字", isinstance(stopped, list) and len(stopped) == 3 and all(not x.get("flowing") and x.get("before") == "none" and x.get("after") == "none" and x.get("label") == "none" for x in stopped), str(stopped))
            fusion = evaluate("(()=>{const r=getComputedStyle(document.querySelector('.rail'));const el=document.querySelector('.nav-item.active');const c=getComputedStyle(el);const cover=document.querySelector('#page-cover iframe').contentDocument.documentElement;return {railBg:r.backgroundColor,railShadow:r.boxShadow,railBorder:r.borderRightWidth,outline:c.outlineStyle,boxShadow:c.boxShadow,coverEmbedded:cover.classList.contains('embed-in-shell')};})()")
            check("侧栏与整页融合：透明无边框投影、无凸起方框/胶囊", fusion.get("railBg") == "rgba(0, 0, 0, 0)" and fusion.get("railShadow") == "none" and fusion.get("railBorder") == "0px" and fusion.get("outline") == "none" and fusion.get("boxShadow") == "none" and fusion.get("coverEmbedded"),
                  str(fusion))

            # 鼠标离开后自动收起；再次靠近左缘可重新弹出。
            evaluate("document.querySelector('.rail').dispatchEvent(new MouseEvent('mouseleave',{bubbles:false}));true")
            wait_js("!document.body.classList.contains('rail-open')", timeout=3, desc="rail auto hides on leave")
            time.sleep(0.5)
            hidden_again = evaluate("(()=>{const r=document.querySelector('.rail');return {open:document.body.classList.contains('rail-open'),opacity:getComputedStyle(r).opacity,pointer:getComputedStyle(r).pointerEvents,stageMargin:getComputedStyle(document.querySelector('.stage')).marginLeft};})()")
            check("鼠标离开后侧栏自动收回，舞台恢复满宽", not hidden_again.get("open") and hidden_again.get("opacity") == "0" and hidden_again.get("pointer") == "none" and hidden_again.get("stageMargin") == "0px", str(hidden_again))
            evaluate("document.getElementById('railEdge').dispatchEvent(new MouseEvent('mouseenter',{bubbles:false}));true")
            wait_js("document.body.classList.contains('rail-open')", timeout=3, desc="rail reopens")
            time.sleep(0.45)

            # 真实搜索：三来源并行，自动选中第一项预览
            evaluate("(()=>{const ui=document.querySelector('#page-cover iframe').contentWindow.CoverUI;ui.openSearch();return true;})()")
            wait_js("(()=>{const d=document.querySelector('#page-cover iframe').contentWindow.CoverUI.state.dialog;return d.open && !d.previewOk && d.candidates.length>0;})()", desc="search results")
            wait_js("(()=>{const d=document.querySelector('#page-cover iframe').contentWindow.CoverUI.state.dialog;return d.previewOk && d.selected===0;})()", desc="first preview")
            info = evaluate("(()=>{const w=document.querySelector('#page-cover iframe').contentWindow;const d=w.CoverUI.state.dialog;return {count:d.candidates.length,providers:[...new Set(d.candidates.map(c=>c.provider))],preview:d.previewData,rows:w.document.querySelectorAll('#candidateBody tr').length,summary:w.document.getElementById('resultSummary').innerText,status:w.document.getElementById('modalStatus').innerText};})()")
            check("三来源返回多个候选供选择", isinstance(info, dict) and info.get("count", 0) >= 6 and set(info.get("providers", [])) >= {"qq", "netease", "kugou"} and info.get("rows") == info.get("count"),
                  f"count={info.get('count')} providers={info.get('providers')} summary={info.get('summary')}")
            check("QQ 候选真实原始预览 1500×1500", isinstance(info.get("preview"), dict) and info["preview"].get("provider") == "qq" and info["preview"].get("width") == 1500 and info["preview"].get("height") == 1500 and info["preview"].get("format") == "JPEG",
                  str({k: info["preview"].get(k) for k in ("provider", "width", "height", "format", "bytes", "source")}))

            # 选中网易云候选并等待真实 3000 预览（不是下载第一项）
            evaluate("(()=>{const ui=document.querySelector('#page-cover iframe').contentWindow.CoverUI;const i=ui.state.dialog.candidates.findIndex(c=>c.provider==='netease'&&c.name==='错把风月入墨'&&c.singer.includes('兰音Reine'));ui.selectCandidate(i);window.__selectedIndex=i;return i;})()")
            wait_js("(()=>{const w=document.querySelector('#page-cover iframe').contentWindow;const ui=w.CoverUI;return ui.state.dialog.previewOk && ui.state.dialog.previewData && ui.state.dialog.previewData.provider==='netease' && ui.state.dialog.selected===window.__selectedIndex;})()", desc="netease preview")
            ne_info = evaluate("(()=>{const w=document.querySelector('#page-cover iframe').contentWindow;const d=w.CoverUI.state.dialog;return {preview:d.previewData,selectedRow:w.document.querySelector('#candidateBody tr.selected')?.dataset.provider,meta:w.document.getElementById('candidateMeta').innerText,buttonDisabled:w.document.getElementById('downloadSelectedBtn').disabled};})()")
            check("单击切换到网易云候选并展示 3000×3000", ne_info.get("preview", {}).get("width") == 3000 and ne_info.get("preview", {}).get("height") == 3000 and ne_info.get("selectedRow") == "netease" and "3000×3000" in ne_info.get("meta", "") and not ne_info.get("buttonDisabled"),
                  ne_info.get("meta", "").replace("\n", " | "))
            modal_box = evaluate("(()=>{const w=document.querySelector('#page-cover iframe').contentWindow;const m=w.document.querySelector('.modal').getBoundingClientRect();return {w:m.width,h:m.height,top:m.top,bottom:m.bottom,vh:w.innerHeight};})()")
            check("候选窗在原生窗口视口内完整显示", modal_box.get("w", 0) >= 950 and modal_box.get("top", -1) >= 0 and modal_box.get("bottom", 9999) <= modal_box.get("vh", 0), str(modal_box))

            # 下载当前选中网易云原图到新工作台测试目录
            out_dir = RESULTS / "web_covers"
            evaluate("(()=>{const w=document.querySelector('#page-cover iframe').contentWindow;w.CoverUI.state.outputDir=" + json.dumps(str(out_dir)) + ";w.document.getElementById('outputPath').value=" + json.dumps(str(out_dir)) + ";w.CoverUI.downloadSelected();return true;})()")
            wait_js("(()=>{const ui=document.querySelector('#page-cover iframe').contentWindow.CoverUI;return ui.state.tasks.length===1 && !ui.state.running && ui.state.tasks[0].result;})()", timeout=60, desc="download done")
            done = evaluate("(()=>{const w=document.querySelector('#page-cover iframe').contentWindow;const ui=w.CoverUI;const t=ui.state.tasks[0];return {id:t.id,kind:t.kind,status:t.status,result:t.result,modalHidden:w.document.getElementById('candidateModal').hidden,title:w.document.getElementById('previewTitle').innerText,specs:w.document.getElementById('previewSpecs').innerText,statusLine:w.document.getElementById('statusText').innerText};})()")
            r = done.get("result", {})
            check("只下载用户选中的网易云候选，保存3000×3000原图", r.get("ok") and r.get("provider") == "netease" and r.get("width") == 3000 and r.get("height") == 3000 and Path(r.get("output_path", "")).is_file() and done.get("modalHidden"),
                  r.get("message", ""))
            from PIL import Image
            saved = Path(r.get("output_path", ""))
            with Image.open(saved) as im:
                check("落盘文件实测 JPEG 3000×3000", im.format == "JPEG" and im.size == (3000, 3000), f"{im.format} {im.size} {saved.stat().st_size} bytes")
            check("主界面预览与任务行同步更新", done.get("status") == "online" and "3000×3000" in done.get("specs", "") and "网易云" in done.get("specs", "") and "在线获取 1" in done.get("statusLine", ""),
                  done.get("specs", "").replace("\n", " | "))
            time.sleep(1.0)

            # 切换旧解密：暗色原 UI 完整保留，旧模式按钮隐藏，新侧栏独立
            evaluate("MWQShell.activate('decrypt'); true")
            time.sleep(3.0)
            dec = evaluate("(()=>{const f=document.querySelector('#page-decrypt iframe');return {page:MWQShell.current(),loaded:MWQShell.loaded(),src:f&&f.src,w:f&&f.clientWidth,h:f&&f.clientHeight};})()")
            check("侧栏切换到音乐解密并加载旧页面", dec.get("page") == "decrypt" and dec.get("src", "").endswith("/legacy_views/decrypt_embed.html") and dec.get("w", 0) > 900,
                  str(dec))

            # 切换 ALAC：原红白 Apple 风保留，状态灯显示本地引擎就绪
            evaluate("(()=>{MWQShell.activate('alac');return true;})()")
            time.sleep(3.5)
            al = evaluate("(()=>{const f=document.querySelector('#page-alac iframe');return {page:MWQShell.current(),loaded:MWQShell.loaded(),src:f&&f.src,w:f&&f.clientWidth,h:f&&f.clientHeight};})()")
            check("侧栏切换到 ALAC 并加载旧页面", al.get("page") == "alac" and al.get("src", "").endswith("/legacy_views/alac_embed.html") and al.get("w", 0) > 900,
                  str(al))

            # 三个页面保持挂载，切回封面任务与预览仍保留
            evaluate("MWQShell.activate('cover'); true")
            time.sleep(1.0)
            back = evaluate("(()=>{const w=document.querySelector('#page-cover iframe').contentWindow;const ui=w.CoverUI;return {page:MWQShell.current(),tasks:ui.state.tasks.length,specs:w.document.getElementById('previewSpecs').innerText,decryptStill:!!document.querySelector('#page-decrypt iframe'),alacStill:!!document.querySelector('#page-alac iframe')};})()")
            check("切走再回来任务和预览仍保留（iframe 未销毁）", back.get("page") == "cover" and back.get("tasks") == 1 and "3000×3000" in back.get("specs", "") and back.get("decryptStill") and back.get("alacStill"), str(back).replace("\n", " | "))
        except Exception as exc:
            import traceback
            traceback.print_exc()
            check("端到端场景无异常", False, f"{type(exc).__name__}: {exc}")
        finally:
            report = {
                "ok": all(c["passed"] for c in checks), "passed": sum(c["passed"] for c in checks), "total": len(checks),
                "window": {"width": window.width, "height": window.height, "title": WINDOW_TITLE},
                "gateway": url, "node_base": node.base_url, "checks": checks,
            }
            (RESULTS / "gui_report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
            print(f"\nGUI SUMMARY {report['passed']}/{report['total']} passed; report -> {RESULTS / 'gui_report.json'}", flush=True)
            try:
                window.destroy()
            except Exception:
                pass

    try:
        webview.start(scenario, gui="edgechromium", debug=False)
    finally:
        node.stop()
        gateway.shutdown()
        gateway.server_close()
    report = json.loads((RESULTS / "gui_report.json").read_text(encoding="utf-8"))
    return 0 if report["ok"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
