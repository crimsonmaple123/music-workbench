#!/usr/bin/env python3
"""从旧工作台 HTML 生成仅用于 iframe 嵌入的派生视图，原文件保持不变。

旧版已自带解密/ALAC 两套成熟样式与逻辑；新外壳只需要隐藏旧的左侧模式切换按钮，
避免与新侧栏重复。这里不改任何脚本、DOM 或算法，只追加一条覆盖样式。
"""

from __future__ import annotations

import hashlib
import json
from pathlib import Path

APP_DIR = Path(__file__).resolve().parent
WORKSPACE = APP_DIR.parent
OUT_DIR = APP_DIR / "legacy_views"

SOURCES = {
    "decrypt_embed.html": WORKSPACE / "音乐平台加密音频转换工具" / "音乐解密工作台.html",
    "alac_embed.html": WORKSPACE / "音乐工作台.html",
}
OVERRIDE = """
<!-- 由 music-workbench-gui 生成的嵌入视图：仅在 iframe 中隐藏旧模式切换按钮。 -->
<style id="mwq-embed-override">
  .wb-mode-switch { display: none !important; }
  html { scrollbar-gutter: stable; }
  body { min-height: 100vh; }
</style>
"""


def main() -> int:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    manifest = {}
    for name, source in SOURCES.items():
        html = source.read_text(encoding="utf-8")
        if "wb-mode-switch" not in html:
            raise SystemExit(f"旧页面缺少预期结构：{source}")
        if 'id="mwq-embed-override"' in html:
            raise SystemExit(f"源文件意外包含派生标记：{source}")
        if "</head>" not in html:
            raise SystemExit(f"旧页面缺少 </head>：{source}")
        derived = html.replace("</head>", OVERRIDE + "</head>", 1)
        target = OUT_DIR / name
        target.write_text(derived, encoding="utf-8", newline="\n")
        manifest[name] = {
            "source": str(source.relative_to(WORKSPACE)),
            "source_sha256": hashlib.sha256(source.read_bytes()).hexdigest(),
            "derived_sha256": hashlib.sha256(target.read_bytes()).hexdigest(),
            "derived_bytes": target.stat().st_size,
            "override": "only hides .wb-mode-switch for embedding; scripts/styles/markup unchanged",
        }
        print(f"generated {name}: {target.stat().st_size} bytes")
    (OUT_DIR / "views.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
