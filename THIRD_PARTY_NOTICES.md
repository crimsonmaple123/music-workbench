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

## 字体与截图

- 界面使用系统字体（Segoe UI、Microsoft YaHei、Consolas 等），仓库未捆绑字体文件。
- `docs/screenshots/` 仅包含本项目界面截图，使用合成或测试音频生成；不含商业音乐文件。
