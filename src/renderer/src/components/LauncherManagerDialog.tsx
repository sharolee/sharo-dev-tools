/**
 * components/LauncherManagerDialog.tsx — 启动管理弹窗（菜单「文件 → 启动管理」亦可打开）。
 * 已保存启动命令：一键后台运行、运行状态、删除；对标 devtools 的 ⚡ 启动管理弹窗。
 */

import { useEffect, useState } from 'react'
import type { Launcher } from '@shared/types'
import ConfirmDialog from './ConfirmDialog'
import Modal from './Modal'
import './LauncherManagerDialog.css'

interface Props {
  open: boolean
  onClose: () => void
  notify: (message: string, kind?: 'info' | 'success' | 'error') => void
}

export default function LauncherManagerDialog({ open, onClose, notify }: Props): React.JSX.Element {
  const [items, setItems] = useState<Launcher[]>([])
  const [busyId, setBusyId] = useState<string | null>(null)
  const [askDelete, setAskDelete] = useState<Launcher | null>(null)

  const load = async (): Promise<void> => {
    try {
      setItems(await window.api.listLaunchers())
    } catch (error) {
      notify(`读取启动命令失败：${String(error)}`, 'error')
    }
  }

  useEffect(() => {
    if (open) void load()
  }, [open])

  const runItem = async (item: Launcher): Promise<void> => {
    setBusyId(item.id)
    try {
      const result = await window.api.runLauncher(item.id)
      notify(result.message, result.ok ? 'success' : 'error')
      await load()
    } finally {
      setBusyId(null)
    }
  }

  const deleteItem = async (): Promise<void> => {
    if (!askDelete) return
    const result = await window.api.removeLauncher(askDelete.id)
    notify(result.ok ? `已删除：${askDelete.name}` : result.message, result.ok ? 'success' : 'error')
    setAskDelete(null)
    await load()
  }

  return (
    <>
      <Modal
        open={open}
        title="启动管理"
        onClose={onClose}
        width={820}
        footer={<button type="button" className="btn" onClick={onClose}>关闭</button>}
      >
        <p className="launcher-hint">
          这里保存的是从进程详情提取的启动命令（Python / Node.js / Cloudflare）。
          Windows 无可靠工作目录来源，保存时可修正；点击「启动」在后台运行并写日志。
        </p>
        {items.length === 0 ? (
          <div className="notice notice-info">暂无已保存的启动命令。可在端口扫描的进程详情里点「保存启动命令」。</div>
        ) : (
          <div className="launcher-table-wrap">
            <table className="data-table launcher-table">
              <thead>
                <tr><th>名称</th><th>类型</th><th>端口</th><th>工作目录</th><th>状态</th><th aria-label="操作" /></tr>
              </thead>
              <tbody>
                {items.map((item) => (
                  <tr key={item.id}>
                    <td title={item.cmdlineRaw ?? ''}>{item.name}</td>
                    <td>{item.type}</td>
                    <td className="mono">{item.port}</td>
                    <td className="mono launcher-cwd" title={item.cwd}>{item.cwd || '—'}</td>
                    <td className={item.running ? 'status-http' : 'status-muted'}>
                      {item.running ? `运行中 · PID ${item.runningPid}` : '已停止'}
                    </td>
                    <td className="launcher-actions">
                      <button
                        type="button"
                        className="btn"
                        disabled={busyId === item.id}
                        onClick={() => void runItem(item)}
                      >{busyId === item.id ? '启动中…' : '启动'}</button>
                      <button type="button" className="btn btn-danger" onClick={() => setAskDelete(item)}>删除</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Modal>

      <ConfirmDialog
        open={askDelete !== null}
        title="删除启动命令"
        message={`确定删除「${askDelete?.name ?? ''}」？仅移除保存记录，不会终止正在运行的进程。`}
        confirmText="删除"
        danger
        onConfirm={() => void deleteItem()}
        onCancel={() => setAskDelete(null)}
      />
    </>
  )
}
