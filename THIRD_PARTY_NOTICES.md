# Third-Party Notices

本项目整体以 GPL-3.0-only 发布。以下组件/参考项目不归本仓库作者所有，特此说明。

## FFmpeg / FFprobe

- 项目：[FFmpeg](https://ffmpeg.org/)
- 分发构建：[Gyan.dev FFmpeg Builds](https://www.gyan.dev/ffmpeg/builds/)
- 固定版本：`ffmpeg 9.1-full_build-www.gyan.dev`
- 归档：`https://www.gyan.dev/ffmpeg/builds/packages/ffmpeg-9.1-full_build.7z`
- SHA-256：`1a86f2c8b51b4990ae9a0b0f8bd4f345f5c79389d293ac3fda128a58ec507b16`
- 该构建启用了 `--enable-gpl --enable-version3`，适用 GNU GPL v3。

源代码仓库不包含 FFmpeg 二进制。`scripts/setup-ffmpeg.ps1` 在系统没有可用 FFmpeg 时才下载未修改的官方归档，校验 SHA-256，并把 `ffmpeg.exe`、`ffprobe.exe` 与归档自带的 `LICENSE`（保存为 `ALAC-Encoder/libs/FFMPEG_LICENSE.txt`）放入本地 `libs` 目录。Windows 便携发布包如附带这些二进制，同样附带其许可证原文。

FFmpeg 的完整对应源码与构建信息见上述官网及 Gyan.dev 页面。

## AudioDecrypt

- 项目：[0x77fe/AudioDecrypt](https://github.com/0x77fe/AudioDecrypt)
- 许可证：GNU GPL v3
- 用途：音乐解密算法研究参考。本仓库的 `music-decrypt/audio_unlock.py` 与音乐解密前端相关实现参考了该项目的公开研究；因此本仓库整体采用 GPL-3.0-only。

本仓库**没有**重新分发第三方 `【微信公众号-极客会】` 的 EXE、ZIP、预打包前端、目标程序副本或逆向实验样本。原始第三方二进制与真实歌曲样本均被排除。

## PyCryptodome（可选依赖）

- 项目：[PyCryptodome](https://www.pycryptodome.org/)
- 用途：仅 `music-decrypt/audio_unlock.py` 命令行参考实现需要 `from Crypto.Cipher import AES`。
- 未随本仓库捆绑；由用户通过 `python -m pip install pycryptodome` 单独安装。其许可证与版权归 PyCryptodome 项目所有。

## Python GUI v2 依赖（不随仓库捆绑）

- **pywebview**：BSD-3-Clause，桌面窗口与原生文件对话框桥；通过 `gui/requirements.txt` 由用户安装。
- **pythonnet / clr_loader / cffi / pycparser / proxy_tools / bottle** 等 pywebview 的传递依赖，按其各自许可证发布。
- **Microsoft Edge WebView2 Runtime**：Microsoft 专有组件，随 Windows 10/11 分发或由 Microsoft 官方安装器安装；本仓库不重分发其二进制。
- **Pillow**：HPND License，用于 GUI 侧图片解码、格式识别、缩略图、上限缩小与测试夹具生成。
- **mutagen**：GPL-2.0-or-later，用于本地音频标签与内嵌封面读取；本项目整体按 GPL-3.0-only 发布。
- **Node.js**：由用户环境提供，不随仓库捆绑。

## 封面来源

- `gui/engines/cover/cover_core.py` 通过 QQ 音乐、网易云音乐、酷狗音乐公开可访问的搜索/详情/CDN 接口读取歌曲信息与封面；项目与这些平台没有隶属、合作或官方背书关系。
- 服务名称、歌曲、专辑与封面艺术归原权利人所有；本仓库不包含预下载的封面缓存或商业音频。用户应只获取与使用有权处理的内容，并自行遵守所在地法律及平台条款。
- 公开接口可能随时变化；项目不保证接口持续可用，也不保证目录中每个翻唱/重制候选与用户目标录音一致，下载前应在候选窗预览确认。

## 字体与截图

- 界面使用系统字体（Segoe UI、Microsoft YaHei、Consolas 等），仓库未捆绑字体文件。
- `docs/screenshots/` 仅包含本项目界面截图，不含音频文件。v2 封面页/候选窗截图中所显示的封面是运行公开接口得到的单张界面预览示例；实际封面缓存与下载文件不提交到仓库。
