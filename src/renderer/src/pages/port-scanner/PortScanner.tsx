/**
 * pages/port-scanner — 工具 1：端口 / HTTP 服务扫描。
 * 功能对标 devtools tools/port_scanner.py：快速查找、筛选、详情、安全终止、保存启动命令。
 * 布局按 Windows 桌面应用习惯改良：工具栏 + 表格式结果 + 带标题栏的详情/确认对话框。
 */

import { useEffect, useMemo, useState } from 'react'
import type { Listener, WindowsProcInfo } from '@shared/types'
import ConfirmDialog from '../../components/ConfirmDialog'
import Modal from '../../components/Modal'
import { registerTool, type ToolContext } from '../../lib/tools'
import './PortScanner.css'

const AUTO_REFRESH_MS = 15_000
const SAVABLE_TYPES: ReadonlySet<string> = new Set(['python', 'node', 'cloudflared'])

function PortScannerPage({ ctx }: { ctx: ToolContext }): React.JSX.Element {
  const [query, setQuery] = useState('')
  const [httpOnly, setHttpOnly] = useState(false)
  const [proto, setProto] = useState<'all' | 'tcp' | 'udp'>('all')
  const [typeFilter, setTypeFilter] = useState('all')
  const [auto, setAuto] = useState(false)
  const [detail, setDetail] = useState<Listener | null>(null)
  const [procInfo, setProcInfo] = useState<WindowsProcInfo | null>(null)
  const [infoLoading, setInfoLoading] = useState(false)
  const [killAsk, setKillAsk] = useState(false)
  const [saveOpen, setSaveOpen] = useState(false)
  const [saveName, setSaveName] = useState('')
  const [saveCwd, setSaveCwd] = useState('')

  useEffect(() => {
    if (!auto) return
    const timer = setInterval(() => ctx.refresh(), AUTO_REFRESH_MS)
    return () => clearInterval(timer)
  }, [auto, ctx.refresh])

  // 命令行按需采集（PowerShell CIM 约 2~5s），只有打开详情才触发
  useEffect(() => {
    let cancelled = false
    setProcInfo(null)
    setInfoLoading(false)
    if (!detail?.pid) return
    setInfoLoading(true)
    void window.api.getProcInfo(detail.pid)
      .then((info) => { if (!cancelled) setProcInfo(info) })
      .catch(() => { if (!cancelled) setProcInfo(null) })
      .finally(() => { if (!cancelled) setInfoLoading(false) })
    return () => { cancelled = true }
  }, [detail])

  const types = useMemo(() => {
    const map = new Map<string, string>()
    for (const ln of ctx.listeners) map.set(ln.kind.type, ln.kind.label)
    return [...map.entries()].sort((a, b) => a[1].localeCompare(b[1]))
  }, [ctx.listeners])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return ctx.listeners.filter((ln) => {
      if (httpOnly && !ln.http?.isHttp) return false
      if (proto !== 'all' && ln.proto !== proto) return false
      if (typeFilter !== 'all' && ln.kind.type !== typeFilter) return false
      if (!q) return true
      const fields = [ln.port, ln.address, ln.procName, ln.kind.label, ln.pid, ln.http?.status, ln.http?.title, ln.http?.server]
      return fields.some((field) => String(field ?? '').toLowerCase().includes(q))
    })
  }, [ctx.listeners, query, httpOnly, proto, typeFilter])

  const closeDetail = (): void => {
    setDetail(null)
    setKillAsk(false)
    setSaveOpen(false)
  }

  const confirmKill = async (): Promise<void> => {
    if (!detail?.pid) return
    const result = await window.api.killProcess(detail.pid, detail.procName)
    ctx.notify(result.message, result.ok ? 'success' : 'error')
    setKillAsk(false)
    if (result.ok) closeDetail()
    ctx.refresh()
  }

  const saveLauncher = async (): Promise<void> => {
    if (!detail) return
    const result = await window.api.saveLauncher({ listener: detail, name: saveName, cwd: saveCwd })
    ctx.notify(result.message, result.ok ? 'success' : 'error')
    if (result.ok) setSaveOpen(false)
  }

  const openSave = (): void => {
    if (!detail) return
    setSaveName(`${detail.kind.label} :${detail.port}`)
    setSaveCwd(procInfo?.cwd ?? '')
    setSaveOpen(true)
  }

  return (
    <div className="tool-page port-scanner">
      <div className="tool-page-header">
        <div>
          <h1>🔍 端口 / HTTP 服务扫描</h1>
          <p className="tool-subtitle">列出本机所有监听端口，识别 HTTP 服务与进程类型，支持快速查找与安全操作。</p>
        </div>
        <div className="header-actions">
          <button type="button" className="switch-label" onClick={() => setAuto((v) => !v)}>
            <span className={`switch${auto ? ' switch-on' : ''}`}><span className="switch-knob" /></span>
            自动刷新
          </button>
          <button type="button" className="btn" onClick={ctx.openLaunchers}>⚡ 启动管理</button>
        </div>
      </div>

      {ctx.scanError && <div className="notice notice-error">{ctx.scanError}</div>}

      <div className="toolbar">
        <input
          className="field search-field"
          type="search"
          placeholder="快速查找：端口 / IP / 进程 / 类型 / 标题…"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <button type="button" className="btn btn-primary" onClick={ctx.refresh} disabled={ctx.scanning}>
          {ctx.scanning ? '扫描中…' : '🔄 刷新'}
        </button>
        <button type="button" className="switch-label" onClick={() => setHttpOnly((v) => !v)}>
          <span className={`switch${httpOnly ? ' switch-on' : ''}`}><span className="switch-knob" /></span>
          仅 HTTP
        </button>
        <select className="field" value={proto} onChange={(event) => setProto(event.target.value as 'all' | 'tcp' | 'udp')} aria-label="协议筛选">
          <option value="all">全部协议</option>
          <option value="tcp">TCP</option>
          <option value="udp">UDP</option>
        </select>
        <select className="field" value={typeFilter} onChange={(event) => setTypeFilter(event.target.value)} aria-label="进程类型筛选">
          <option value="all">全部类型</option>
          {types.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
        <span className="toolbar-count">显示 {filtered.length} / {ctx.listeners.length}</span>
      </div>

      <div className="table-wrap">
        <table className="data-table">
          <thead>
            <tr>
              <th>端口</th>
              <th>协议</th>
              <th>绑定地址</th>
              <th>进程</th>
              <th>类型</th>
              <th>HTTP</th>
              <th>标题 / URL</th>
              <th aria-label="操作" />
            </tr>
          </thead>
          <tbody>
            {filtered.map((ln) => (
              <tr
                key={ln.key}
                className={detail?.key === ln.key ? 'selected' : ''}
                onClick={() => setDetail(ln)}
                title="点击查看进程与 HTTP 详情"
              >
                <td className="mono port-cell">{ln.port}</td>
                <td className="mono">{ln.proto.toUpperCase()}</td>
                <td className="mono">{ln.address}</td>
                <td>{ln.kind.icon} {ln.procName ?? '未知进程'}<span className="pid"> PID {ln.pid ?? '—'}</span></td>
                <td>{ln.kind.label}</td>
                <td className={ln.http?.isHttp ? 'status-http' : 'status-muted'}>
                  {ln.http?.status ?? '—'}
                </td>
                <td className="title-cell">{ln.http?.title ?? ln.http?.url ?? '—'}</td>
                <td className="detail-cell">详情 ›</td>
              </tr>
            ))}
            {filtered.length === 0 && (
              <tr><td colSpan={8} className="empty-row">
                {ctx.scanning ? '正在扫描…' : '没有匹配的监听端口'}
              </td></tr>
            )}
          </tbody>
        </table>
      </div>

      {/* 详情对话框 */}
      <Modal
        open={detail !== null}
        title={`进程详情 · :${detail?.port ?? ''}`}
        onClose={closeDetail}
        width={680}
        footer={
          <>
            {detail && SAVABLE_TYPES.has(detail.kind.type) && (
              <button type="button" className="btn" onClick={openSave}>📌 保存启动命令</button>
            )}
            {detail?.killable && (
              <button type="button" className="btn btn-danger" onClick={() => setKillAsk(true)}>终止进程</button>
            )}
            <button type="button" className="btn" onClick={closeDetail}>关闭</button>
          </>
        }
      >
        {detail && (
          <div className="detail-grid">
            <div className="detail-field"><span>进程</span><strong>{detail.procName ?? '未知'}</strong></div>
            <div className="detail-field"><span>PID</span><strong className="mono">{detail.pid ?? '—'}</strong></div>
            <div className="detail-field"><span>类型</span><strong>{detail.kind.icon} {detail.kind.label}</strong></div>
            <div className="detail-field"><span>协议 / 地址</span><strong className="mono">{detail.proto.toUpperCase()} {detail.address}:{detail.port}</strong></div>
            <div className="detail-field"><span>HTTP 状态</span><strong>{detail.http?.status ?? '非 HTTP / 无响应'}</strong></div>
            <div className="detail-field"><span>页面标题</span><strong>{detail.http?.title ?? '—'}</strong></div>
            <div className="detail-field"><span>Server</span><strong>{detail.http?.server ?? '—'}</strong></div>
            <div className="detail-field"><span>Content-Type</span><strong>{detail.http?.contentType ?? '—'}</strong></div>
            <div className="detail-field"><span>URL</span><strong className="mono">{detail.http?.url ?? '—'}</strong></div>
            <div className="detail-field"><span>可执行路径</span><strong className="mono">{procInfo?.exePath ?? '—'}</strong></div>
            <div className="detail-field"><span>工作目录（近似）</span><strong className="mono">{procInfo?.cwd ?? '—'}</strong></div>
            <div className="detail-field detail-command">
              <span>
                启动命令行
                {procInfo?.commandLine && (
                  <button
                    type="button"
                    className="btn copy-btn"
                    onClick={() => void navigator.clipboard.writeText(procInfo.commandLine)}
                  >复制</button>
                )}
              </span>
              <pre className="code-block">
                {infoLoading ? '正在采集命令行（PowerShell CIM）…' : procInfo?.commandLine ?? '未采集到命令行（进程可能已退出或无权限）'}
              </pre>
            </div>
            {detail.http?.error && <div className="detail-field"><span>探测错误</span><strong>{detail.http.error}</strong></div>}
          </div>
        )}
      </Modal>

      {/* 终止进程二次确认 */}
      <ConfirmDialog
        open={killAsk}
        title="终止进程"
        message={`确定终止 ${detail?.procName ?? '该进程'}（PID ${detail?.pid ?? '—'}）？端口将被释放，未保存的工作可能丢失。`}
        confirmText="终止进程"
        danger
        onConfirm={() => void confirmKill()}
        onCancel={() => setKillAsk(false)}
      />

      {/* 保存启动命令表单 */}
      <Modal
        open={saveOpen}
        title="保存启动命令"
        onClose={() => setSaveOpen(false)}
        width={520}
        footer={
          <>
            <button type="button" className="btn" onClick={() => setSaveOpen(false)}>取消</button>
            <button type="button" className="btn btn-primary" onClick={() => void saveLauncher()}>保存</button>
          </>
        }
      >
        <div className="form-grid">
          <label>名称<input className="field" value={saveName} onChange={(event) => setSaveName(event.target.value)} /></label>
          <label>
            工作目录
            <input className="field" value={saveCwd} onChange={(event) => setSaveCwd(event.target.value)} placeholder="默认用 exe 所在目录；脚本用相对路径时请改成真实启动目录" />
          </label>
          <div className="hint">命令：{procInfo?.commandLine ?? '（未采集到）'}</div>
        </div>
      </Modal>
    </div>
  )
}

registerTool({
  key: 'port-scanner',
  name: '端口扫描',
  icon: '🔍',
  description: '监听端口、HTTP 探测、进程详情、安全终止与启动命令管理',
  order: 1,
  render: (ctx) => <PortScannerPage ctx={ctx} />
})

export default PortScannerPage
