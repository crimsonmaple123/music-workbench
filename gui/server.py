#!/usr/bin/env python3
"""音乐工作台 GUI · 本地网关 + 封面 REST API + 旧 ALAC Node 服务托管。"""

from __future__ import annotations

import base64
import io
import json
import mimetypes
import os
import shutil
import socket
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import asdict
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

from PIL import Image

APP_DIR = Path(__file__).resolve().parent
REPO_ROOT = APP_DIR.parent
WORKSPACE_DIR = REPO_ROOT
WEB_DIR = APP_DIR / "web"
COVER_ENGINE_DIR = APP_DIR / "engines" / "cover"
if str(COVER_ENGINE_DIR) not in sys.path:
    sys.path.insert(0, str(COVER_ENGINE_DIR))

from cover_core import (  # noqa: E402
    DEFAULT_QUALITY,
    PROVIDER_ORDER,
    QUALITY_CHOICES,
    SUPPORTED_EXTS,
    CoverService,
    SongCandidate,
    collect_supported_files,
)

APP_ID = "music-workbench-gui"
APP_TITLE = "音乐工作台"
APP_VERSION = "v2"
DEFAULT_COVER_OUTPUT = Path(os.environ.get("MUSIC_WORKBENCH_COVER_OUTPUT") or (APP_DIR / "封面下载")).expanduser()
COVER_CACHE = APP_DIR / "cache"
LOGS_DIR = APP_DIR / "logs"

QUALITY_LABELS = {
    "original": "原始最高清（推荐）",
    "1500": "限制最大边 1500",
    "1200": "限制最大边 1200",
    "800": "限制最大边 800",
    "500": "限制最大边 500",
    "300": "限制最大边 300",
}


def _quality(value: Any) -> str | int:
    if value is None or str(value).lower() in {"", "original"}:
        return DEFAULT_QUALITY
    try:
        return int(value)
    except (TypeError, ValueError):
        return DEFAULT_QUALITY


def _service(output_dir: Any = None) -> CoverService:
    out = Path(str(output_dir)).expanduser() if output_dir else DEFAULT_COVER_OUTPUT
    return CoverService(cache_dir=COVER_CACHE, output_dir=out, timeout=20)


def _candidate(payload: dict[str, Any]) -> SongCandidate:
    return SongCandidate(
        provider=str(payload.get("provider") or ""),
        track_id=str(payload.get("track_id") or ""),
        name=str(payload.get("name") or ""),
        singer=str(payload.get("singer") or ""),
        album=str(payload.get("album") or ""),
        duration_ms=int(payload.get("duration_ms") or 0),
        cover_ref=str(payload.get("cover_ref") or ""),
    )


def _thumbnail_data_url(data: bytes, size: int = 250) -> str:
    try:
        with Image.open(io.BytesIO(data)) as source:
            source.load()
            if source.mode not in {"RGB", "RGBA"}:
                image = source.convert("RGBA" if "transparency" in source.info else "RGB")
            else:
                image = source.copy()
            if image.mode == "RGBA":
                background = Image.new("RGB", image.size, "#ffffff")
                background.paste(image, mask=image.getchannel("A"))
                image = background
            image.thumbnail((size, size), Image.Resampling.LANCZOS)
            buffer = io.BytesIO()
            image.save(buffer, format="JPEG", quality=88, optimize=True)
            return "data:image/jpeg;base64," + base64.b64encode(buffer.getvalue()).decode("ascii")
    except Exception:
        return ""


def _result_payload(result) -> dict[str, Any]:
    data = result.to_dict()
    if result.ok and result.output_path and Path(result.output_path).is_file():
        try:
            data["preview_data_url"] = _thumbnail_data_url(Path(result.output_path).read_bytes())
        except Exception:
            data["preview_data_url"] = ""
    return data


def find_free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


