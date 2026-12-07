# sharoDevTools 便携版（portable）

免安装版本：解压到任意目录后直接运行 `sharoDevTools.exe`。

## 运行前置条件：Microsoft Edge WebView2 Runtime

本应用基于 Tauri v2，界面由系统级 WebView2 渲染：

- Windows 11 与较新的 Windows 10 通常**已内置** WebView2 Runtime，双击 exe 即可运行；
- 若启动时提示缺少 WebView2 或窗口空白，请安装 Evergreen Runtime：
  https://developer.microsoft.com/microsoft-edge/webview2/
  （下载「Evergreen Standalone Installer (x64)」安装后重试。）

## 数据目录

运行期状态（tunnels.json / launchers.json / 日志）默认固化在
`~\.config\sharo-dev-tools\`（SSM 同构的 `~\.config\<name>` 目录，升级/换目录不丢数据；首启自动从旧位置 %APPDATA%\sharo-dev-tools\devtools 复制历史状态，不覆盖新数据）；
WebView2 数据目录固化在 exe 同目录 `app-data\`（删除该目录即可重置 WebView 状态）。
可用启动参数显式指定数据目录：

```
sharoDevTools.exe --devtools-data-dir=D:\my-data-dir
```

## 无头自检（不依赖 GUI）

```
sharoDevTools.exe --devtools-scan-once
```

执行一次端口扫描（netstat + HTTP 探测）并打印 JSON 后退出，用于命令行验证。

## 边界

- 端口扫描与进程信息只读本机；终止进程仅限 Python / Node.js / Cloudflare 类型且二次确认。
- cloudflared 未安装时无法创建通道，不自动下载第三方二进制。
