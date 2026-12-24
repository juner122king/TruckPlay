# 运行资源回收与全链路优化验收记录

基线日期：2026-11-11；深度整体优化验收更新：2026-12-24。

## 默认行为与分级保真策略

- 车机页面采用**渐进式休眠（Progressive Cab Suspend）**：游戏断开且无局域网观看端持续 60 秒后，暂停 D3D11 捕获管线并冻结空闲动画；重新连接游戏或打开预览立即恢复，不破坏用户状态。
- YouTube、Apple Music、Bilibili、喜马拉雅、抖音、红果、网易云、QQ 音乐和本地播放器，连续闲置 30 秒后关闭页面与控制器；Safari 标签页超过 3 分钟不活动按需回收；宿主每秒检查一次。
- 前台应用、实际播放、游戏暂停后的待恢复播放、登录窗口和未完成请求保护页面。首次加载、请求和播放启动保护有 20 秒上限，防止失败请求永久占住页面；收到实际播放报告后转为播放保护。
- 用户主动暂停/停止或选择其他播放器时取消待恢复保护；游戏暂停/最小化触发的自动暂停保留保护。
- 重新进入按需创建，保留原有 Cookie、用户数据目录、登录信息与持久化偏好/历史；清除当前媒体、队列、临时页面与请求缓存，不新增现场恢复。
- `Hide`、`Pause`、`Stop` 等被动操作不创建不存在的页面。YouTube 的前台进入沿用现有语言命令初始化；后台语言更新不拉起页面。
- 页面实例编号随重建递增；过期命令及回收后、旧实例的报告被忽略。共享浏览器进程不强制结束。
- 地图没有任何显示使用者后保温 30 秒，再停止订阅/动画，终止自定义图层请求，释放 GPU 缓冲和地图实例；返回时重建。导航业务状态不随渲染资源销毁。
- 地图清单与地点缓存各保留最近两个版本；失败加载移除，允许重试。
- **分级保真（Standard vs Lite）**：
  - Standard 模式完整保留 Liquid Glass `backdrop-filter` 与 Web Audio `HRTF` 空间音频，同时消除不可见后台渲染、过度帧率捕获与冗余重绘开销。
  - Lite 模式（手动或 Auto 低端/高负载滞回触发）关闭高成本模糊/滤镜、将 `cab_sound.js` 声场 `PannerNode` 降级为 `equalpower`，并暂停纯装饰性无限循环 CSS 动画。

## 可观测性

`performance` 后台线程采用 **10 秒子窗口 GPU 采样 + 每 3 个窗口（30 秒）输出一次完整日志** 的节奏（所有 PDH / ToolHelp / 内存查询均在独立工作线程执行，不阻塞 WebView2 STA）：

- 10 秒子窗口供 Auto Lite 模式滞回判断（20 秒内响应负载变化）；每 30 秒聚合完整窗口的帧率、`westplayReport()` 页面绘制帧率、进程数与内存/CPU，避免 30 s 累计帧数被 10 s 分母误算。
- 游戏未连接时跳过 PDH GPU 3D 计数器与 `westplayReport` 脚本求值，降低桌面待机开销。
- WestPlay 及后代进程总数、Private Bytes、私有工作集、CPU 时间增量；进程按 PID 去重，共享相同 `ICoreWebView2Environment` 的配置去重查询。
- 内存 API 无法查询的进程不伪装成已测量，日志附测量覆盖数量；旧系统不支持私有工作集时仍报告可获取的 Private Bytes。
- 过滤创建时间晚于子进程的错误父子关系，避免 Windows 复用已退出父进程的 PID 后将无关进程算入统计。
- 每个平台的存在状态、保护原因、闲置秒数、待处理请求数，以及地图存在状态。
- `[resources]` 记录页面创建、首次就绪耗时、实例编号与闲置回收；地图创建/释放也记录事件。

## 全链路深度优化摘要（Phase 1–6）

- **底层安全与 ABI（Phase 1）**：`westplay-shared` 升级 `BRIDGE_VERSION`、缓存行隔离热区、`PlainBool` 消除跨进程 `bool` UB、变长 `SeqLock` 仅同步活跃条目；修复 `d3d.rs`/`screens.rs`/`semaphores.rs`/`game_action.rs`/`lan.rs`/`settings.rs` 竞态与资源泄漏，全部 `unsafe` 补齐 `# Safety` 与 `// SAFETY:` 文档。
- **运行时渲染与音频（Phase 2）**：D3D11/WGC 捕获去冗余拷贝、渐进休眠与空闲降频、LAN `WicJpegEncoder` 复用与 `Shared` 断连释放、后端/前端分级保真（`cab_sound.js` `HRTF`/`equalpower` 切换、Lite 样式收敛）、`useLook`/`stringsFor`/`useUpcomingSpeedLimit` 热点订阅消除。
- **启动、产物体积与安全（Phase 3）**：车机首屏与仪表盘按需懒加载（`cabin-*.js` 388.13 → 116.23 kB `-70.1%`，`cabin-*.css` 212.61 → 39.32 kB `-81.5%`，`maplibre-gl` 移出首屏预加载），40 个内建 SVG 图标压缩 1,402.6 → 231.2 KB（`-83.5%`），伴侣端收紧 Tauri CSP。
- **离线地图与安装链路（Phase 4）**：`mapdata` 流式去重与内存/I/O 降噪（`PendingRaised` 消除磁盘重复解压压缩、`verify_dependencies_cached` 早停）、`setup` 64 KB 零块流式压缩透明 DDS 与进程存活校验。
- **核心架构去重（Phase 5）**：抽取 `capture` 共享 WGC 管线、`signin::forward_mouse_input`、`media_common` + `media_hub`（`crates/host/src/lib.rs` 净减 1,393 行）、`app/src/main.rs` 账户命令宏，前端合并 `players.ts`、`VideoWidgetFrame.tsx` 与 `cnMusic` 统一音乐核心（删除 20 个冗余文件，CSS 合并净减 ~2,444 行）。
- **零警告质量门禁（Phase 6）**：修复全部 Rust Clippy 与前端 Oxlint 警告，新增 `ui` `typecheck` 脚本并扩展 Vitest 至 `src/**/*.test.{ts,tsx}`，补齐跨进程 `SeqLock`、插件 `sdk reload`/地址复用、`media_common`/`performance`/`lan` 与前端核心测试。

