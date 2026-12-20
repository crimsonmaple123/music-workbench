#!/usr/bin/env python3
"""音乐工作台 GUI · 本地网关 / 旧 ALAC 引擎 / 页面复用 回归测试（无桌面交互）。"""

from __future__ import annotations

import hashlib
import json
import shutil
import subprocess
import sys
import urllib.parse
import urllib.request
from pathlib import Path

from PIL import Image

APP_DIR = Path(__file__).resolve().parent.parent
REPO_ROOT = APP_DIR.parent
sys.path.insert(0, str(APP_DIR))
sys.path.insert(0, str(APP_DIR / "engines" / "cover"))
sys.path.insert(0, str(Path(__file__).resolve().parent))

import build_legacy_views  # noqa: E402
import server as wb  # noqa: E402
from cover_core import ORIGINAL  # noqa: E402
from fixture_factory import ensure_fixtures  # noqa: E402

RESULTS = APP_DIR / "test_results" / "api_run"
FIXTURES = ensure_fixtures()
WORKSPACE = REPO_ROOT


def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def main() -> int:
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass
    if RESULTS.exists():
        shutil.rmtree(RESULTS)
    RESULTS.mkdir(parents=True)
    checks: list[dict] = []
    extras: dict = {}

    def check(name: str, ok: bool, detail: str = "") -> None:
        checks.append({"name": name, "passed": bool(ok), "detail": str(detail)})
        print(("[PASS] " if ok else "[FAIL] ") + name + " :: " + str(detail))

    # ---------- 1. 旧页面未修改；派生嵌入视图只追加覆盖样式 ----------
    views = json.loads((APP_DIR / "legacy_views" / "views.json").read_text(encoding="utf-8"))
    for name, src in build_legacy_views.SOURCES.items():
        expected = src.read_text(encoding="utf-8").replace("</head>", build_legacy_views.OVERRIDE + "</head>", 1)
        derived = (APP_DIR / "legacy_views" / name).read_text(encoding="utf-8")
        info = views[name]
        check(f"旧页面原件未修改 {name}", sha256(src) == info["source_sha256"], f"{src.name} {info['source_sha256'][:16]}…")
        check(f"嵌入视图只追加隐藏旧切换按钮样式 {name}", derived == expected and derived.count("<script") == expected.count("<script") and len(derived) - len(src.read_text(encoding='utf-8')) < 500,
              f"增量 {len(derived) - len(src.read_text(encoding='utf-8'))} 字符；脚本/算法/样式正文原样")
        check(f"派生视图包含旧解密/ALAC完整逻辑 {name}", "wb-mode-alac" in derived and "NCM" in derived and "ALAC" in derived, f"{len(derived)} chars")

    node = wb.AlacNodeService()
    gateway = None
    try:
        alac_ok = node.start()
        gateway = wb.start_gateway(node, 0)
        base = f"http://127.0.0.1:{gateway.port}"

        def get_json(path: str) -> dict:
            with urllib.request.urlopen(base + path, timeout=8) as response:
                return json.loads(response.read().decode("utf-8"))

        def post(path: str, obj: dict, timeout: float = 90) -> dict:
            req = urllib.request.Request(base + path, data=json.dumps(obj, ensure_ascii=False).encode("utf-8"), headers={"Content-Type": "application/json"})
            with urllib.request.urlopen(req, timeout=timeout) as response:
                return json.loads(response.read().decode("utf-8"))

        # ---------- 2. 网关静态资源与配置 ----------
        cfg = get_json("/api/config")
        check("网关配置与旧 Node ALAC 服务健康", cfg.get("ok") and cfg.get("version") == "v2" and cfg.get("legacy_base") == "/gui/legacy_views" and alac_ok and cfg.get("node_base") == node.base_url, f"{cfg}")
        for route, marker in [("/", "railEdge"), ("/cover/", "candidateModal"), ("/shell.css", "wind-mist-drift"), ("/cover/cover.js", "openSearch")]:
            with urllib.request.urlopen(base + route, timeout=5) as response:
                text = response.read().decode("utf-8")
            check(f"静态资源 /{route.lstrip('/') or ''}", response.status == 200 and marker in text, f"{len(text)} chars")
        shell_css = (APP_DIR / "web" / "shell.css").read_text(encoding="utf-8")
        shell_html = (APP_DIR / "web" / "index.html").read_text(encoding="utf-8")
        check("侧栏样式：仅文字 + 悬停主题色自由光雾/光丝，无任何几何轮廓或常驻横线", all(x not in shell_css for x in ("nav-ripple", "nav-wave", "nav-aura", "nav-label-glow", "is-rippling", "nav-underline", "light-spill-right", "title-flow-right")) and all(x not in shell_html for x in ("nav-ripple", "nav-underline", "nav-index", "data-text")) and shell_css.count("@keyframes wind-") == 2 and "wind-mist-drift 4.2s linear -0.55s infinite" in shell_css and "wind-threads-drift 2.95s linear -.35s infinite" in shell_css and ".nav-item.is-flowing::before" in shell_css and ".nav-item.is-flowing::after" in shell_css and "--item-rgb: 69, 180, 255" in shell_css and shell_html.count('class="nav-label"') == 3 and "translateX(-108%)" in shell_css and "body.rail-open .rail" in shell_css,
              "每项仅一个静态 nav-label；无编号/波纹/光环/边框/下划线/底板；光雾与光丝由悬停类 is-flowing 驱动无限循环；默认收起，左缘感应弹出")
        cover_css = (APP_DIR / "web" / "cover" / "cover.css").read_text(encoding="utf-8")
        cover_html = (APP_DIR / "web" / "cover" / "index.html").read_text(encoding="utf-8")
        check("封面标题只有一个句号，不再额外叠加伪元素标点", ".hero h1::after" not in cover_css and cover_html.count("<h1>把封面，取到最清晰。</h1>") == 1,
              "标题原文“把封面，取到最清晰。”；已移除多余 ::after 句号")

        # ---------- 3. 封面 REST：搜索 / 三来源预览 / 上限缩小 / 下载 ----------
        keyword = "兰音Reine 错把风月入墨"
        search = post("/api/cover/search", {"keyword": keyword, "providers": ["qq", "netease", "kugou"], "limit": 10})
        counts = search.get("counts", {})
        check("封面 REST 三来源并行搜索", search.get("ok") and all(counts.get(p, 0) >= 1 for p in ("qq", "netease", "kugou")) and len(search.get("results", [])) >= 6,
              f"counts={counts}, total={len(search.get('results', []))}, errors={search.get('errors')}")
        picked = {}
        for provider in ("qq", "netease", "kugou"):
            picked[provider] = next(c for c in search["results"] if c["provider"] == provider and c["name"] == "错把风月入墨" and "兰音Reine" in c["singer"])
        expected_dims = {"qq": 1500, "netease": 3000, "kugou": 3000}
        extras["previews"] = {}
        for provider, candidate in picked.items():
            pv = post("/api/cover/preview", {"candidate": candidate, "quality": "original"})
            cover = pv.get("cover", {})
            extras["previews"][provider] = {k: cover.get(k) for k in ("provider", "width", "height", "format", "bytes", "source")}
            check(f"{provider} 原始最高清预览 {expected_dims[provider]}", pv.get("ok") and cover.get("width") == expected_dims[provider] and cover.get("height") == expected_dims[provider] and cover.get("format") == "JPEG" and str(cover.get("thumbnail", "")).startswith("data:image/jpeg;base64,"),
                  f"{cover.get('width')}×{cover.get('height')} {cover.get('format')} {cover.get('bytes')} bytes, {cover.get('source')}")
        cap = post("/api/cover/preview", {"candidate": picked["netease"], "quality": "1200"})
        cc = cap.get("cover", {})
        check("选择上限 1200：由3000原图本地缩小，不放大", cc.get("width") == 1200 and cc.get("height") == 1200 and cc.get("source") in {"derived", "cache"} and cc.get("native_width") == 3000,
              f"{cc.get('native_width')}→{cc.get('width')} {cc.get('format')} source={cc.get('source')}")

        out_dir = RESULTS / "covers"
        dl = post("/api/cover/download", {"candidate": picked["netease"], "quality": "original", "overwrite": False, "output_dir": str(out_dir)}, timeout=120)
        dr = dl.get("result", {})
        dp = Path(dr.get("output_path", ""))
        with Image.open(dp) as im:
            dl_ok = im.format == "JPEG" and im.size == (3000, 3000)
        check("只保存选中的网易云候选：3000×3000 JPEG 落盘", dl.get("ok") and dr.get("ok") and dr.get("provider") == "netease" and dp.is_file() and dl_ok and str(dr.get("preview_data_url", "")).startswith("data:image/jpeg;base64,"),
              dr.get("message", ""))

        # ---------- 4. 文件扫描与标签回退 / 内嵌导出沿用旧核心 ----------
        unsupported = RESULTS / "unsupported.txt"
        unsupported.write_text("x", encoding="utf-8")
        scan = post("/api/cover/scan", {"paths": [str(FIXTURES / "embedded_cover.flac"), str(FIXTURES), str(FIXTURES / "tagged_no_cover.mp3"), str(unsupported), str(RESULTS / "missing.mp3")]})
        names = [f["name"] for f in scan.get("files", [])]
        check("拖入路径扫描：文件+文件夹递归+不支持/缺失统计", scan.get("ok") and names.count("embedded_cover.flac") == 2 and names.count("tagged_no_cover.mp3") == 2 and "synthetic_musicex_only.mgg" in names and scan.get("stats", {}).get("unsupported") == 1 and scan.get("stats", {}).get("missing") == 1 and len(names) == 5,
              f"files={len(names)} stats={scan.get('stats')}")
        tagged = FIXTURES / "tagged_no_cover.mp3"
        before = sha256(tagged)
        pf = post("/api/cover/process_file", {"path": str(tagged), "quality": "original", "overwrite": False, "providers": ["qq", "netease", "kugou"], "output_dir": str(RESULTS / "tagged")}, timeout=120)
        pr = pf.get("result", {})
        check("普通无封面 MP3：标签匹配 → QQ最高清 1500", pr.get("ok") and pr.get("provider") == "qq" and pr.get("width") == 1500 and "按标签严格匹配" in pr.get("source", "") and sha256(tagged) == before,
              pr.get("message", ""))
        emb = post("/api/cover/process_file", {"path": str(FIXTURES / "embedded_cover.flac"), "quality": "original", "overwrite": False, "providers": ["qq"], "output_dir": str(RESULTS / "embedded")})
        er = emb.get("result", {})
        check("内嵌封面仍本地导出：FLAC内嵌PNG 800", er.get("ok") and er.get("outcome") == "embedded" and er.get("provider") == "local" and er.get("width") == 800 and er.get("height") == 800 and er.get("output_path", "").endswith(".png"),
              er.get("message", ""))

        # ---------- 5. 旧 ALAC Node 服务：真实转码并 ffprobe 验证 ----------
        with urllib.request.urlopen(node.base_url + "/api/status", timeout=8) as response:
            status = json.loads(response.read().decode("utf-8"))
        check("原 ALAC 服务状态由新 GUI 托管", status.get("app") == "music-workbench" and status.get("ok") is True, f"version={status.get('version')} engine_ready={status.get('engine', {}).get('ok', status.get('ok'))}")
        src_audio = RESULTS / "alac_smoke_source.flac"
        ff = subprocess.run(
            ["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=440:duration=0.65:sample_rate=44100",
             "-ac", "2", "-c:a", "flac", str(src_audio)], capture_output=True, text=True, timeout=40,
        )
        check("生成本地 ALAC 冒烟测试音源", ff.returncode == 0 and src_audio.is_file(), f"FLAC {src_audio.stat().st_size if src_audio.exists() else 0} bytes {ff.stderr[:100]}")
        src_hash = sha256(src_audio)
        req = urllib.request.Request(node.base_url + "/api/convert?name=" + urllib.parse.quote("alac_smoke_source.flac") + "&allowLossy=0", data=src_audio.read_bytes(), headers={"Content-Type": "application/octet-stream"})
        with urllib.request.urlopen(req, timeout=120) as response:
            output_bytes = response.read()
            meta_raw = response.headers.get("X-Workbench-Meta") or "{}"
            disposition = response.headers.get("Content-Disposition", "")
        out_audio = RESULTS / "alac_smoke_output.m4a"
        out_audio.write_bytes(output_bytes)
        probe = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "a:0", "-show_entries", "stream=codec_name,sample_rate,channels", "-of", "json", str(out_audio)], capture_output=True, text=True, timeout=30)
        stream = (json.loads(probe.stdout or "{}").get("streams") or [{}])[0]
        extras["alac_smoke"] = {"output_bytes": len(output_bytes), "codec": stream.get("codec_name"), "sample_rate": stream.get("sample_rate"), "channels": stream.get("channels"), "meta": meta_raw[:240], "disposition": disposition[:180]}
        check("原 ALAC 引擎真实转换 FLAC→M4A，ffprobe 确认为 ALAC", probe.returncode == 0 and stream.get("codec_name") == "alac" and len(output_bytes) > 1000 and "attachment" in disposition,
              str(extras["alac_smoke"]))
        check("ALAC 转换输入只读", sha256(src_audio) == src_hash, "SHA-256 未变")
    except Exception as exc:
        import traceback
        traceback.print_exc()
        check("测试过程无异常", False, f"{type(exc).__name__}: {exc}")
    finally:
        if gateway is not None:
            gateway.shutdown()
            gateway.server_close()
        node.stop()

    report = {"ok": all(c["passed"] for c in checks), "passed": sum(c["passed"] for c in checks), "total": len(checks), "extras": extras, "checks": checks}
    (RESULTS / "api_report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"\nAPI SUMMARY {report['passed']}/{report['total']} passed; report -> {RESULTS / 'api_report.json'}")
    return 0 if report["ok"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
