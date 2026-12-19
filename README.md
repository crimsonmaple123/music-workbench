# Music Workbench · 音乐工作台

一个 Windows 本地优先的双工作台：**红白主题的 ALAC 无损音乐工作台** + **深色主题的音乐解密工作台**。界面在同一个本地服务中切换，文件只在本机回环地址处理，不上传云端。

![ALAC 音乐工作台](docs/screenshots/alac-v2-desktop.png)

## 功能概览

### ALAC / 音频整理工作台

- 无损源（FLAC、WAV、AIFF、APE、WavPack 等）转为 Apple Lossless（ALAC）`.m4a`，并做 PCM 解码校验。
- **MP3、AAC、OGG、Opus、WMA 等有损源默认不转 ALAC**：保持原音频码流和原格式，只整理封面；原文件保持不变，不重复输出。
- 高级开关「允许有损源转为 ALAC」默认关闭、状态记忆；开启后才会把有损源转成 ALAC，并明确提示**仅统一格式，不提升音质**。
- 保留标题、歌手、专辑、专辑艺术家、日期、音轨/碟号、歌词、章节、ReplayGain、MusicBrainz、自定义标签等元数据；FFmpeg 默认封装丢掉的标签会补写为 MP4 freeform 原子。
- 支持输出到浏览器下载、自选文件夹、原文件所在文件夹；混合队列中的 `.m4a` 和 `.mp3` 可一起写入所选目录。
- 支持拖拽单文件、多个文件或整个文件夹；自动保存默认开启，可记住输出位置与开关状态。

#### 封面规则

| 原始封面 | 输出 |
|---|---|
| 宽或高小于 600（不足 600×600） | 图像完全不动：不缩放、不转格式、不限体积 |
| 正好 600×600、JPEG、≤300 KiB | 原样保留，不二次压缩 |
| 正好 600×600，但 >300 KiB 或不是 JPEG | 转成 600×600 JPEG，质量档二分取 ≤300 KiB 的最高画质 |
| 大于 600×600 | 按比例覆盖后居中裁成正方形，输出 600×600 JPEG，≤300 KiB |
| 非正方形且 ≥600×600 | 居中裁切后缩放，不拉伸变形 |

300 KiB 按 `307,200` 字节执行；质量档只搜索 JPEG `-q:v 2..31`，通常一次编码达标。封面编码只反复处理小图，不反复编码整首音频。

#### MP3 封面兼容 Apple Music

Apple Music 对 MP3 的 ID3v2 APIC 比较严格：

- 主封面必须是 `picture type = 3`（Cover / front），`0 = Other` 会被忽略；
- 部分 UTF-16 空描述（`encoding=1`、`FF FE 00 00`）会导致封面不被读取；
- 因此输出 MP3 的主 APIC 统一规范为：`encoding=0`（Latin-1）、空描述单个 `0`、`image/jpeg`、`picture type=3`。
- 如果封面图片本身不需要重编码，只重建 APIC 头，**原始图像字节、音频帧、ID3v1、padding、其他标签帧都不动**。
- 原本已是标准 Latin-1 + Front Cover 的文件保持原样复制。

> 小贴士：如果 Apple Music 刚刚导入的新文件没有封面，先完全退出 Apple Music 再重新打开。其后台封面服务/缓存偶尔会卡住，重启后本地内嵌封面会被重新提取。

![MP3 直通结果](docs/screenshots/alac-v2-mp3-passthrough.png)

### 音乐解密工作台

- 深色主题离线解密页，保留原有拖拽、批量文件夹、自动授权写回等交互。
- 支持 `.ncm`（网易云）以及 `.kgm` / `.kgma`（酷狗，含 VPR 变体）的本地解锁与原始音频恢复。
- 浏览器端解密逻辑集成在单一 HTML 中，无需联网或上传；`music-decrypt/audio_unlock.py` 另提供 Python 参考实现。
- 解密与 ALAC 页面在同一个 HTML 内通过左侧模式按钮切换；两个入口分别默认打开不同页面。

![音乐解密工作台](docs/screenshots/decrypt-desktop.png)

## 快速开始

### 环境要求

