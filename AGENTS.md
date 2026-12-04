# 项目规范：sharoDevTools

> 依据全局技能 `project-git-standards` 骨架填写。分支/合并/release 细则以该技能附件 `git-collab.md` 为准。

## 1. 项目性质与目标
- Windows 桌面开发工具箱（Electron）：端口扫描 + Cloudflare 快速通道起步，按注册表扩展更多工具。
- 技术栈：electron 45 + electron-vite + React 18 + TypeScript + 原生 CSS（token 变量）；electron-builder 打包 Windows exe（nsis + portable）。
- 运行时约束：仅 Windows 宿主；主进程负责所有系统交互（netstat/tasklist/PowerShell CIM/cloudflared），渲染进程零 Node 原语，本机 Chromium 沙箱无法初始化，启动参数 `--no-sandbox` 由快捷方式 / `scripts\launch.cmd` 提供，应用内 appendSwitch 仅兜底（preload 只经 contextBridge 桥接 IPC）；不写全局 `ELECTRON_DISABLE_SANDBOX`。

## 2. 目录结构
- `src/main/`：主进程（services/ 系统采集与操作，ipc/ 通道注册，menu.ts 原生菜单）。
- `src/preload/`：contextBridge 类型化 API，禁止暴露 Node 原语。
- `src/shared/`：主/渲染共享类型与 IPC 通道契约，两端唯一事实源。
- `src/renderer/src/`：UI（styles/ token、components/ 通用组件、pages/ 工具页、lib/tools.ts 工具注册表）。
- 运行期状态（tunnels.json / launchers.json / 日志）全部落 userData 下 `devtools/`，不入仓库；禁止在源码树堆临时产物。

## 3. 代码规范
- 分层与依赖方向：renderer → preload(api) → main(ipc) → services → 系统；shared 可被任意端引用，反向禁止。
- IPC 通道名一律取自 `src/shared/ipc.ts` 常量；新增通道先补 shared 契约再接线。
- 子进程输出解码：Windows 命令行工具用 gbk 兜底，PowerShell JSON 用 utf-8。
- 注释写「为什么」，不写「是什么」。

## 4. 测试要求
- services 层纯函数（netstat/tasklist 解析、分类、指纹去重、URL 提取）改动必须带 vitest 单元测试。
- 红线：禁止靠删测试让流程变绿。

## 5. 版本与分支（遵循 git-collab.md）
- 默认分支名：main。
- 本仓库特殊项：无保护分支；release 前必须 `npm run typecheck && npm run build` 通过。

## 6. 设计约定
- UI 基线：界面风格参照 sharoSessionManager——深色主题，色值/字号/间距只引用 `src/renderer/src/styles/tokens.css` 变量，禁止散落硬编码色值。
- 布局采用 Windows 应用标准做法：常驻菜单栏承担全部工具导航（无左侧栏）+ 内容区 + 底部状态栏；弹窗带标题栏与右上关闭钮，操作按钮右对齐（主操作右侧）。
- 交互态（hover/active/disabled）与异常态（扫描失败、进程已退出、cloudflared 未安装）必须覆盖。

## 7. DDL 与数据变更
- 无数据库。JSON 状态文件（tunnels.json / launchers.json）写入走原子写（tmp + rename），损坏时降级为空并继续。

## 8. 文档要求
- README：如何 dev / build / dist、工具扩展三步指南。
- 新增工具须同步更新 About 页扩展说明。

## 9. 红线行为（违反即打回）
- 删/跳过/注释测试绕过失败；伪造测试或覆盖率。
- 无真实执行证据声明完成（typecheck/build 输出必须真实留存）。
- 渲染进程暴露 Node 原语或绕过 contextIsolation。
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