class AlacNodeService:
    """拉起并管理原有 ALAC Node 本地服务；不改动它的任何核心文件。"""

    def __init__(self) -> None:
        self.process: subprocess.Popen | None = None
        self.port: int | None = None
        self.error: str | None = None
        self.log_handle = None
        self.log_path = LOGS_DIR / "alac-server.log"

    @property
    def base_url(self) -> str | None:
        return f"http://127.0.0.1:{self.port}" if self.port else None

    def start(self, timeout: float = 20.0) -> bool:
        node = shutil.which("node.exe") or shutil.which("node")
        server_script = WORKSPACE_DIR / "ALAC-Encoder" / "workbench" / "server.mjs"
        if not node:
            self.error = "未找到 Node.js，ALAC 转换页暂不可用；音乐解密与封面获取不受影响。"
            return False
        if not server_script.is_file():
            self.error = f"未找到 ALAC 服务脚本：{server_script}"
            return False
        LOGS_DIR.mkdir(parents=True, exist_ok=True)
        self.log_handle = self.log_path.open("a", encoding="utf-8", errors="replace")
        last_error = ""
        for _attempt in range(3):
            port = find_free_port()
            env = os.environ.copy()
            env.update({
                "MUSIC_WORKBENCH_HOST": "127.0.0.1",
                "MUSIC_WORKBENCH_PORT": str(port),
                "MUSIC_WORKBENCH_PORT_TRIES": "1",
                "MUSIC_WORKBENCH_NO_OPEN": "1",
            })
            flags = getattr(subprocess, "CREATE_NO_WINDOW", 0) if os.name == "nt" else 0
            try:
                proc = subprocess.Popen(
                    [node, str(server_script), "--port", str(port)],
                    cwd=str(WORKSPACE_DIR), env=env, stdout=self.log_handle, stderr=self.log_handle,
                    creationflags=flags,
                )
            except Exception as exc:
                self.error = f"ALAC 服务启动失败：{exc}"
                return False
            deadline = time.time() + timeout
            while time.time() < deadline:
                if proc.poll() is not None:
                    last_error = f"ALAC 服务提前退出（code={proc.returncode}）"
                    break
                try:
                    with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/status", timeout=1.2) as response:
                        payload = json.loads(response.read().decode("utf-8", "replace"))
                    if payload.get("app") == "music-workbench":
                        self.process, self.port, self.error = proc, port, None
                        return True
                except Exception as exc:
                    last_error = str(exc)
                time.sleep(0.18)
            try:
                proc.terminate()
                proc.wait(timeout=2)
            except Exception:
                try:
                    proc.kill()
                except Exception:
                    pass
        self.error = f"ALAC 服务未就绪：{last_error}"
        return False

    def stop(self) -> None:
        proc = self.process
        self.process = None
        if proc is not None and proc.poll() is None:
            try:
                proc.terminate()
                proc.wait(timeout=3)
            except Exception:
                try:
                    proc.kill()
                except Exception:
                    pass
        if self.log_handle is not None:
            try:
                self.log_handle.close()
            except Exception:
                pass
            self.log_handle = None


class GatewayServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True

    def __init__(self, address: tuple[str, int], node_service: AlacNodeService) -> None:
        super().__init__(address, GatewayHandler)
        self.node_service = node_service
        self.port = int(self.server_address[1])


