/**
 * pages/cf-tunnel — 工具 2：Cloudflare 快速通道管理。
 * 对标 devtools tools/cloudflare_tunnel.py：状态检测、创建（扫描目标/手动 URL）、
 * 隧道列表、停止指定/全部；样式按 Windows 桌面应用标准改良。
 */

import { useEffect, useMemo, useState } from 'react'
import type { CloudflaredStatus, TunnelEntry } from '@shared/types'
import ConfirmDialog from '../../components/ConfirmDialog'
import { registerTool, type ToolContext } from '../../lib/tools'
import './CfTunnel.css'

const AUTO_REFRESH_MS = 12_000

interface StopAsk {
  kind: 'one' | 'all'
  pid?: number
  label: string
}

function CfTunnelPage({ ctx }: { ctx: ToolContext }): React.JSX.Element {
  const [status, setStatus] = useState<CloudflaredStatus | null>(null)
  const [tunnels, setTunnels] = useState<TunnelEntry[]>([])
  const [mode, setMode] = useState<'services' | 'manual'>('services')
  const [serviceKey, setServiceKey] = useState('')
  const [manualUrl, setManualUrl] = useState('')
  const [name, setName] = useState('')
  const [creating, setCreating] = useState(false)
  const [auto, setAuto] = useState(false)
  const [stopAsk, setStopAsk] = useState<StopAsk | null>(null)

  const loadTunnels = async (): Promise<void> => {
    try {
      setTunnels(await window.api.tunnelList())
    } catch (error) {
      ctx.notify(`读取隧道列表失败：${String(error)}`, 'error')
    }
  }

  useEffect(() => {
    void window.api.cfStatus().then(setStatus).catch(() => setStatus({ binary: null, version: null }))
    void loadTunnels()
  }, [])

  useEffect(() => {
    if (!auto) return
    const timer = setInterval(() => void loadTunnels(), AUTO_REFRESH_MS)
    return () => clearInterval(timer)
  }, [auto])

  const services = useMemo(
    () => ctx.listeners
      .filter((ln) => ln.http?.isHttp)
      .map((ln) => ({
        key: String(ln.port),
        port: ln.port,
        label: `:${ln.port} · ${ln.procName ?? '未知进程'}${ln.http?.title ? ` — ${ln.http.title}` : ''}`,
        url: ln.http?.url ?? `http://127.0.0.1:${ln.port}/`
      }))
      .sort((a, b) => a.port - b.port),
    [ctx.listeners]
  )

  useEffect(() => {
    if (services.length > 0 && !services.some((s) => s.key === serviceKey)) setServiceKey(services[0].key)
  }, [services, serviceKey])

  const target = mode === 'services'
    ? (services.find((s) => s.key === serviceKey)?.url ?? '')
    : manualUrl.trim()

  const createTunnel = async (): Promise<void> => {
    if (!target) {
      ctx.notify('请先选择扫描到的服务，或手动输入目标 URL（需含端口）', 'error')
      return
    }
    setCreating(true)
    try {
      const result = await window.api.tunnelCreate({ target, name })
      ctx.notify(result.message, result.ok ? 'success' : 'error')
      if (result.ok) {
        setName('')
        setManualUrl('')
        await loadTunnels()
      }
    } finally {
      setCreating(false)
    }
  }

  const confirmStop = async (): Promise<void> => {
    if (!stopAsk) return
    if (stopAsk.kind === 'all') {
      const result = await window.api.tunnelStopAll()
      ctx.notify(`已停止 ${result.ok} 条通道${result.fail ? `，失败 ${result.fail} 条` : ''}`, result.fail ? 'error' : 'success')
    } else if (stopAsk.pid) {
      const result = await window.api.tunnelStop(stopAsk.pid)
      ctx.notify(result.message, result.ok ? 'success' : 'error')
    }
    setStopAsk(null)
    await loadTunnels()
  }

  const copyUrl = (url: string): void => {
    void navigator.clipboard.writeText(url)
    ctx.notify('公网地址已复制到剪贴板', 'success')
  }

  return (
    <div className="tool-page cf-tunnel">
      <div className="tool-page-header">
        <div>
          <h1>🌐 Cloudflare 快速通道</h1>
          <p className="tool-subtitle">
            通过 cloudflared 建立 *.trycloudflare.com 临时公网通道，无需账号即可让公网访问本地 HTTP 服务。
          </p>
        </div>
        <button type="button" className="switch-label" onClick={() => setAuto((v) => !v)}>
          <span className={`switch${auto ? ' switch-on' : ''}`}><span className="switch-knob" /></span>
          自动刷新
        </button>
      </div>

      <div className={`notice ${status?.binary ? 'notice-success' : 'notice-error'}`}>
        {status?.binary
          ? `cloudflared 已就绪：${status.binary}${status.version ? ` · ${status.version}` : ''}`
          : '未找到 cloudflared.exe。请安装后加入 PATH，或设置 CLOUDFLARED 环境变量（https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/）。'}
      </div>

      <section className="panel">
        <h2>➕ 创建快速通道</h2>
        <div className="mode-tabs" role="tablist" aria-label="选择目标方式">
          <button type="button" role="tab" aria-selected={mode === 'services'} className={mode === 'services' ? 'active' : ''} onClick={() => setMode('services')}>从扫描到的 HTTP 服务选择</button>
          <button type="button" role="tab" aria-selected={mode === 'manual'} className={mode === 'manual' ? 'active' : ''} onClick={() => setMode('manual')}>手动输入 URL</button>
        </div>
        <div className="create-form">
          {mode === 'services' ? (
            services.length === 0 ? (
              <span className="hint-text">当前未扫描到 HTTP 服务，请刷新端口扫描或改用手动输入。</span>
            ) : (
              <select className="field" value={serviceKey} onChange={(event) => setServiceKey(event.target.value)} aria-label="HTTP 服务">
                {services.map((service) => <option key={service.key} value={service.key}>{service.label}</option>)}
              </select>
            )
          ) : (
            <input
              className="field"
              placeholder="http://127.0.0.1:8080"
              value={manualUrl}
              onChange={(event) => setManualUrl(event.target.value)}
            />
          )}
          <input
            className="field"
            placeholder="通道名称（可选）"
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
          <button type="button" className="btn btn-primary" onClick={() => void createTunnel()} disabled={creating || !status?.binary}>
            {creating ? '正在建立通道…' : '创建通道'}
          </button>
        </div>
        <div className="target-preview">目标：{target || '（未选择）'}</div>
      </section>

      <section className="panel tunnels-panel">
        <div className="panel-header">
          <h2>运行中的通道 <span className="count">{tunnels.length}</span></h2>
          <button
            type="button"
            className="btn"
            disabled={tunnels.length === 0}
            onClick={() => setStopAsk({ kind: 'all', label: '全部通道' })}
          >停止全部</button>
        </div>
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr><th>名称</th><th>目标</th><th>公网 URL</th><th>PID</th><th>启动时间</th><th>日志</th><th aria-label="操作" /></tr>
            </thead>
            <tbody>
              {tunnels.map((tunnel) => (
                <tr key={tunnel.pid}>
                  <td>{tunnel.name ?? '—'}</td>
                  <td className="mono">{tunnel.target}</td>
                  <td className="tunnel-url">
                    {tunnel.url
                      ? <a href={tunnel.url} target="_blank" rel="noreferrer">{tunnel.url}</a>
                      : <span className="status-muted">正在获取…</span>}
                    {tunnel.url && <button type="button" className="btn copy-btn" onClick={() => copyUrl(tunnel.url!)}>复制</button>}
                  </td>
                  <td className="mono">{tunnel.pid}</td>
                  <td className="mono">{tunnel.started}</td>
                  <td className="mono" title={tunnel.logPath ?? ''}>{tunnel.logPath ? tunnel.logPath.split(/[\\/]/).pop() : '—'}</td>
                  <td className="launcher-actions">
                    <button type="button" className="btn btn-danger" onClick={() => setStopAsk({ kind: 'one', pid: tunnel.pid, label: tunnel.name ?? `PID ${tunnel.pid}` })}>停止</button>
                  </td>
                </tr>
              ))}
              {tunnels.length === 0 && (
                <tr><td colSpan={7} className="empty-row">暂无运行中的快速通道</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      <ConfirmDialog
        open={stopAsk !== null}
        title="停止快速通道"
        message={`确定停止${stopAsk?.kind === 'all' ? '全部通道' : `通道「${stopAsk?.label ?? ''}」`}？对应公网地址将立即失效。`}
        confirmText="停止"
        danger
        onConfirm={() => void confirmStop()}
        onCancel={() => setStopAsk(null)}
      />
    </div>
  )
}

registerTool({
  key: 'cf-tunnel',
  name: 'Cloudflare 快速通道',
  icon: '🌐',
  description: '创建、查看与停止 trycloudflare.com 临时公网通道',
  order: 2,
  render: (ctx) => <CfTunnelPage ctx={ctx} />
})

export default CfTunnelPage
