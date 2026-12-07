# T-04-001 任务书 · sharoDevTools 从 Electron 移植到 Rust+Tauri+React

> 用户指令：参考 SSM（P-03 sharoSessionManager）完成从 Electron 移植到 Rust+Tauri+React。存量 Electron 版在移植期保持可用。版本管理参考 SSM。

## 元信息
- 任务 ID：T-04-001
- 项目：P-04 sharoDevTools
- 派发给：A-03 worker
- 风险分级：high
- 会话：S-20261201-01
- 仓库：`D:/Projects/playground/sharoDevTools`（WSL `/mnt/d/Projects/playground/sharoDevTools`），分支 `feature/tauri-port`（已建基于 main 376210f squash）
- 模型：cheap-first（派工时 task.mjs new --model 指定）

## 1. 目标
把 sharoDevTools 从 **Electron** 栈移植到 **Rust + Tauri + React** 栈：
- 后端：Electron main（`src/main/*`：端口扫描、Cloudflare 快速通道、IPC、menu、config、services）→ **Rust**（`src-tauri/src/*`，Tauri commands）
- 前端：React renderer（`src/renderer/*`）**保持 React**，适配 Tauri IPC（`@tauri-apps/api` 替代 electron IPC）
- 构建：electron-vite + electron-builder → **vite + tauri build**（NSIS/portable）
- 功能保持：端口扫描、Cloudflare 快速通道、可扩展工具注册表、技能控制台等既有功能**等价移植**
- 版本：**0.2.0 起步**（参考 SSM 0.2.0；package.json + Cargo.toml + tauri.conf.json 版本一致）

参考 SSM（P-03）：`D:/Projects/playground/sharoSessionManager` 的 Tauri 结构（`src-tauri/`：Cargo.toml/src/capabilities/icons；`src/`：lib/main/preload/renderer/shared）+ `ssm-core/` Rust core crate——SSM 已是"Electron+React → Rust+Tauri+React"同仓渐变的**成功案例**（git log 显示移植收官：WP10/真机验收/版本 0.2.0/NSIS+便携 zip 齐备）。**`D:/Projects/playground/ssm-tauri` 目录为空残留，勿参考**。

**开工前必读 basic-memory 5 条相关经验**（`bm_read` main 项目，SSM 同仓渐变成功案例的浓缩经验）：
1. `gotcha/tauri-v2-windows-packaging-and-ipc-gotchas.md`（打包/IPC 坑、mainBinaryName 缺省、杀软误报、复签坑）
2. `gotcha/实时语料对照测试的漂移陷阱.md`（Rust vs TS 真实语料 by-kind 对照漂移定位法）
3. `gotcha/serde-json-key-order-vs-ts-stringify.md`（BTreeMap 键序 vs TS 键序移植隐形差异）
4. `projects/sharo-session-manager-sensitive-scan.md`（TS→Rust 12.6× 提速对照定论与可复用技法）
5. `projects/sharo-session-manager-scanner.md` + `gotcha/shar444-context-classification-optimization.md` 的 electron-builder 打包节（命令环境、Windows node 跑 vitest 环境坑）

**先读再动手**，可避免重踩 SSM 已踩过的坑。

## 3. 权威与改动边界
- 允许改动：新建 `src-tauri/`（Rust Tauri 后端）、改造 `src/`（React 前端适配 Tauri）、`package.json`（scripts/deps，去 Electron 加 Tauri）、新建/改 `vite.config.ts`/`tsconfig*`、`.gitignore`；`README.md`/`AGENTS.md` 更新栈说明。
- 禁止改动/删除：存量 Electron 主路径（`src/main/*` Electron 逻辑、`electron.vite.config.ts`、`electron-builder` 配置）**保留但不再作为主构建**——移植期保持可用；不删 `out/`、`release/` 既有产物；不碰 `registry/`（台账）、其他项目仓、`.pi/` 系统文件。
- 存量 Electron 版保持可用：移植期 `npm run dev:electron`（或等价）仍可启动存量版（如需保留 Electron dev script，重命名而非删除）。
- 不夹带他人未提交改动（git add 只 add 本任务文件）。

## 4. 成功标准
1. `src-tauri/` Tauri Rust 后端就位：`cargo build` exit 0（Rust 编译通过）。
2. `npm run dev`（tauri dev）真实启动：vite 前端 + Rust 后端都启动无报错（输出留证）。
3. `npm run build` + `tauri build`：React 前端构建 + Tauri 打包成功（NSIS/portable 产物生成，输出留证）。
4. 功能等价：端口扫描、Cloudflare 快速通道等核心功能在 Tauri 版可运行（至少端口扫描真实跑通，输出留证）。
5. 版本一致：package.json / Cargo.toml / tauri.conf.json 均 0.2.0。
6. 存量 Electron 版保持可用（`src/main/*` Electron 逻辑未删，`npm run dev:electron` 或等价可启动）。
7. commit 到 `feature/tauri-port`（只含移植相关文件，不夹带他人未提交改动）。

## 5. 验证方式
- Rust：`cargo build`（src-tauri）exit 0 输出留证。
- 前端：`npm run build`（vite）exit 0 输出留证。
- Tauri dev：`npm run dev`（tauri dev）启动成功输出留证（vite ready + cargo 编译）。
- 功能：端口扫描真实跑通（至少一次扫描命令执行+结果输出留证）。
- 版本：package.json / Cargo.toml / tauri.conf.json 版本号 grep 一致（0.2.0）。
- 每步 exit code / 输出留证，不靠"看着对"。

## 6. 交付物
- `src-tauri/` Tauri Rust 后端（端口扫描/Cloudflare/工具注册表的 Rust 实现）。
- `src/` React 前端适配 Tauri（IPC 改 @tauri-apps/api）。
- `package.json` / `vite.config.ts` / `Cargo.toml` / `tauri.conf.json` 配置（版本 0.2.0）。
- 门禁/构建命令真实输出（cargo build / npm run dev / npm run build / tauri build）。
- commit SHA 到 `feature/tauri-port`。
- 回报：结论 → 文件清单+SHA → 四阶段移植对照（Electron 各模块→Tauri 对应）→ 门禁/构建证据 → 存量 Electron 可用性 → 遗留。

## 7. 何时停下来问
- 核心功能（端口扫描/Cloudflare）在 Tauri 无法等价实现（如 Rust 生态缺库）→ 停下报告权衡（换实现方式/降级功能）。
- Rust 构建在本机环境无法通过（编译器/依赖/安全软件问题）且 SSM 的适配方案不适用 → 停下报告，不硬磕。
- 移植体量失控（超出短篇范围）→ 收敛到最小可跑通的核心功能移植。
- 存量 Electron 版被破坏（主路径被删）→ 停下报告，违反"存量保持可用"。
