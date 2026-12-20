# Music Workbench · 音乐工作台 GUI v2

Windows 本地优先的三合一音乐桌面工作台：**音乐解密**、**ALAC 无损转换**、**三来源高清封面获取**。文件处理全部停留在本机，不需要登录，不上传云端。

v2 在原有 ALAC / 解密能力之上增加原生桌面外壳与全新封面获取页；原来的两个 HTML 工作台原样保留，既是新 GUI 的页面引擎，也可以继续单独使用。

![默认状态：侧栏自动隐藏，整个窗口是一张浅蓝画布](docs/screenshots/v2/01_cover_default_rail_hidden.jpg)

## v2 亮点

- **一个原生窗口、三个页面**：pywebview 6 + 系统 Microsoft Edge WebView2，非浏览器标签页；窗口约 1360×920，高 DPI。
- **旧页面不重写**：音乐解密与原 ALAC 红白界面继续使用原始 HTML/CSS/JS；新外壳通过 iframe 隔离并保留任务状态。
- **新的浅蓝封面获取页**：支持 QQ 音乐 / 网易云 / 酷狗三来源搜索、多候选真实预览、用户选定后才下载。
- **只取真实最高清**：默认不固定尺寸、不把插值放大当高清；也支持按最大边在本机从原图缩小。
- **轻量自动隐藏侧栏**：默认完全收起，鼠标抵达屏幕左缘弹出；导航只保留三组静态文字，悬停时对应主题色的自由光雾与细光丝向右连续流动，没有圆环、边框、底板或下划线。
- **桌面端原生文件能力**：封面页可选文件/文件夹，pywebview 的拖放路径能力已接入；设置 `MUSIC_WORKBENCH_COVER_OUTPUT` 可自定义默认输出目录。

![悬停“封面获取”文字时，浅蓝光雾与细光丝从文字区域向右流动](docs/screenshots/v2/02_hover_cover_lightblue_wind.jpg)

> 截图为实际本地服务页面在 Chromium 中按 1484×1037 抓取。流光图是在动画约 520ms 处暂停的一帧，方便看清形态；实际交互为鼠标悬停文字期间连续循环，移开立即停止。

## 1. 快速开始（桌面 GUI v2）

### 环境

- Windows 10/11 x64
- Python 3.10+（已在 Python 3.14 实测）
- Microsoft Edge WebView2 Runtime（Windows 11 及多数 Windows 10 已自带）
- Node.js 18+ 与 FFmpeg / FFprobe：ALAC 转换页使用；FFmpeg 在 PATH 即可，也可用仓库 `scripts/setup-ffmpeg.ps1` 准备
- 音乐解密页是纯前端离线逻辑；仅运行 Python 参考实现 `music-decrypt/audio_unlock.py` 时需要额外安装 `pycryptodome`

```powershell
git clone https://github.com/crimsonmaple123/music-workbench.git
cd music-workbench

python -m pip install -r gui\requirements.txt
.\启动音乐工作台GUI版.cmd
```

也可以直接运行：

```powershell
python .\gui\app.py
# 需要排查 WebView 时显示开发者工具
python .\gui\app.py --debug
```

启动器用真实 `pythonw.exe` 打开窗口；GUI 会在两个随机空闲的回环端口分别启动本地网关和原 ALAC Node 服务，正常关窗时两者自动结束。

默认封面输出目录是 `gui\封面下载`，原图缓存是 `gui\cache\covers_v2`，日志在 `gui\logs`。这些运行时文件都被 `.gitignore` 排除。

### 三个页面

| 页面 | 说明 |
|---|---|
| 封面获取 | 新写的浅蓝主题 Web UI；REST 调用仓库内 `gui/engines/cover/cover_core.py` |
| 音乐解密 | 原深色 HTML 页面原样运行；保留 NCM / KGM / KGMA / VPR 等原支持范围、拖放、批量进度、输出选项 |
| ALAC 转换 | 原红白 Apple 风格页面原样运行；继续由原 `ALAC-Encoder/workbench/server.mjs`、`alac-core.mjs` 与 FFmpeg 提供能力 |

![原音乐解密界面与新侧栏融合，青绿色光雾对应音乐解密主题](docs/screenshots/v2/04_hover_decrypt_teal_wind.jpg)

![原 ALAC 红白界面，红色光雾对应 ALAC 主题](docs/screenshots/v2/05_hover_alac_red_wind.jpg)

## 2. 侧栏交互

### 自动隐藏