class GatewayHandler(BaseHTTPRequestHandler):
    server: GatewayServer
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt: str, *args: Any) -> None:
        return

    # --------------------------------------------------------------- helpers
    def _json(self, status: int, payload: dict[str, Any]) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _read_json(self) -> dict[str, Any]:
        length = int(self.headers.get("Content-Length") or 0)
        if length > 4 * 1024 * 1024:
            raise ValueError("请求体过大")
        raw = self.rfile.read(length) if length else b"{}"
        value = json.loads(raw.decode("utf-8"))
        if not isinstance(value, dict):
            raise ValueError("JSON 必须为对象")
        return value

    def _static(self, path: str) -> None:
        if path == "/":
            rel = "index.html"
        elif path.startswith("/cover/"):
            rel = path.lstrip("/")
            if rel.endswith("/"):
                rel += "index.html"
        else:
            rel = path.lstrip("/")
        full = (WEB_DIR / rel).resolve()
        try:
            full.relative_to(WEB_DIR.resolve())
        except ValueError:
            self.send_error(403)
            return
        if not full.is_file():
            self.send_error(404)
            return
        data = full.read_bytes()
        mime = mimetypes.guess_type(str(full))[0] or "application/octet-stream"
        if full.suffix == ".js":
            mime = "application/javascript; charset=utf-8"
        elif full.suffix == ".html":
            mime = "text/html; charset=utf-8"
        elif full.suffix == ".css":
            mime = "text/css; charset=utf-8"
        self.send_response(200)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    # ------------------------------------------------------------------- GET
    def do_GET(self) -> None:
        try:
            parsed = urllib.parse.urlsplit(self.path)
            if parsed.path == "/api/config":
                node = self.server.node_service
                self._json(200, {
                    "ok": True, "app": APP_ID, "title": APP_TITLE, "version": APP_VERSION,
                    "node_base": node.base_url, "alac_error": node.error,
                    "legacy_base": "/gui/legacy_views",
                    "workspace": str(WORKSPACE_DIR),
                })
                return
            if parsed.path == "/api/cover/config":
                self._json(200, {
                    "ok": True, "providers": list(PROVIDER_ORDER), "quality_choices": list(QUALITY_CHOICES),
                    "quality_labels": QUALITY_LABELS, "default_quality": DEFAULT_QUALITY,
                    "default_output": str(DEFAULT_COVER_OUTPUT),
                })
                return
            self._static(parsed.path)
        except (BrokenPipeError, ConnectionResetError):
            return
        except Exception as exc:
            self._json(500, {"ok": False, "error": f"{type(exc).__name__}: {exc}"})

    # ------------------------------------------------------------------ POST
    def do_POST(self) -> None:
        try:
            parsed = urllib.parse.urlsplit(self.path)
            payload = self._read_json()
            route = parsed.path
            if route == "/api/cover/search":
                keyword = str(payload.get("keyword") or "").strip()
                providers = [p for p in (payload.get("providers") or PROVIDER_ORDER) if p in PROVIDER_ORDER]
                svc = _service()
                batch = svc.search_all(keyword, providers or list(PROVIDER_ORDER), limit=int(payload.get("limit") or 10))
                self._json(200, {
                    "ok": True, "keyword": batch.keyword, "providers": batch.providers,
                    "counts": batch.counts(), "errors": batch.errors,
                    "results": [asdict(c) for c in batch.results],
                })
                return
            if route == "/api/cover/preview":
                candidate = _candidate(payload.get("candidate") or {})
                svc = _service(payload.get("output_dir"))
                cover = svc.fetch_preview_cover(candidate, _quality(payload.get("quality")))
                self._json(200, {
                    "ok": True,
                    "cover": {
                        "provider": cover.provider, "width": cover.width, "height": cover.height,
                        "format": cover.format, "mime": cover.mime, "bytes": cover.size_bytes,
                        "source": cover.source, "url": cover.url,
                        "native_width": cover.native_width or cover.width,
                        "native_height": cover.native_height or cover.height,
                        "thumbnail": _thumbnail_data_url(cover.data),
                    },
                })
                return
            if route == "/api/cover/download":
                candidate = _candidate(payload.get("candidate") or {})
                svc = _service(payload.get("output_dir"))
                result = svc.fetch_candidate(candidate, _quality(payload.get("quality")), overwrite=bool(payload.get("overwrite")))
                self._json(200, {"ok": True, "result": _result_payload(result)})
                return
            if route == "/api/cover/process_file":
                svc = _service(payload.get("output_dir"))
                providers = [p for p in (payload.get("providers") or PROVIDER_ORDER) if p in PROVIDER_ORDER]
                result = svc.process_file(
                    str(payload.get("path") or ""), _quality(payload.get("quality")),
                    overwrite=bool(payload.get("overwrite")), providers=providers or list(PROVIDER_ORDER),
                )
                self._json(200, {"ok": True, "result": _result_payload(result)})
                return
            if route == "/api/cover/scan":
                paths = payload.get("paths") or []
                files: list[dict[str, str]] = []
                stats = {"added_raw": 0, "unsupported": 0, "missing": 0, "folders": 0}
                for raw in paths:
                    text = str(raw or "").strip().strip("{}")
                    if text.startswith("file://"):
                        text = urllib.request.url2pathname(urllib.parse.unquote(urllib.parse.urlsplit(text).path))
                        if text.startswith("\\") and len(text) > 2 and text[2] == ":":
                            text = text[1:]
                    if not text:
                        continue
                    path = Path(text)
                    if path.is_dir():
                        found = collect_supported_files(path)
                        stats["folders"] += 1
                        if not found:
                            stats["unsupported"] += 1
                        for item in found:
                            resolved = item.resolve()
                            files.append({"path": str(resolved), "name": resolved.name})
                    elif path.is_file():
                        if path.suffix.lower() not in SUPPORTED_EXTS:
                            stats["unsupported"] += 1
                            continue
                        resolved = path.resolve()
                        files.append({"path": str(resolved), "name": resolved.name})
                    else:
                        stats["missing"] += 1
                self._json(200, {"ok": True, "files": files, "stats": stats})
                return
            if route == "/api/cover/open_folder":
                folder = Path(str(payload.get("path") or DEFAULT_COVER_OUTPUT))
                folder.mkdir(parents=True, exist_ok=True)
                if os.name == "nt":
                    os.startfile(str(folder))  # type: ignore[attr-defined]
                self._json(200, {"ok": True, "path": str(folder)})
                return
            self._json(404, {"ok": False, "error": "API not found"})
        except (BrokenPipeError, ConnectionResetError):
            return
        except Exception as exc:
            self._json(200, {"ok": False, "error": str(exc) or type(exc).__name__})


def start_gateway(node_service: AlacNodeService, port: int = 0) -> GatewayServer:
    server = GatewayServer(("127.0.0.1", port), node_service)
    thread = threading.Thread(target=server.serve_forever, name="music-workbench-gateway", daemon=True)
    thread.start()
    return server
