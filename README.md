# sharoDevTools

Windows 桌面开发工具箱（**Tauri v2 + Rust 后端 + React**）。功能对标 `D:\Projects\Test\src\devtools`（Streamlit 版），技术栈与界面风格参照 `D:\Projects\playground\sharoSessionManager`（同为 Electron→Rust+Tauri 同仓渐变成功案例）。2026-12-08 起 Electron 存量已完全移除，本仓库为纯 Tauri 工程。

## 功能

### 🔍 端口 / HTTP 服务扫描
- `netstat -ano` + `tasklist` 采集 Windows 宿主全部监听端口（TCP/UDP），按 PID 关联进程名。
- 并发 HTTP 探测（16 路，1.6s 超时），提取状态码、Server、Content-Type、页面标题。
- 按进程名/命令行自动归类：Python / Node.js / Docker / Cloudflare / Nginx / Java / Go / 数据库等。
- 按端口 / IP / 进程 / 类型 / 标题快速查找，类型、协议、仅 HTTP 筛选，15 秒自动刷新可选。
- 点击行打开详情对话框：按需采集完整命令行（PowerShell CIM，按 PID 缓存）、HTTP 元信息、复制命令行。
- 安全终止进程：仅 Python / Node.js / Cloudflare 类型可终止，系统关键进程拦截，终止前二次确认。
- 「保存启动命令」：从进程详情提取命令行 + 工作目录（可修改），指纹去重，落数据目录 `launchers.json`。
- 启动管理：一键后台运行已保存命令（真实 PID 追踪 + 日志），支持删除；菜单「文件 → 启动管理」可随时打开。

### 🌐 Cloudflare 快速通道
- 定位 cloudflared.exe（`CLOUDFLARED` 环境变量 → 常见安装路径 → PATH）并显示版本。
- 从扫描到的 HTTP 服务选择目标，或手动输入 URL（需含端口），一键创建 `*.trycloudflare.com` 临时通道。
- 自动从日志捕获公网 URL，登记表持久化；发现、停止指定/全部通道，12 秒自动刷新可选。

### 🧩 可扩展
- 渲染进程有工具注册表（对标 devtools 的 `@register`）：顶部「工具」菜单由注册表生成。
- 新增工具三步见应用内「关于 / 扩展指南」页。

## 开发

需要 Node.js 20+（本机实测 v24.10.0）+ Rust stable（本机 cargo 1.97.1）。

```bash
npm install
npm run dev        # tauri dev：vite(端口 5184, strictPort) + Rust 后端热重载，开窗
npm run build      # vite 构建 → out/renderer（tauri.conf 的 frontendDist）
npm run bundle     # tauri build → NSIS 安装包（src-tauri/target/release/bundle/nsis/）
npm run portable   # 一键便携版：tauri build --no-bundle → 复签主 exe → verify /pa → 便携 zip
npm run typecheck  # web（renderer/shared/lib/api）+ node（vite.config/shared）两侧 TS 检查
npm run test:rust  # Rust 单测（parse/领域映射/data_dir，cargo test）
```

打包产物：
- **NSIS 安装包**：`src-tauri/target/release/bundle/nsis/sharoDevTools_<version>_x64-setup.exe`
- **便携 zip**：`src-tauri/target/release/bundle/portable/sharoDevTools-portable-<version>.zip`
  （未签名主 exe 会被拒绝出包；`portable-wrapper.cmd` 自动复签并 verify /pa）

> 打包目标说明：Tauri bundler 原生目标为 nsis/msi；便携 zip 由 `tools/release-portable.ps1` 自行打包（带 README-portable.md）。
> 数据目录：运行期状态落 `~/.config/sharo-dev-tools/`（SSM 同构的 `~/.config/<name>` 惯例；首启自动从旧位置 %APPDATA%/sharo-dev-tools/devtools 复制历史状态，不覆盖新数据）；WebView 数据目录经 `appDirectoriesOverride: ./app-data` 固化到 exe 同目录（规避本机安全软件对未签名 exe 子树写 %LOCALAPPDATA% 的拦截）。
> 无头自检（不依赖 GUI）：`src-tauri\target\release\sharoDevTools.exe --devtools-scan-once` 执行一次端口扫描并打印 JSON 后退出。

## Windows 标准界面约定

- 常驻原生菜单栏：文件（重新扫描 / 启动管理 / 退出）、工具（各工具切换）、帮助（使用说明 / 关于）。
- 原生菜单栏承担全部工具导航（文件/工具/帮助）；窗口主体 = 内容区 + 底部状态栏；模态对话框带标题栏与右上关闭钮，按钮右对齐。
- 深色主题 token 与 sharoSessionManager 一致（`src/renderer/src/styles/tokens.css`）。

## 目录结构

```
src-tauri/        Tauri Rust 后端：commands（IPC+原生菜单）、services（端口扫描/cloudflared/启动器/技能控制台）、
                  config/data_dir/log/parse/cmd、capabilities、tauri.conf.json、Cargo.toml
src/lib/api.ts    Tauri IPC 适配器（invoke + 菜单事件 listen，安装 window.api）
src/preload/index.d.ts  window.api 全局类型声明（无运行时代码）
src/shared/       共享类型与 IPC 通道契约（主/渲染唯一事实源）
src/renderer/src/ UI：styles/tokens、components/通用弹窗、pages/工具页、lib/tools.ts 注册表
scripts/          dev / bundle / portable / test:rust 包装脚本（CRLF + ASCII 注释）
tools/            release-portable.ps1（便携 zip）、portable/README-portable.md
tests → 已移除    Electron 时代 TS 单测随存量移除；同等口径由 Rust 单测覆盖（cargo test 27 例）
```

四阶段移植对照（Electron v0.1.0 → Tauri v0.2.0，已全部落地）：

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

- 仅扫描 Windows 宿主端口；WSL 侧服务不在范围内。
- Windows 进程无可靠工作目录来源，保存启动命令时默认用 exe 所在目录近似；脚本用相对路径时请手动修正。
- cloudflared 未安装时无法创建通道；应用内会给出安装指引，不自动下载第三方二进制。
- Serde JSON 对象键序为字典序（BTreeMap），与 TS `JSON.stringify` 的源码键序不同：技能控制台 `frontmatter` 等对象回显键序会有差异，值不变。
- 主 exe 已用本机自签证书签名（`portable-wrapper.cmd` 自动复签）；如需正式受信签名，替换 `certificateThumbprint` 为正式证书。
- 未签名/不受信路径下，本机安全软件可能限制 tasklist/CIM 跨会话进程枚举（进程名显示为空）；签名后安装运行不受影响。

## 回滚

`git revert` 对应提交；运行期状态（tunnels.json / launchers.json / 日志）位于 `~/.config/sharo-dev-tools/`，整目录删除即可重置；便携版 WebView 状态在 exe 同目录 `app-data/`，同删。