## 自动与隔离验收

覆盖 29/30 秒边界、重入取消、播放/登录/待恢复保护、加载/请求超时、播放启动期间旧暂停报告、被动指令不复活、实例编号和旧响应过滤，以及 ABI/SeqLock、插件重载与地址复用、分级保真、30 秒多窗口采样、共享音乐/视频壳层回归。

验证命令（PowerShell，仓库根目录）：

```powershell
$llvm = (Resolve-Path target/toolchains/llvm-mingw-* | Select-Object -First 1).Path
$env:CC = Join-Path $llvm bin/clang.exe
$env:AR = Join-Path $llvm bin/llvm-ar.exe
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace --locked
npm --prefix ui run typecheck
npm --prefix ui run lint -- --deny-warnings
npm --prefix ui test
npm --prefix ui run build

# 独立临时浏览器配置，不使用真实账号或游戏桥接。
cargo test -p westplay-host closing_a_page_keeps_login_and_its_sibling --lib -- --ignored --nocapture
cargo test -p westplay-host deleting_one_origins_cookies_keeps_a_sibling_origins_in_the_same_profile --lib -- --ignored --nocapture
$env:WESTPLAY_UI = (Resolve-Path ui/dist).Path
cargo test -p westplay-host a_built_cab_page_runs --lib -- --ignored --nocapture
```

结果（2026-12-24 终验）：

- **Rust Clippy 零警告门禁**：`cargo clippy --workspace --all-targets -- -D warnings` 全部 7 个 crate **0 警告、0 错误** 通过。
- **Rust 工作区测试**：**901 项通过、0 失败**，63 项环境/网络依赖测试默认跳过。
- **前端质量门禁**：`npm --prefix ui run typecheck` **0 错误**；`npm --prefix ui run lint -- --deny-warnings` 扫描 508 个文件（116 条规则）**0 警告、0 错误**；`npm --prefix ui test` **130 个测试文件、973 项测试全部通过**（含 `WarningStrip.test.tsx`、`VideoWidgetFrame.test.tsx` 等 `.test.tsx`）；生产构建 `vite build` 939 ms 通过（`cabin-*.js` 116.23 kB / `cabin-*.css` 39.32 kB）。
- **真实 WebView2 隔离验收（3 项全过）**：
  - `closing_a_page_keeps_login_and_its_sibling`：通过，关闭页面后保留 Cookie 且共享配置兄弟页保持可执行。
  - `deleting_one_origins_cookies_keeps_a_sibling_origins_in_the_same_profile`：通过，单站点登出仅清目标域名 Cookie，不误伤同 Profile 兄弟站点。
  - `a_built_cab_page_runs`：构建后的 `ui/dist/cabin.html` 在独立 WebView2 加载成功（`errors: []`、`shell: true`）。

## Release 受控内存测量

**这不是旧版/新版完整应用或真实平台的 A/B 测试。** 使用同一 Release 测试进程、临时用户目录、一个保留的车机页面和四个合成页面；每个合成页面创建并写入 32 MiB 数组。比较“页面继续保留”和“宿主 30 秒逻辑到期后关闭页面”两种状态，重复三轮。宿主截止时间使用可控时间推进，回收后泵消息等待 5 秒再采样。

初始只有保留页面：7 个进程，Private Bytes 146.4 MiB，私有工作集 90.7 MiB。

| 轮次 | 保留页面 Private Bytes | 回收后 Private Bytes | 本轮减少 | 私有工作集（前 → 后） | 进程数（前 → 后） |
| --- | ---: | ---: | ---: | ---: | ---: |
| 1 | 380.6 MiB | 168.2 MiB | 212.4 MiB | 284.9 → 109.1 MiB | 11 → 7 |
| 2 | 380.6 MiB | 172.0 MiB | 208.6 MiB | 284.3 → 111.5 MiB | 11 → 7 |
| 3 | 379.5 MiB | 172.1 MiB | 207.4 MiB | 283.7 → 111.6 MiB | 11 → 7 |

全部进程的内存查询成功。回收后没有回到初始基线，说明公共浏览器缓存/运行资源仍有保留；不将页面关闭等同于所有浏览器内存归零。三轮回收后的 Private Bytes 为 168.2、172.0、172.1 MiB，但三轮短测试不足以证明长期完全无泄漏。

本地原始日志在 `target/idle-resource-memory-probe-release.log`，按构建产物忽略，不入库。测试可重复运行，实测数值随硬件、浏览器版本及系统状态变化。

## 尚需真实场景验收

- 在同机同 Release 配置下，先记录旧版本，再记录新版本：逐个打开全部媒体平台，返回首页闲置 90 秒，重复三轮；比较稳定 Private Bytes、私有工作集、进程数及 CPU。
- 已登录真实平台重开，后台音频持续播放，游戏菜单/最小化超过 30 秒后恢复，主动停止不再续播。
- 隐藏地图超过 30 秒后返回，验证车辆、路线、建筑和多显示位置切换；确认导航业务继续工作。
- 本次没有操作真实账号、运行安装包、修改游戏安装目录或部署插件；合成测量不能替代以上验收，也不承诺实际平台减少固定内存。
