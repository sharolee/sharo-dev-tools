# 项目规范：sharoDevTools

> 依据全局技能 `project-git-standards` 骨架填写。分支/合并/release 细则以该技能附件 `git-collab.md` 为准。

## 1. 项目性质与目标
- Windows 桌面开发工具箱（**Tauri v2 + Rust + React**，v0.2.0；2026-12-08 起 Electron 存量已完全移除）：端口扫描 + Cloudflare 快速通道起步，按注册表扩展更多工具。
- 技术栈：**tauri 2 + Rust + vite + React 18 + TypeScript + 原生 CSS（token 变量）**；打包：NSIS 安装包（`npm run bundle`）+ 便携 zip（`npm run portable`，签名校验强制）。
- 运行时约束：仅 Windows 宿主；Rust 主进程负责所有系统交互（netstat/tasklist/PowerShell CIM/cloudflared），渲染进程零 Node 原语；主/渲染 IPC 走 `@tauri-apps/api`（适配器 `src/lib/api.ts`），WebView2 数据目录经 `appDirectoriesOverride` 固化到 exe 同目录。

## 2. 目录结构
- `src-tauri/`：Tauri Rust 后端（src/：commands IPC+原生菜单、services/ 系统采集与操作、config/data_dir/log/parse/cmd；capabilities/；tauri.conf.json）。
- `src/lib/api.ts`：Tauri IPC 适配器（invoke + 菜单事件 listen，安装 window.api）。
- `src/preload/index.d.ts`：window.api 全局类型声明（纯类型，无运行时代码）。
- `src/shared/`：主/渲染共享类型与 IPC 通道契约，两端唯一事实源；Rust 侧镜像在 `src-tauri/src/shared.rs`（camelCase serde 对齐，禁止另造字段）。
- `src/renderer/src/`：UI（styles/ token、components/ 通用组件、pages/ 工具页、lib/tools.ts 工具注册表）。
- `scripts/`：dev / bundle / portable / test:rust 包装脚本（**必须 CRLF + ASCII 注释**：cmd.exe 按 ANSI codepage 解析，LF 或 UTF-8 中文注释会碎裂 rem 行；TMP/TEMP 内联重定向到 tmp/cargo 防 MSVC 临时文件被杀软拦）。
- `tools/`：release-portable.ps1（便携 zip 打包，签名校验强制）、portable/README-portable.md。
- 运行期状态（tunnels.json / launchers.json / 日志）全部落数据目录 `~/.config/sharo-dev-tools/`（`~/.config/<name>` 惯例，SSM 同构；首启自动从旧位置复制不覆盖），不入仓库；临时产物只进 `tmp/`（构建日志 tmp/build-logs、历史归档 tmp/build-logs-legacy、cargo 缓存 tmp/cargo）。

## 3. 代码规范
- 分层与依赖方向：renderer → src/lib/api.ts(@tauri-apps/api) → commands.rs → services → 系统；shared 可被任意端引用，反向禁止。
- IPC 通道名一律取自 `src/shared/ipc.ts` 常量；Tauri 命令名与之一一对应（`devtools:scan-ports` → `scan_ports`，snake_case），菜单事件名 = MENU_COMMANDS 原值。新增命令先补 shared 契约（types）+ shared.rs 镜像，再写 commands.rs 与 api.ts（命令注册进 main.rs 的 generate_handler）。
- Tauri v2 命令宏默认按 camelCase 取参：多参命令的结构体参数在 JS 侧以 `{ payload: … }` 传；State 参数不占载荷键。
- 子进程输出解码：Windows 命令行工具用 gbk 兜底（encoding_rs），PowerShell JSON 用 utf-8。
- 注释写「为什么」，不写「是什么」。

## 4. 测试要求
- services 层纯函数改动必须带 Rust 单测（cargo test；parse/skill_console/data_dir 已有 27 例）。跑法：`npm run test:rust`（内部经 cmd.exe + Windows 路径 TMP，否则 tempfile 触发 PermissionDenied）。
- 红线：禁止靠删测试让流程变绿。

## 5. 版本与分支（遵循 git-collab.md）
- 默认分支名：main。
- 本仓库特殊项：无保护分支；release 前必须 `npm run typecheck && npm run build`（+ `npm run test:rust`）通过。
- 版本号三处一致：package.json / src-tauri/Cargo.toml / src-tauri/tauri.conf.json（当前 0.2.0）。

## 6. 设计约定
- UI 基线：界面风格参照 sharoSessionManager——深色主题，色值/字号/间距只引用 `src/renderer/src/styles/tokens.css` 变量，禁止散落硬编码色值。
- 布局采用 Windows 应用标准做法：常驻菜单栏承担全部工具导航（无左侧栏）+ 内容区 + 底部状态栏；弹窗带标题栏与右上关闭钮，操作按钮右对齐（主操作右侧）。
- 交互态（hover/active/disabled）与异常态（扫描失败、进程已退出、cloudflared 未安装）必须覆盖。

## 7. DDL 与数据变更
- 无数据库。JSON 状态文件（tunnels.json / launchers.json）写入走原子写（tmp + rename），损坏时降级为空并继续。

## 8. 文档要求
- README：如何 dev / build / bundle / portable、工具扩展三步指南、移植对照表、已知限制。
- 新增工具：写页面 → `registerTool` → `src/renderer/src/tools/index.ts` import；需要系统操作时先补 `src/shared/types.ts` + `src-tauri/src/shared.rs` 镜像，再写 `commands.rs` 命令与 `src/lib/api.ts` 封装。
- About 页「扩展指南」文案须与本节口径同步。
- 新增工具须同步更新 About 页扩展说明。

## 9. 红线行为（违反即打回）
- 删/跳过/注释测试绕过失败；伪造测试或覆盖率。
- 无真实执行证据声明完成（typecheck/build 输出必须真实留存）。
- 渲染进程暴露 Node 原语。
- 密钥/令牌/个人信息入代码或文档。
- 擅自改 IPC 契约不确认。
- 一次交付夹带无关改动。

## 10. 验收清单
- [ ] 目录与命名符合规范，无越界文件
- [ ] 分层与依赖方向未被破坏，无硬编码色值与明文密钥
- [ ] `npm run typecheck` 与 `npm run build` 真实执行且通过（附输出）
- [ ] 分支与合并符合 `git-collab.md`，提交粒度与说明一致、无夹带
- [ ] 文档已更新（README / About 扩展指南）
- [ ] UI 改动仅引用 tokens 变量
- [ ] 回滚方式已写明（git revert；状态文件可整目录删除重建）
- [ ] 已知问题与遗留项已列出
- [ ] 红线行为零命中
