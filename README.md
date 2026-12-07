# sharoDevTools

Windows 桌面开发工具箱（**Tauri v2 + Rust 后端 + React**；v0.2.0 起从 Electron 移植，移植期 Electron 存量版保持可用，见「双栈并存」）。功能对标 `D:\Projects\Test\src\devtools`（Streamlit 版），技术栈与界面风格参照 `D:\Projects\playground\sharoSessionManager`（同为 Electron→Rust+Tauri 同仓渐变成功案例）。

## 功能

### 🔍 端口 / HTTP 服务扫描
- `netstat -ano` + `tasklist` 采集 Windows 宿主全部监听端口（TCP/UDP），按 PID 关联进程名。
- 并发 HTTP 探测（16 路，1.6s 超时），提取状态码、Server、Content-Type、页面标题。
- 按进程名/命令行自动归类：Python / Node.js / Docker / Cloudflare / Nginx / Java / Go / 数据库等。
- 按端口 / IP / 进程 / 类型 / 标题快速查找，类型、协议、仅 HTTP 筛选，15 秒自动刷新可选。
- 点击行打开详情对话框：按需采集完整命令行（PowerShell CIM，按 PID 缓存）、HTTP 元信息、复制命令行。
- 安全终止进程：仅 Python / Node.js / Cloudflare 类型可终止，系统关键进程拦截，终止前二次确认。
- 「保存启动命令」：从进程详情提取命令行 + 工作目录（可修改），指纹去重，落 `userData/devtools/launchers.json`。
- 启动管理：一键后台运行已保存命令（真实 PID 追踪 + 日志），支持删除；菜单「文件 → 启动管理」可随时打开。

### 🌐 Cloudflare 快速通道
- 定位 cloudflared.exe（`CLOUDFLARED` 环境变量 → 常见安装路径 → PATH）并显示版本。
- 从扫描到的 HTTP 服务选择目标，或手动输入 URL（需含端口），一键创建 `*.trycloudflare.com` 临时通道。
- 自动从日志捕获公网 URL，登记表持久化；发现、停止指定/全部通道，12 秒自动刷新可选。

### 🧩 可扩展
- 渲染进程有工具注册表（对标 devtools 的 `@register`）：顶部「工具」菜单由注册表生成。
- 新增工具三步见应用内「关于 / 扩展指南」页。

## 双栈并存（移植期）

- **主栈（v0.2.0）**：Tauri v2。Rust 后端 `src-tauri/`（commands + services），React 前端 `src/renderer/`，IPC 走 `@tauri-apps/api`（适配器 `src/lib/api.ts`，安装 window.api，组件零改动）。
- **存量 Electron（保留可用，不再作为主构建）**：`src/main/`、`src/preload/index.ts`、`electron.vite.config.ts`、electron-builder 配置全部原样保留；用 `npm run dev:electron` / `build:electron` / `dist` 启动与打包。

## 开发（Tauri 主栈）

需要 Node.js 20+（本机实测 v24.10.0）+ Rust stable（本机 cargo 1.97.1）。

```bash
npm install
npm run dev        # tauri dev：vite(端口 5184, strictPort) + Rust 后端热重载，开窗
npm run build      # vite 构建 → out/renderer（tauri.conf 的 frontendDist）
npm run bundle     # tauri build → src-tauri/target/release/bundle/nsis/（NSIS 安装包）
npm run typecheck  # web（renderer/shared/lib/api）+ node（Electron 存量 + shared）两侧 TS 检查
npm test           # Electron 存量纯函数单测（node:test，tests/*.mjs）
npm run test:rust  # Rust 单测（parse/领域映射/data_dir，cargo test）
```

> 打包目标说明：Tauri bundler 仅支持 nsis/msi，**无 Electron 的 portable 目标**（v0.1.0 的 portable 形态在 Tauri 侧以 NSIS currentUser 安装等价替代；需便携版可后续用 NSIS portable 模式或 zip 脚本）。
> 数据目录：运行期状态仍落 `%APPDATA%/sharo-dev-tools/devtools/`（与 Electron 版同位，数据延续）；WebView 数据目录经 `appDirectoriesOverride: ./app-data` 固化到 exe 同目录（规避本机安全软件对未签名 exe 子树写 %LOCALAPPDATA% 的拦截，与 Electron 版 appdata 回退同思路）。
> 本机若安全软件拦截 npm 默认缓存，可用工作区内缓存：
> `$env:npm_config_cache = '<项目>\.npm-cache'; npm install --registry=https://registry.npmmirror.com`
> 无头自检（不依赖 GUI）：`src-tauri\target\debug\devtools-tauri.exe --devtools-scan-once` 执行一次端口扫描并打印 JSON 后退出（debug 构建才有控制台输出；移植期功能留证用）。

## 启动方式

- 开发模式：`npm run dev`（无需 NO_SANDBOX；本机 Chromium 沙箱无法初始化，应用内 appendSwitch 仅作兜底）。
- 打包版：通过安装时创建的桌面/开始菜单快捷方式或 `scripts\launch.cmd` 启动——本机必须带每应用级 `--no-sandbox` 参数；直接双击裸 exe（无参数）会静默退出。
- 禁止写全局 `ELECTRON_DISABLE_SANDBOX` 环境变量（包括 HKCU\Environment）：它会被 VS Code 等其他 Electron 应用继承并导致闪退，VS Code 优先。若必须关闭沙箱，只用每应用命令行参数或进程级环境变量。

