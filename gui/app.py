#!/usr/bin/env python3
"""音乐工作台 GUI 版 · 薄桌面外壳（pywebview / Edge WebView2）。

不重写旧音乐解密、ALAC 界面与引擎：
  * 解密 / ALAC 原 HTML 在独立同源 iframe 中运行，ALAC 仍由原 Node 服务托管；
  * 新封面页使用浅蓝色 Web UI，通过本机回环网关调用已验证的 Python cover_core；
  * 旧文件与旧启动方式保持不变。
"""

from __future__ import annotations

import argparse
import json
import logging
import os
import sys
import time
from pathlib import Path

APP_DIR = Path(__file__).resolve().parent
if str(APP_DIR) not in sys.path:
    sys.path.insert(0, str(APP_DIR))

from server import (  # noqa: E402
    APP_TITLE, APP_VERSION, DEFAULT_COVER_OUTPUT, LOGS_DIR, AlacNodeService, start_gateway,
)

logger = logging.getLogger("music-workbench-gui")


def setup_logging() -> None:
    LOGS_DIR.mkdir(parents=True, exist_ok=True)
    logging.basicConfig(
        filename=str(LOGS_DIR / "app.log"), filemode="a", encoding="utf-8", level=logging.INFO,
        format="%(asctime)s %(levelname)s %(message)s",
    )


class NativeApi:
    """暴露给封面页的最小原生能力：只负责本机文件/目录选择。"""

    def __init__(self) -> None:
        # 注意：不能叫 window。pywebview 会把 js_api 的所有公开属性桥接到 JS；
        # 若公开 WebView Window 对象，它会被递归序列化并触发 pythonnet 卡死。
        self._window = None

    def bind_window(self, window) -> None:
        self._window = window

    def native_ping(self):
        """无副作用的原生桥健康检查。"""
        return {"ok": True, "native": True, "pid": os.getpid()}

    def _dialog(self, kind, *, multiple=False, current=""):
        import webview
        if self._window is None:
            return []
        try:
            result = self._window.create_file_dialog(kind, directory=str(current or ""), allow_multiple=multiple)
        except Exception as exc:
            logger.warning("native dialog failed: %s", exc)
            return []
        if not result:
            return []
        if isinstance(result, (str, os.PathLike)):
            return [str(result)]
        return [str(item) for item in result]

    def pick_cover_files(self):
        import webview
        exts = "*.mp3;*.flac;*.m4a;*.ogg;*.oga;*.mgg;*.mgg0;*.mgg1;*.mggl;*.mflac;*.mflac0;*.mflac1;*.mflach;*.mflacl;*.mflacm;*.mmp4"
        if self._window is None:
            return []
        try:
            result = self._window.create_file_dialog(
                webview.FileDialog.OPEN, allow_multiple=True,
                file_types=("支持的音频 (" + exts + ")", "所有文件 (*.*)"),
            )
        except Exception as exc:
            logger.warning("pick files failed: %s", exc)
            return []
        if not result:
            return []
        return [str(result)] if isinstance(result, (str, os.PathLike)) else [str(item) for item in result]

    def pick_cover_folder(self):
        import webview
        return self._dialog(webview.FileDialog.FOLDER, multiple=True)

    def choose_cover_output(self, current=""):
        import webview
        result = self._dialog(webview.FileDialog.FOLDER, multiple=False, current=current)
        return result[0] if result else ""


def parse_args(argv=None):
    parser = argparse.ArgumentParser(description="音乐工作台 GUI 版")
    parser.add_argument("--version", action="version", version=f"{APP_TITLE} GUI {APP_VERSION}")
    parser.add_argument("--debug", action="store_true", help="打开 WebView2 开发者工具")
    parser.add_argument("--port", type=int, default=0, help="本地网关端口，0 为自动选择")
    parser.add_argument("--no-window", action="store_true", help="仅启动本地服务，不创建桌面窗口（测试/调试）")
    parser.add_argument("--info-file", default="", help=argparse.SUPPRESS)
    return parser.parse_args(argv)


def main(argv=None) -> int:
    args = parse_args(argv)
    setup_logging()
    if not (APP_DIR / "legacy_views" / "alac_embed.html").is_file():
        try:
            from build_legacy_views import main as build_views
            build_views()
        except Exception as exc:
            logger.exception("legacy views generation failed: %s", exc)

    node = AlacNodeService()
    alac_ok = node.start()
    logger.info("ALAC node service: ok=%s base=%s error=%s", alac_ok, node.base_url, node.error)
    gateway = start_gateway(node, args.port)
    url = f"http://127.0.0.1:{gateway.port}/"
    info = {
        "app": "music-workbench-gui", "version": APP_VERSION, "url": url, "port": gateway.port,
        "node_base": node.base_url, "alac_ok": alac_ok, "alac_error": node.error, "pid": os.getpid(),
    }
    logger.info("gateway: %s", info)
    if args.info_file:
        try:
            Path(args.info_file).write_text(json.dumps(info, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        except Exception:
            logger.exception("could not write info file")
    # pythonw.exe（双击启动器）没有控制台，sys.stdout 为 None；此时只写日志。
    if sys.stdout is not None:
        try:
            print(json.dumps(info, ensure_ascii=False), flush=True)
        except Exception:
            pass

    if args.no_window:
        try:
            while True:
                time.sleep(1)
        except KeyboardInterrupt:
            pass
        finally:
            gateway.shutdown()
            gateway.server_close()
            node.stop()
        return 0

    try:
        import webview
        api = NativeApi()
        window = webview.create_window(
            "音乐工作台 · GUI", url=url, js_api=api, width=1360, height=920,
            min_size=(1080, 720), background_color="#F3F9FF", text_select=True,
        )
        api.bind_window(window)
        logger.info("starting Edge WebView2 window")
        try:
            webview.start(debug=args.debug, gui="edgechromium")
        except Exception:
            logger.exception("edgechromium failed, trying default GUI")
            webview.start(debug=args.debug)
        return 0
    except Exception as exc:
        logger.exception("GUI failed")
        print("GUI 启动失败：" + str(exc), file=sys.stderr)
        return 1
    finally:
        node.stop()
        gateway.shutdown()
        gateway.server_close()
        logger.info("stopped")


if __name__ == "__main__":
    raise SystemExit(main())
