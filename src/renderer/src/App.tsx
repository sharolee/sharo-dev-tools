import { useCallback, useEffect, useMemo, useState } from 'react'
import { MENU_COMMANDS } from '@shared/ipc'
import type { Listener } from '@shared/types'
import { allTools, hasTool, type ToolContext } from './lib/tools'
import './tools'
import LauncherManagerDialog from './components/LauncherManagerDialog'
import './App.css'

interface Notice {
  id: number
  message: string
  kind: 'info' | 'success' | 'error'
}

/**
 * 应用外壳：Windows 标准布局（原生菜单栏已由主进程安装）+ 左侧工具导航 + 内容区 + 底部状态栏。
 * 工具页面由注册表驱动；菜单（文件/工具/帮助）事件经 preload 订阅后统一在这里分发。
 */
function App(): React.JSX.Element {
  const tools = useMemo(() => allTools(), [])
  const [activeKey, setActiveKey] = useState<string>(tools[0]?.key ?? '')
  const [listeners, setListeners] = useState<Listener[]>([])
  const [scanning, setScanning] = useState(false)
  const [scanError, setScanError] = useState<string | null>(null)
  const [scannedAt, setScannedAt] = useState<string | null>(null)
  const [launcherOpen, setLauncherOpen] = useState(false)
  const [notice, setNotice] = useState<Notice | null>(null)

  const notify = useCallback((message: string, kind: 'info' | 'success' | 'error' = 'info') => {
    setNotice({ id: Date.now(), message, kind })
  }, [])

  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(() => setNotice(null), 4000)
    return () => clearTimeout(timer)
  }, [notice])

  const refresh = useCallback(async () => {
    setScanning(true)
    setScanError(null)
    try {
      const result = await window.api.scanPorts()
      setListeners(result.listeners)
      setScannedAt(result.scannedAt)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      setScanError(message)
      notify(message, 'error')
    } finally {
      setScanning(false)
    }
  }, [notify])

  useEffect(() => {
    void refresh()
  }, [refresh])

  useEffect(() => {
    return window.api.onMenuCommand((command, payload) => {
      if (command === MENU_COMMANDS.rescan) void refresh()
      else if (command === MENU_COMMANDS.launcherManager) setLauncherOpen(true)
      else if (command === MENU_COMMANDS.goto && hasTool(payload)) setActiveKey(payload ?? '')
    })
  }, [refresh])

  const openLaunchers = useCallback(() => setLauncherOpen(true), [])

  const ctx: ToolContext = useMemo(
    () => ({ listeners, scanning, scanError, scannedAt, refresh: () => void refresh(), openLaunchers, notify }),
    [listeners, scanning, scanError, scannedAt, refresh, openLaunchers, notify]
  )

  const activeTool = tools.find((tool) => tool.key === activeKey) ?? tools[0]
  const httpCount = listeners.filter((ln) => ln.http?.isHttp).length

  return (
    <div className="app-shell">
      <div className="workbench">
        <aside className="sidebar">
          <div className="sidebar-brand">
            <div className="brand-name">sharoDevTools</div>
            <div className="brand-subtitle">本机开发工具箱</div>
          </div>
          <nav className="sidebar-nav" aria-label="工具导航">
            {tools.map((tool) => (
              <button
                key={tool.key}
                type="button"
                className={`sidebar-item${activeTool?.key === tool.key ? ' active' : ''}`}
                onClick={() => setActiveKey(tool.key)}
                title={tool.description}
              >
                <span className="sidebar-icon" aria-hidden="true">{tool.icon}</span>
                <span>{tool.name}</span>
              </button>
            ))}
          </nav>
          <div className="sidebar-footer">已注册工具：{tools.length}</div>
        </aside>

        <main className="content">
          {activeTool ? activeTool.render(ctx) : <div className="empty-state">未注册任何工具</div>}
        </main>
      </div>

      <footer className="statusbar">
        <span>{activeTool?.description ?? ''}</span>
        <span className="statusbar-right">
          {scanError ? (
            <span className="status-error">扫描失败</span>
          ) : scanning ? (
            <span>正在扫描…</span>
          ) : (
            <span>监听 {listeners.length} · HTTP {httpCount}{scannedAt ? ` · 上次扫描 ${scannedAt}` : ''}</span>
          )}
        </span>
      </footer>

      <LauncherManagerDialog open={launcherOpen} onClose={() => setLauncherOpen(false)} notify={notify} />

      {notice && (
        <div className={`toast toast-${notice.kind}`} role="status" key={notice.id}>
          {notice.message}
        </div>
      )}
    </div>
  )
}

export default App