## Windows 标准界面约定

- 常驻原生菜单栏：文件（重新扫描 / 启动管理 / 退出）、工具（各工具切换）、帮助（使用说明 / 关于）。
- 原生菜单栏承担全部工具导航（文件/工具/帮助）；窗口主体 = 内容区 + 底部状态栏；模态对话框带标题栏与右上关闭钮，按钮右对齐。
- 深色主题 token 与 sharoSessionManager 一致（`src/renderer/src/styles/tokens.css`）。

## 目录结构

```
src-tauri/        Tauri Rust 后端：commands（IPC+原生菜单）、services（端口扫描/cloudflared/启动器/技能控制台）、
                  config/data_dir/log/parse/cmd、capabilities、tauri.conf.json、Cargo.toml
src/lib/api.ts    Tauri IPC 适配器（invoke + 菜单事件 listen，安装 window.api，替代 Electron preload）
src/main/         Electron 存量主进程（移植期保留可用，dev:electron 走这里）
src/preload/      Electron 存量 contextBridge API（index.d.ts 仍为 window.api 类型声明）
src/shared/       共享类型与 IPC 通道契约（主/渲染唯一事实源）
src/renderer/src/ UI：styles/tokens、components/通用弹窗、pages/工具页、lib/tools.ts 注册表
```

四阶段移植对照（Electron → Tauri，T-04-001）：

| Electron | Tauri |
| --- | --- |
| `src/main/index.ts`（窗口/菜单/装配） | `src-tauri/src/main.rs`（builder/menu/data_dir 固化/无头自检入口） |
| `src/main/ipc/index.ts`（17 个 handler） | `src-tauri/src/commands.rs`（snake_case 命令 + 菜单事件 emit） |
| `src/main/menu.ts` | `commands::build_menu`（tauri::menu，事件名同 MENU_COMMANDS） |
| `src/main/config.ts` + resolveUserData | `src-tauri/src/config.rs` + `data_dir.rs`（候选链探测可写） |
| `services/cmd.ts`（gbk 自适应） | `src-tauri/src/cmd.rs`（encoding_rs GBK 兜底 + CREATE_NO_WINDOW） |
| `services/parse.ts` | `src-tauri/src/parse.rs`（含 cargo 单测） |
| `services/process-scan.ts` | `src-tauri/src/process_scan.rs`（裸 TCP 手写 GET 探测，免 HTTP 依赖树） |
| `services/cloudflared.ts` / `launcher-store.ts` / `json-store.ts` | `src-tauri/src/services/{cloudflared,launcher_store,json_store}.rs` |
| `services/skill-console.ts`（770 行） | `src-tauri/src/services/skill_console.rs`（1545 行，含 14 单测） |
| `src/preload/index.ts`（contextBridge） | `src/lib/api.ts`（@tauri-apps/api invoke/listen） |

## 已知限制

- 本机实测：electron 45 在既不传 `--no-sandbox`、也不设 `ELECTRON_DISABLE_SANDBOX` 时，主进程启动即退出（退出码 3，无窗口、无 app ready 日志）；带每应用级 `--no-sandbox` 参数可正常开窗。应用内 appendSwitch 实测不足以替代启动参数，因此快捷方式与 launch.cmd 必须带该参数；全局环境变量仍禁止设置。
- 仅扫描 Windows 宿主端口；WSL 侧服务不在范围内（原 Streamlit 版在 WSL 内运行时才扫描 WSL）。
- Windows 进程无可靠工作目录来源，保存启动命令时默认用 exe 所在目录近似；脚本用相对路径时请手动修正。
- cloudflared 未安装时无法创建通道；应用内会给出安装指引，不自动下载第三方二进制。

## 回滚

`git revert` 对应提交；运行期状态（tunnels.json / launchers.json / 日志）位于 `userData/devtools/`，整目录删除即可重置。Tauri 侧 WebView 数据在 exe 同目录 `app-data/`，同删。

## 已知限制（移植期新增项）

- Serde JSON 对象键序为字典序（BTreeMap），与 TS `JSON.stringify` 的源码键序不同：技能控制台 `frontmatter` 等对象回显键序会有差异，值不变。
- Tauri 打包仅 nsis（本机已验证）；portable 形态需后续脚本化。
- 主 exe 未签名（Electron 版的 signtool 证书配置未纳入 Tauri 侧）；release 流水线如需签名在 `tauri.conf.json` 配 `bundle.windows.certificateThumbprint`。
- 未签名 exe 子树在本机安全软件下 tasklist/CIM 枚举仅见同会话进程（实测：同会话外进程名解析为 null）；正式安装版（已签名/受信路径）不受影响——移植期留证详见 tmp/build-logs。
- 本机沙箱内 `npm run bundle` 需临时把 `release-assets.githubusercontent.com` 固定到可达 IP（hosts，用完即还原）；NSIS 本体与插件均有本地缓存。
