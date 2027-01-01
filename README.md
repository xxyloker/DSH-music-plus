# DSH Music Plus · 经典复古风格音乐播放器

[![Listed on dsh-plugin.org](https://dsh-plugin.org/badges/listed.svg)](https://dsh-plugin.org/plugins/xxyloker/dsh-music-plus)
[![开放插件市场](https://img.shields.io/endpoint?url=https%3A%2F%2Fdshopen.polang.workers.dev%2Fbadge%2Fdsh-music-plus.json)](https://dshopen.org/zh/plugins/dsh-music-plus/)
[![DSH Market 收录徽章](https://raw.githubusercontent.com/2BingLing/dsh-market/master/assets/readme/badge-listed-zh.svg)](https://dsh.market/)
[![Awesome DSH Plugin](https://awesome-dsh-plugin.com/badge.svg)](https://awesome-dsh-plugin.com)

一个长在 DeepSeek Harness（DSH）**左侧会话栏**里的经典复古风格音乐播放器。它把主窗口、LCD 频谱、播放列表编辑器和 10 段均衡器都塞进了左侧栏底部（`sidebar.footer.action`，位于 Settings 上方），工作、聊天时随手切歌。

本项目授权 [DSH Plugin](https://dsh-plugin.org/) 收录本仓库，并在该站展示插件信息。

- 支持音频格式：**MP3、WMA、WAV、AAC、FLAC**（另外也扫描 M4A/M4B、OGG/OGA、Opus、WebM/WeBA）
- 左侧栏展开时显示完整播放器主窗口，右上角可最小化：最小化后只保留歌名、进度条、上一曲 / 播放暂停 / 下一曲和恢复按钮；折叠为 56px 图标栏时显示一个可点击的播放/暂停小按钮
- 经典复古播放器外观：蓝渐变标题栏、绿色 LCD 时间/频谱、跑马灯歌名、立体声平衡，中文按键：随机 / 循环 / 单曲 / 均衡 / 列表
- 播放列表：虚拟滚动列表、当前曲目高亮、添加导入本地文件、曲库拉取宿主曲库、移除 / 清空、键盘上下/Enter/Delete；可见行会自动探测并显示时长
- 10 段均衡器（31Hz / 62Hz / 125Hz / 250Hz / 500Hz / 1K / 2K / 4K / 8K / 16K）+ 增益 + 开关 / 重置，内置 9 组预设（流行 / 摇滚 / 古典 / 舞曲 / 电子 / 人声 / 重低音 / 高音 / 现场），实时作用于 Web Audio 信号链
- 频谱可视化使用 Web Audio `AnalyserNode`，没有音频数据时不伪造波形
- 支持本地文件拖拽进播放器（浏览器 IndexedDB 持久化，刷新后仍保留）；首次点击「添加」（读取本地音频文件）或「曲库」（读取音乐目录）时在 DSH 会话框里分别弹出原生审批卡片（直接复用 DSH 的 `conversation.approval.card`，与超出工作区时的授权界面一致；没有打开会话时改为在播放器面板内显示同样的确认提示），两个授权级别独立，各自允许一次后记住
- 曲库来源：点击「曲库」通过 DSH 原生目录选择器选择音乐文件夹（选择结果持久化，无需手动写配置；首次/默认仍会扫描 `~/Music` / `~/音乐`），解析 ID3v2、FLAC/OGG/Opus Vorbis Comment、M4A MP4 atoms、WAV RIFF INFO、WMA ASF 标签；没有标签时回退到文件名 `Artist - Title`
- 流式播放支持 HTTP `Range`，可拖动进度、断点续播
- 记住播放列表、当前曲目、进度、音量、平衡、随机/列表循环/单曲循环与 EQ 设置；支持系统媒体键（Media Session）
- 界面中英双语（跟随浏览器 `navigator.language`）

## 安装

**Windows（DSH 桌面端）**：打开 **Plugins → Add plugin**，输入 `dsh-music-plus`（或 `dsh-music-plus@0.1.3`），安装后重启 DSH 应用。桌面端使用自己的 `desktop` profile，命令行 `--profile web` 安装的插件不会出现在桌面端。

**Linux（`dsh web`）**：

```bash
dsh plugin --profile web add dsh-music-plus@0.1.3
```

`dsh plugin add` 使用的 pnpm 会跳过发布不足 24 小时的版本，所以上面固定了版本号；发布满 24 小时后可省略版本号，安装最新版：

```bash
dsh plugin --profile web add dsh-music-plus
```

安装后重启 `dsh web` 并刷新页面。

> **Linux 宿主依赖**：播放 WMA（以及裸 AAC）需要宿主安装 `ffmpeg` 并在 `PATH` 中（或设置 `DSH_FFMPEG_PATH` 为 ffmpeg 可执行文件的绝对路径，文件名需为 `ffmpeg` 或 `ffmpeg.exe`），插件会用它把这类音频转码为缓存 MP3；没有 `ffmpeg` 时这些曲目无法播放。详见下方「WMA / AAC 播放说明」。

在工程根目录（`DSH-music-plus`）本地安装（其它 profile 请把 `web` 换成对应名字）：

```bash
dsh plugin --profile web add .
```

安装完成后在左侧栏底部（Settings 上方）即可看到 `DSH MUSIC+` 播放器。

> 本插件同时声明了 host 与 client 两半。`webServer` 是可选服务：没有 Web 服务的 profile 仍能加载，只是宿主曲库接口不可用，客户端仍可导入本地文件。

## 使用

1. **宿主曲库**：首次点击播放列表里的 **曲库** 会先在 DSH 会话框中弹出「读取本地音乐文件夹」的原生审批卡片（复用 DSH 会话内与工具越权/超出工作区相同的审批界面，不另外绘制弹窗；没有打开会话时在播放器面板内显示确认提示）；点 `允许并选择` 后打开 DSH 原生的文件夹选择器，选择音乐文件夹后宿主会扫描并加入播放列表，选择结果写入 `$DSH_HOME/music-plus/directories.json` 持久化。目录授权只需一次，之后点 **曲库** 不再询问；插件默认仍会扫描已存在的 `~/Music`、`~/音乐`，打开播放器后首次会自动把宿主曲库加入播放列表。
2. **本地文件**：点主窗口的导入按钮（或播放列表 **添加**）首次会弹出「读取本地音频文件」的会话审批卡片（与曲库目录授权相互独立，需要分别授权；没有打开会话时在播放器面板内显示确认提示），点击 `允许并选择` 后打开系统文件选择器；文件授权一次后记住。也可以直接把音频文件拖进播放器。文件保存在当前浏览器 IndexedDB 中，不上传到互联网，拒绝授权则不选择文件。
3. **播放**：点击列表行或使用主窗口的 `上一首 / 播放 / 暂停 / 停止 / 下一首` 按钮。主窗口的 `VOL` / `BAL` 为音量与左右声道平衡。
4. **模式**：`随机` 随机播放、`循环` 列表循环、`单曲` 单曲循环、`均衡` 展开均衡器、`列表` 展开/收起播放列表。单曲循环与列表循环互斥；单曲循环只在当前曲目播放结束时生效，手动下一首仍会切歌。
5. **最小化**：主窗口标题栏右上角 `–` 可最小化，只保留歌名、进度条、上一曲、播放/暂停、下一曲和 `恢复` 按钮；最小化状态会记住。
6. **均衡器**：`开 / 关` 开关；拖动任一滑块会自动启用均衡器；`重置` 清零。
7. **曲目定位**：进度条、音量、平衡、EQ 滑块都支持鼠标/触摸拖动与键盘方向键（聚焦后）。

### WMA / AAC 播放说明

浏览器内核（Chromium / Electron）原生不能解码 WMA，部分浏览器对裸 AAC（ADTS）的支持也不稳定。宿主端会在检测到 `ffmpeg` 时自动把这类文件转码为缓存 MP3（带 Range 播放，可拖动进度）：

- 安装 `ffmpeg` 并确保它在 `PATH` 中，或设置环境变量 `DSH_FFMPEG_PATH=/path/to/ffmpeg`（绝对路径，文件名需为 `ffmpeg` 或 `ffmpeg.exe`），然后重启 DSH。
- 转换结果缓存在 `~/.dsh/music-plus/cache/`（可用 `dataDir` 配置覆盖），同一文件只转码一次。
- 没有 ffmpeg 时，WMA 曲目会显示明确的错误提示；**通过「曲库」加入的宿主曲库 WMA** 在没有 ffmpeg 前无法播放。浏览器本地导入的 WMA 也无法直接播放（浏览器拿不到宿主转码），请把 WMA 放入宿主曲库目录。

## 均衡器预设

10 段均衡器固定为 `31 / 62 / 125 / 250 / 500 / 1K / 2K / 4K / 8K / 16K`（Hz），切换预设会自动启用均衡器并同时设置「增益」滑块与 10 个频段（单位 dB；手动拖动任一滑块后预设回到未选择状态）：

| 预设 | 增益 | 31 | 62 | 125 | 250 | 500 | 1K | 2K | 4K | 8K | 16K |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 流行 | 0 | 0 | +2 | +3 | +2 | 0 | -1 | +1 | +2 | +3 | +2 |
| 摇滚 | -2 | +4 | +3 | +2 | 0 | -1 | -1 | +1 | +3 | +4 | +4 |
| 古典 | 0 | +2 | +2 | +1 | 0 | 0 | 0 | +1 | +2 | +3 | +3 |
| 舞曲 | -2 | +5 | +4 | +3 | +1 | 0 | 0 | +1 | +3 | +4 | +4 |
| 电子 | -3 | +6 | +5 | +3 | 0 | -1 | 0 | +2 | +4 | +5 | +4 |
| 人声 | -1 | -3 | -2 | -1 | +1 | +3 | +4 | +3 | +2 | 0 | -1 |
| 重低音 | -4 | +8 | +7 | +6 | +4 | +2 | 0 | 0 | 0 | 0 | 0 |
| 高音 | -2 | -3 | -2 | -1 | 0 | 0 | +1 | +3 | +5 | +6 | +7 |
| 现场 | -1 | -1 | 0 | +1 | +2 | +2 | +2 | +2 | +3 | +3 | +2 |

## 配置

在 profile 的 `cordis.patch.yml` 中覆盖配置（注意 patch 对 config 是整体替换）：

```yaml
- id: dsh-music-plus
  name: dsh-music-plus
  config:
    directories:
      - ~/Music
      - D:/Audio/我的音乐
    dataDir: ~/.dsh/music-plus
```

| 配置项 | 说明 |
| --- | --- |
| `directories` | 宿主扫描的音乐目录列表（可写数组或单个字符串，支持 `~`）。通过界面「曲库」选择的目录会优先于此处配置；未选择过时使用此处配置，省略时自动使用存在的 `~/Music`、`~/音乐`；写成 `[]` 表示不扫描任何目录 |
| `musicDirs` | `directories` 的别名 |
| `dataDir` | 转码缓存目录，默认 `$DSH_HOME/music-plus`（未设置 `DSH_HOME` 时为 `~/.dsh/music-plus`） |

也可用环境变量：`DSH_MUSIC_PLUS_DIRS`（用系统路径分隔符 `:` / `;` 分隔）、`DSH_MUSIC_PLUS_DATA_DIR`、`DSH_FFMPEG_PATH`（ffmpeg 可执行文件绝对路径）。

## 已知行为

- 宿主曲库在首次打开播放器时自动 seed 进播放列表；清空后不会在刷新时自动加回，点 **曲库** 选择/切换音乐文件夹后可重新拉取。
- 界面选择的音乐文件夹会保存到 `$DSH_HOME/music-plus/directories.json`，重启 DSH 后继续生效，无需编辑配置。
- 浏览器本地导入的文件保存在 IndexedDB，不占用宿主目录；**清空播放列表**或移除本地曲目会同时删除缓存。
- 浏览器导入的本地 WMA 无法播放（宿主无法转码浏览器里的 Blob）；宿主曲库里的 WMA 在安装 ffmpeg 后可转码播放。
- 当前版本在 DSH `0.3.0-rc.4`（Web profile，Linux）上实测通过：左侧栏渲染、曲目扫描/流式播放、Range 拖动、本地文件导入与刷新持久化、均衡器与折叠栏按钮。

## 接口与安全

所有接口在 `/api/dsh-music-plus` 下，由 DSH `webServer` 以默认 `required` 认证策略挂载，沿用 profile 的登录与同源检查：

| 方法与路径 | 作用 |
| --- | --- |
| `GET /health` | 健康检查与 `{ features: { transcode } }` |
| `GET /tracks?refresh=1` | 扫描并返回曲库（曲目 id 为不透明编码，不暴露宿主路径） |
| `GET\|HEAD /stream?id=...&transcode=1` | 流式音频，支持 `Range`；`transcode=1` 时按需 ffmpeg 转码为缓存 MP3 |
| `POST /library-directory` | 添加用户通过目录选择器选中的音乐文件夹（校验为可读目录）并持久化到 `directories.json` |

曲目 id 内嵌 `rootIndex + 相对路径`；服务端解析时重新做 `realpath` 与根目录包含校验，拒绝 `..`、绝对路径与符号链接逃逸，只允许白名单音频扩展名。除添加曲库目录外，接口不写音乐目录，扫描结果只读。

## 本地文件存储

浏览器导入的文件存在 IndexedDB（数据库 `dsh-music-plus`，store `localTracks`）。播放列表引用、音量、EQ 等偏好存在 `localStorage`（`dsh-music-plus:state:v1` / `dsh-music-plus:position:v1`）；用户授权状态按级别分别存在 `dsh-music-plus:authorized:files:v1`（读取本地文件）和 `dsh-music-plus:authorized:library:v1`（读取音乐目录）（在会话审批卡片或播放器内确认提示里允许一次后各自记住）。删除本地歌曲或清空播放列表时会同时清理 IndexedDB。

## 目录结构

```text
DSH-music-plus/
  index.js              Host 插件入口（注册 /api/dsh-music-plus 路由）
  client.js             Client 插件入口（sidebar.footer.action + 复古播放器 UI）
  lib/
    library.js          目录扫描、曲目 id、路径安全解析、转码调度
    metadata.js         ID3v2 / Vorbis / MP4 / RIFF INFO / ASF 标签读取
    transcode.js        可选 ffmpeg 探测与 MP3 缓存转码
    http.js             /api/dsh-music-plus 路由与 Range 流
  locale/               插件管理器显示元数据（zh / en）
  cordis.patch.yml      bundle 配置层
  icon.svg              插件图标
```

## 开发

无第三方运行时依赖，无需构建步骤：

```bash
npm run check   # node --check 检查所有 JS
npm run quality # 检查入口
```