- 导航默认收起在左侧屏幕之外，舞台占满整窗；没有白色竖栏、分割线或投影。
- 鼠标进入左侧屏幕边缘的透明感应区，侧栏约 0.36 秒滑出，页面同步让位 112px。
- 鼠标离开后约 0.26 秒自动收回；只在边缘轻扫没有停留时，1.65 秒保护计时也会收回。
- 外壳背景透明融合：解密页呈暗青、ALAC 页呈粉白、封面页呈浅蓝。

### 只保留文字与自由形态流光

每个导航项只有一个横向文字标签：**音乐解密 / ALAC 转换 / 封面获取**。没有编号、下划线、焦点外框、圆角胶囊、方形底板、圆形光环、波纹圈或任何封闭几何轮廓。

鼠标悬停在某个文字区域期间，才从文字附近浮现该页主题色的流光：

- **光雾**：多团不同大小、位置、宽高比的柔光叠成不规则云絮，经模糊与倾斜拉伸；全部边缘淡出到透明。
- **光丝**：几条长短、粗细、纵向位置不同的渐隐细丝，随风的倾斜和位移拉长、向右飘散，不是固定横线。
- 光雾周期 4.2 秒、光丝周期 2.95 秒，线性无限循环，错开相位；首尾均淡到全透明，连续平滑、无缝衔接。
- 文字不位移、不变色、不泛光、不参与动画，保持清晰可读。
- 光效不占布局、不接收输入；鼠标移开或侧栏收回立即停止，空闲时无动画。

| 导航文字 | 主题色 |
|---|---|
| 音乐解密 | 青绿 `#53e3cf` |
| ALAC 转换 | 红 `#ff4b43` |
| 封面获取 | 浅蓝 `#45b4ff` |

## 3. 封面获取

### 三来源原始最高清

界面默认清晰度为 **原始最高清（推荐）**：

| 来源 | 默认取图规则 | 实测例子 |
|---|---|---|
| QQ 音乐 | 依次尝试 `1500 → 1200 → 800 → 500 → 300`，取首个有效真实图片并记录实际尺寸 | `错把风月入墨` 1500×1500 JPEG；《晴天》1500 档实际 1477×1477 |
| 网易云 | `al.picUrl` 去掉查询参数、HTTP→HTTPS 后直接下载裸原图；以 Pillow 实际解码判断格式 | `错把风月入墨` 3000×3000 JPEG；《光年之外》原图 5000×5000 JPEG；部分歌曲 URL 为 `.jpg` 但实际是 PNG |
| 酷狗 | 删除 `union_cover` 模板的 `{size}/` 段，直接取原始路径 | `错把风月入墨` 3000×3000 JPEG；《晴天》1477×1477；《十年》原生仅 500×500 |

酷狗 CDN 接受 2048/3000/4096 等尺寸参数，但超过原生只做插值放大，不增加真实细节；因此默认绝不请求放大图。QQ 档位和网易云原图上限都随歌曲实际资源变化，不统一写死。

### 多候选、先预览后下载

- 并行查询三来源，某个来源失败会在候选窗提示，不阻塞其他来源。
- 候选窗列出来源、歌名、歌手、专辑、时长；单击一行异步读取真实封面并显示缩略图、实际宽高、格式、字节数和来源。
- 双击或点“下载所选封面”只保存用户选中的版本；不会自动下载第一个搜索结果。
- 另可选最大边 `1500 / 1200 / 800 / 500 / 300`：先把最高清原图读入缓存，再用 Pillow LANCZOS 本地缩小；比原图更大的上限不会放大。

![三来源候选窗：21 个候选，选中网易云并预览真实 3000×3000 原图](docs/screenshots/v2/03_candidates_modal_netease_3000.jpg)

### 文件与输出

- 可拖入或选择多个文件、整个文件夹；递归扫描，自动去重并统计不支持/缺失路径。
- 普通音频无内嵌封面时按文件标签搜索并严格匹配；不匹配转“待确认”，不随意套错封面。
- 内嵌封面本地导出，零网络；PNG/JPEG 等真实格式决定扩展名。
- QQ MusicEx V1 文件读取 footer MID → QQ 详情 → QQ 最高清。
- 输出 `歌名 - 歌手.cover.jpg/.png/.webp`，不改写音频标签。
- `cache/covers_v2/<来源>/<资源>/` 保存原图与元数据；已有封面遇到更高像素新图会自动升级，相同或更低则跳过；`覆盖已有封面` 强制按当前选择重写。

