/**
 * main/index.ts — 主进程入口：可写数据目录探测 + 窗口 + 原生菜单 + IPC 接线。
 * 本机运行约束：
 * 1. 本机 Chromium 沙箱在应用创建窗口时无法初始化（electron.exe 静默退出，exit 3）。
 *    可靠做法是由快捷方式 / scripts\launch.cmd 传 --no-sandbox（每应用参数），下面的
 *    appendSwitch 仅作兜底。绝不写全局 ELECTRON_DISABLE_SANDBOX：它会被 VS Code 等
 *    其他 Electron 应用继承并导致闪退，VS Code 优先；
 * 2. userData 可能被安全软件拦截 → 探测真实可写性后回退到 exe 同目录 appdata/。
 */

import { app, BrowserWindow, dialog, shell } from 'electron'
import { mkdirSync, writeFileSync, rmSync } from 'fs'
import { dirname, join } from 'path'
import { appendLog, initLogger } from './logger'
import { registerIpcHandlers } from './ipc'
import { setupMenu } from './menu'
import { cleanupStaleState } from './services/cloudflared'

app.commandLine.appendSwitch('no-sandbox')

function probeWritable(dir: string): boolean {
  try {
    // 候选目录可能尚不存在（如打包版首次运行）：先创建再探测
    mkdirSync(dir, { recursive: true })
    const probe = join(dir, '.write-probe')
    writeFileSync(probe, 'ok', 'utf-8')
    rmSync(probe, { force: true })
    return true
  } catch {
    return false
  }
}

function resolveUserData(): string {
  // 1. 标准 userData；2. exe 同目录 appdata（打包便携形态）；均不可写则退回标准路径
  const candidates = [app.getPath('userData'), join(dirname(app.getPath('exe')), 'appdata')]
  for (const dir of candidates) {
    if (probeWritable(dir)) return dir
  }
  return candidates[0]
}

function createWindow(): void {
  const win = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 1024,
    minHeight: 640,
    show: false,
    // 与 renderer/styles/tokens.css --color-bg 一致，避免白闪
    backgroundColor: '#17191d',
    // Windows 标准：常驻菜单栏
    autoHideMenuBar: false,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      // preload 只经 contextBridge 桥接 IPC，不暴露 Node 原语
      contextIsolation: true,
      nodeIntegration: false
    }
  })
  setupMenu(win, () => {
    // 菜单点击已由 menu.ts 直接推送到渲染进程；此回调留给后续需要主进程动作的菜单项。
  })

  win.on('ready-to-show', () => win.show())
  const fallbackShow = setTimeout(() => {
    if (!win.isDestroyed() && !win.isVisible()) win.show()
  }, 5000)
  win.on('closed', () => {
    clearTimeout(fallbackShow)
  })

  win.webContents.on('did-fail-load', (_e, code, desc, url) => {
    appendLog('error', `did-fail-load code=${code} desc=${desc} url=${url}`)
  })
  win.webContents.on('render-process-gone', (_e, details) => {
    appendLog('error', `render-process-gone ${JSON.stringify(details)}`)
  })
  win.webContents.on('preload-error', (_e, path, error) => {
    appendLog('error', `preload-error ${path}: ${String(error)}`)
  })

  // 外部链接统一交给系统浏览器，不在应用内开新窗
  win.webContents.setWindowOpenHandler((details) => {
    void shell.openExternal(details.url)
    return { action: 'deny' }
  })

  if (!app.isPackaged && process.env.ELECTRON_RENDERER_URL) {
    void win.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

process.on('uncaughtException', (error) => {
  appendLog('error', `uncaughtException: ${error?.stack ?? String(error)}`)
})
process.on('unhandledRejection', (reason) => {
  appendLog('error', `unhandledRejection: ${String(reason)}`)
})

app.whenReady().then(() => {
  try {
    const dataDir = resolveUserData()
    app.setPath('userData', dataDir)
    app.setPath('sessionData', dataDir)
    initLogger(dataDir)
    appendLog('info', `app ready, userData=${dataDir}`)

    registerIpcHandlers()
    void cleanupStaleState().catch((error) => appendLog('warn', `cleanupStaleState: ${String(error)}`))
    createWindow()

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow()
    })
  } catch (error) {
    appendLog('error', `bootstrap failed: ${error instanceof Error ? error.stack : String(error)}`)
    dialog.showErrorBox('sharoDevTools 启动失败', error instanceof Error ? error.stack ?? error.message : String(error))
    app.exit(1)
  }
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