- Windows 10/11 x64
- [Node.js](https://nodejs.org/) 18 或更高版本
- FFmpeg + FFprobe。**已有系统 FFmpeg 时直接复用，无需下载**
- 系统自带的 PowerShell 与 `tar.exe`（仅在需要首次下载 FFmpeg 时使用）

### 1. 获取代码

```powershell
git clone https://github.com/crimsonmaple123/music-workbench.git
cd music-workbench
```

### 2. FFmpeg：优先复用已有安装

双击根目录的 `启动音乐工作台.cmd` 时会自动运行 `scripts/setup-ffmpeg.ps1`。也可以手动运行：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\setup-ffmpeg.ps1
```

检测优先级：

1. 脚本参数 `-FfmpegPath`
2. 环境变量 `MW_FFMPEG`、`MUSIC_WORKBENCH_FFMPEG`、`FFMPEG_PATH`、`FFMPEG_HOME`
3. 系统 `PATH` 中的 `ffmpeg.exe`
4. 项目内 `ALAC-Encoder\libs\ffmpeg.exe`（首次自动下载的兜底）

程序运行时的 `resolveTools()` 使用相同优先级（不再写死任何机器上的 `D:\...` 路径）。找到 FFmpeg 后还会检查：

- `ffmpeg -version` 能否执行；
- `ffprobe` 是否在同目录或环境变量/PATH 中可用；
- 是否包含 `alac` 与 `mjpeg` 编码器。

只有全部候选都不可用时才联网下载固定版本的官方 FFmpeg 9.1 full build，并校验 SHA-256 后放入 `ALAC-Encoder\libs\`。之后启动会直接复用本地文件，不重复下载。

自定义 FFmpeg 示例：

```powershell
$env:MW_FFMPEG = "E:\Tools\ffmpeg\bin\ffmpeg.exe"
.\启动音乐工作台.cmd
```

### 3. 启动

双击根目录的 `启动音乐工作台.cmd`。它会：

1. 检查 Node.js；
2. 调用 FFmpeg 检测/准备脚本；
3. 启动仅监听 `127.0.0.1` 的本地服务（默认端口 8765，被占用会自动顺延）；
4. 自动打开默认的 ALAC 红白工作台。

也可以直接打开已构建的 HTML：

- `音乐工作台.html`：默认进入 ALAC 页；
- `音乐平台加密音频转换工具\音乐解密工作台.html`：默认进入解密页。

> 纯静态打开时原解密页仍可离线使用；ALAC 转换需要本地 Node 服务，请用启动脚本。

## 命令行用法

### ALAC 核心 CLI

```powershell
# 无损源 → ALAC；有损源默认直通整理封面
node .\ALAC-Encoder\workbench\alac-cli.mjs "歌曲.flac" "歌曲.mp3"

# 显式允许有损源转 ALAC（仅统一格式，不提升音质）
node .\ALAC-Encoder\workbench\alac-cli.mjs --allow-lossy "歌曲.mp3"
```

默认不会覆盖已有文件；需要另存的封面优化 MP3 会使用 `名称 (封面优化).mp3`，重名时自动编号。

### 音乐解密 Python 参考实现

```powershell
python -m pip install pycryptodome
python .\music-decrypt\audio_unlock.py "歌曲.ncm" ".\解密输出"
python .\music-decrypt\audio_unlock.py "歌曲.kgm" ".\解密输出"
```

更详细说明见 [`music-decrypt/README.md`](music-decrypt/README.md)。

## 目录结构

```text
music-workbench/
├─ 启动音乐工作台.cmd                    # 启动入口：检查 Node/FFmpeg 后启动服务
├─ 音乐工作台.html                        # 构建产物：默认 ALAC 页
├─ 音乐平台加密音频转换工具/
│  └─ 音乐解密工作台.html                 # 构建产物：默认解密页
├─ scripts/
│  └─ setup-ffmpeg.ps1                    # 系统 FFmpeg 检测 + 固定版本下载校验
├─ ALAC-Encoder/
│  ├─ 把一个或多个文件拖到这里.bat
│  ├─ libs/
│  │  ├─ 用前读我.txt
│  │  └─ 把一个或多个文件拖到这里.bat
│  └─ workbench/
│     ├─ alac-core.mjs                    # 转换/直通/封面/ID3/APIC/MP4 标签核心
│     ├─ alac-cli.mjs                     # 命令行入口
│     ├─ server.mjs                       # 本地 HTTP 服务（仅 127.0.0.1）
│     ├─ build-html.mjs                   # 合并两个页面生成两个 HTML
│     ├─ frontend/
│     │  ├─ alac-app.js
│     │  ├─ alac-markup.html
│     │  ├─ alac-style.css
│     │  └─ decrypt-original.html         # 解密工作台原始源码
│     └─ tests/smoke.mjs                  # 合成音频自包含冒烟测试
├─ music-decrypt/
│  ├─ audio_unlock.py                     # NCM/KGM/KGMA 解密参考实现
│  └─ README.md
├─ docs/screenshots/                      # README 截图
├─ LICENSE                                # GPL-3.0
├─ THIRD_PARTY_NOTICES.md
└─ .gitignore
```

## 配置

| 变量 | 作用 |
|---|---|
| `MW_FFMPEG` / `MUSIC_WORKBENCH_FFMPEG` | 指定 ffmpeg 可执行文件或安装目录 |
| `FFMPEG_PATH` / `FFMPEG_HOME` | 常见 FFmpeg 环境变量，也支持目录或文件 |
| `MW_FFPROBE` / `MUSIC_WORKBENCH_FFPROBE` / `FFPROBE_PATH` | 可选，指定 ffprobe；默认用所选 ffmpeg 同目录版本 |
| `MUSIC_WORKBENCH_PORT` / `PORT` | 本地服务端口，默认 8765 |
| `MUSIC_WORKBENCH_NO_OPEN=1` | 启动服务但不自动打开浏览器 |

## 测试与构建

```powershell
# 自包含冒烟测试：合成 FLAC/MP3 + 测试卡，不依赖真实歌曲
node .\ALAC-Encoder\workbench\tests\smoke.mjs

# 重新生成两个合并 HTML
node .\ALAC-Encoder\workbench\build-html.mjs

# 语法检查
node --check .\ALAC-Encoder\workbench\alac-core.mjs
node --check .\ALAC-Encoder\workbench\alac-cli.mjs
node --check .\ALAC-Encoder\workbench\server.mjs
```

`smoke.mjs` 覆盖：

1. FLAC → ALAC，640×640 封面整理为 600×600，PCM/标签校验通过；
2. MP3 默认直通，APIC type 0 提升为 Front Cover(3)，UTF-16 头规范为 Latin-1/空描述，音频 PCM 不变；
3. 封面不需要重编码时只规范 APIC 头，不重编码图像。

## 设计说明与限制

- **本地与隐私**：ALAC 服务仅监听 `127.0.0.1`，处理结果只保存在本机；仓库不包含任何真实歌曲、商业音频、个人音乐库或 Apple Music 缓存。
- **不重复编码音频**：MP3 等直通路径只改标签/封面；ALAC 编码只对无损源或有损高级开关启用时执行。
- **MP3 原位改标签范围**：支持无 unsynchronisation、无扩展头、无 footer 的 ID3v2.3/2.4；不支持的标签布局会尝试 FFmpeg 流复制重封装，失败时回退原样复制并警告。
- **APIC 规范化范围**：规范化第一张主封面；其余非主封面帧保持原字节。若图片需重编码，则生成的 JPEG APIC 帧均使用标准 Latin-1 头。
- **封面预算**：600×600 / 300 KiB 是本项目的输出规范，不是 Apple Music 的硬限制；原生 Apple Music 下载可能保留更大的标准封面并通过商店目录获取云端封面。
- **解密实现**：仅处理用户有权处理的本地文件；支持范围以 `audio_unlock.py` 与 `decrypt-original.html` 当前实现为准。
- **跨平台**：核心 Node 逻辑可在其他平台运行，但一键 `.cmd`、PowerShell 安装脚本与拖拽 `.bat` 面向 Windows。

## 许可证与第三方

本项目整体按 **GNU General Public License v3.0 only（GPL-3.0-only）** 发布，详见 [`LICENSE`](LICENSE) 与 [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md)。

源代码仓库不包含 FFmpeg 可执行文件；首次无系统 FFmpeg 时由脚本下载官方 GPL 构建并附带其许可证。音乐解密算法研究参考了 GPL-3.0 的 AudioDecrypt 项目。