## 4. 经典网页工作台（v1）继续保留

原有根目录 `启动音乐工作台.cmd` 及两个单独 HTML 不变；偏好浏览器标签页或不需要封面的用户仍可继续使用。

### ALAC / 音频整理

- 无损源（FLAC、WAV、AIFF、APE、WavPack 等）转 Apple Lossless（ALAC）`.m4a` 并做 PCM 校验。
- MP3、AAC、OGG、Opus、WMA 等有损源默认不转 ALAC：保留原音频码流/原格式，只按规则整理封面；高级开关才允许有损转 ALAC（仅统一格式，不提升音质）。
- 保留标题、歌手、专辑、歌词、章节、ReplayGain、MusicBrainz、自定义标签等元数据。
- 封面策略：原图宽或高 <600 完全不动；≥600×600 整理为 600×600 JPEG 且 ≤300 KiB，JPEG 质量档二分取满足体积的最高画质；仅 600×600 且 ≤300 KiB 的 JPEG 原样保留。
- 支持单文件、多文件、整文件夹拖放；输出到浏览器下载、自选文件夹或原文件目录。

### 音乐解密

- 原单文件 HTML 即可离线使用：`.ncm`（网易云）、`.kgm` / `.kgma`（酷狗，含 VPR 变体）。
- 浏览器端本地还原为 FLAC/MP3，文件不上传；保留原输出位置、批量进度与自动下载选项。
- `music-decrypt/audio_unlock.py` 是 Python 参考实现，需 `pycryptodome`。

### 经典入口与 CLI

```powershell
# 原网页工作台
.\启动音乐工作台.cmd

# ALAC 核心 CLI
node .\ALAC-Encoder\workbench\alac-cli.mjs "歌曲.flac" "歌曲.mp3"
node .\ALAC-Encoder\workbench\alac-cli.mjs --allow-lossy "歌曲.mp3"

# 解密 Python 参考实现
python -m pip install pycryptodome
python .\music-decrypt\audio_unlock.py "歌曲.ncm" ".\解密输出"
```

## 5. 架构

```text
pywebview 原生窗口（Edge WebView2）
└─ 本地网关 127.0.0.1:<随机端口>              gui/server.py
   ├─ 新外壳 web/index.html + shell.css/js
   │  └─ 三个页面 iframe 常驻，只显隐不销毁；左侧透明抽屉导航
   ├─ 封面页 iframe /cover/ → REST → gui/engines/cover/cover_core.py
   │  └─ Pillow 解码校验 + mutagen 本地标签 + v2 原图缓存
   └─ 原 ALAC Node 服务 127.0.0.1:<随机端口>  ALAC-Encoder/workbench/server.mjs
      ├─ /api/status、/api/convert 原协议不变
      └─ 托管 gui/legacy_views/{decrypt,alac}_embed.html
```

- **薄外壳，不重写旧引擎**：旧前端约 179 KB 自包含 HTML，Vanilla JS/CSS 无大型框架；重写成原生控件成本高、易走样，继续注入成更大的单体又增加耦合。因此保留成熟页面，在独立 iframe 中运行。
- `gui/legacy_views/` 是从仓库内原 HTML 生成的嵌入视图：只在 `</head>` 前追加约 218 字符样式以隐藏旧模式按钮，脚本/样式正文/算法完全不变；测试校验源与派生哈希。
- 封面核心从独立测试版整理进 `gui/engines/cover/cover_core.py`；音频处理仍是 Node 原实现。克隆仓库后**不需要工作区以外的任何文件**。
- 原生文件对话框只暴露最小 API：`pick_cover_files / pick_cover_folder / choose_cover_output`；封面 iframe 用白名单 `postMessage` RPC，不向子帧暴露 pywebview 的 Window/COM 对象。
- 所有服务只监听 `127.0.0.1`，没有遥测、账号、云上传或自动更新。

### 仓库结构

