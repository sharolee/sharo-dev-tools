# sharoDevTools

Windows 桌面开发工具箱（Electron）。功能对标 `D:\Projects\Test\src\devtools`（Streamlit 版），技术栈与界面风格参照 `D:\Projects\playground\sharoSessionManager`。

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

## 开发

需要 Node.js 20+（本机实测 v24.10.0）。

```bash
npm install
npm run dev        # electron-vite dev，渲染进程端口 5181（strictPort）
npm run typecheck  # node + web 两侧 TS 检查
npm run build      # 产出 out/
npm run dist       # electron-builder → release/（nsis 安装包 + portable exe）
```

> 本机若安全软件拦截 npm 默认缓存，可用工作区内缓存：
> `$env:npm_config_cache = '<项目>\.npm-cache'; npm install --registry=https://registry.npmmirror.com`
> electron@45 的 npm 包不含 postinstall，安装后需显式预取 Electron 二进制（仅进程级环境变量）：
> `$env:ELECTRON_MIRROR = 'https://npmmirror.com/mirrors/electron/'; node node_modules/electron/install.js`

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
src/main/         主进程：services（端口扫描/cloudflared/启动器）、ipc、原生菜单
src/preload/      contextBridge 类型化 API（渲染进程零 Node 原语）
src/shared/       共享类型与 IPC 通道契约
src/renderer/src/ UI：styles/tokens、components/通用弹窗、pages/工具页、lib/tools.ts 注册表
```

## 已知限制

- 本机实测：electron 45 在既不传 `--no-sandbox`、也不设 `ELECTRON_DISABLE_SANDBOX` 时，主进程启动即退出（退出码 3，无窗口、无 app ready 日志）；带每应用级 `--no-sandbox` 参数可正常开窗。应用内 appendSwitch 实测不足以替代启动参数，因此快捷方式与 launch.cmd 必须带该参数；全局环境变量仍禁止设置。
- 仅扫描 Windows 宿主端口；WSL 侧服务不在范围内（原 Streamlit 版在 WSL 内运行时才扫描 WSL）。
- Windows 进程无可靠工作目录来源，保存启动命令时默认用 exe 所在目录近似；脚本用相对路径时请手动修正。
- cloudflared 未安装时无法创建通道；应用内会给出安装指引，不自动下载第三方二进制。

## 回滚

`git revert` 对应提交；运行期状态（tunnels.json / launchers.json / 日志）位于 `userData/devtools/`，整目录删除即可重置。