```text
music-workbench/
├─ 启动音乐工作台GUI版.cmd              # v2 新 GUI 入口（调用 gui 启动器）
├─ 启动音乐工作台.cmd                   # v1 经典网页入口
├─ 音乐工作台.html / 音乐平台加密音频转换工具/   # 原 v1 构建产物，保持不动
├─ gui/
│  ├─ app.py                            # pywebview 窗口 / 原生 API / 生命周期
│  ├─ server.py                         # 本地网关 / 封面 REST / Node 托管
│  ├─ requirements.txt
│  ├─ engines/cover/cover_core.py       # 三来源封面核心
│  ├─ web/                              # 外壳 + 浅蓝封面页
│  ├─ legacy_views/                     # 原 HTML 的嵌入派生视图
│  ├─ tests/                            # 回归 + 真实 WebView2 E2E + 运行时夹具生成
│  ├─ launch-gui.cmd                     # 纯 ASCII 启动桥，供根目录入口调用
│  └─ 启动音乐工作台GUI版.cmd
├─ ALAC-Encoder/workbench/              # 原 ALAC 引擎、CLI、前端源码与 smoke
├─ music-decrypt/                       # 解密 Python 参考实现
├─ scripts/setup-ffmpeg.ps1
├─ docs/screenshots/                    # v1 原截图 + v2/ 新截图
├─ LICENSE / THIRD_PARTY_NOTICES.md
└─ .gitignore
```

## 6. 配置

| 变量 | 作用 |
|---|---|
| `MUSIC_WORKBENCH_COVER_OUTPUT` | GUI 默认封面输出目录；未设置时为 `gui/封面下载` |
| `MW_FFMPEG` / `MUSIC_WORKBENCH_FFMPEG` / `FFMPEG_PATH` / `FFMPEG_HOME` | 原 ALAC 引擎查找 FFmpeg 的路径 |
| `MW_FFPROBE` / `MUSIC_WORKBENCH_FFPROBE` / `FFPROBE_PATH` | 可选指定 ffprobe |
| `MUSIC_WORKBENCH_PORT` / `PORT` | 原 Node ALAC 服务默认端口（新 GUI 会传随机可用端口） |

`python gui/app.py --port <PORT>` 可固定新网关端口；`--no-window` 只启动服务用于调试；`--debug` 打开 WebView 开发者工具。

## 7. 测试与 v2 验证

测试夹具在运行时用 Pillow、mutagen、FFmpeg 合成（带标签无封面 MP3、带内嵌 PNG 的 FLAC、合成 MusicEx 尾部），仓库**不提交**这些音频或任何真实歌曲、商业封面。

```powershell
$env:PYTHONUTF8 = "1"

# 1) 网关 / 封面 / 旧页哈希 / 真实 FLAC→ALAC
python .\gui\tests\test_workbench.py

# 2) 真实 Edge WebView2 原生窗口端到端（会联网检索公开封面）
python .\gui\tests\e2e_pywebview.py

# 3) 原 ALAC 引擎自包含冒烟测试
node .\ALAC-Encoder\workbench\tests\smoke.mjs
```

v2 发布前实测：

- 离线网关、旧页复用、封面 REST、合成夹具、真实 FLAC→ALAC：**26/26 通过**；`ffprobe` 确认输出 `codec_name=alac`、44100Hz、双声道、输入文件哈希不变。
- 真实 pywebview / Edge WebView2 桌面 E2E：**23/23 通过**；覆盖原生窗口、自动隐藏、悬停光雾/光丝、移开停止、原生 RPC、三来源 21 候选、网易云 3000×3000 落盘、解密/ALAC 切换与任务保留。
- 原有 ALAC `smoke.mjs` 与 v1 功能保持可用；v2 不修改旧算法与旧页面原件。

## 8. 边界与隐私

- 仓库不包含任何真实歌曲、商业音频、个人音乐库、下载封面缓存或 Apple Music 缓存；`.gitignore` 排除音频、缓存、日志、测试生成物。
- 封面来自 QQ 音乐 / 网易云 / 酷狗公开接口与 CDN，可能随平台调整、地区、版权或网络变化；候选相关度按接口原顺序展示，可能包含翻唱/伴奏，由用户预览确认。
- 封面只是旁路导出，不写回音频，也不替代平台版权授权；请只处理有权使用的内容。
- 原 ALAC 封面 600×600 / 300 KiB 是其输出规范，不是 Apple Music 的硬限制。
- 正常关闭窗口会清理托管的 Node 子进程；若在任务管理器强制终止 `pythonw.exe`，Windows 不执行清理代码，可能留下一个只监听随机回环端口的旧 Node 服务，重新启动不受影响。
- 一键 `.cmd`、PowerShell 脚本与桌面外壳面向 Windows；原 Node 核心理论可跨平台，但未提供其他系统的一键启动器。

## 许可证与第三方

本项目整体按 **GNU GPL v3.0 only（GPL-3.0-only）** 发布，详见 [`LICENSE`](LICENSE) 与 [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md)。v2 的桌面外壳、封面页、封面核心与测试同样按 GPL-3.0-only 提供。
