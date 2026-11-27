/** components/Modal.tsx — Windows 标准模态对话框：标题栏 + 关闭钮 + 底部右对齐操作区 */

import { useEffect, type ReactNode } from 'react'
import './Modal.css'

interface ModalProps {
  open: boolean
  title: string
  onClose: () => void
  children: ReactNode
  footer?: ReactNode
  /** 对话框宽度（px），默认 560 */
  width?: number
  /** 是否允许 Esc / 点击遮罩关闭（危险操作可关掉强制选择） */
  closable?: boolean
  /** 是否允许用户拖拽右下角自定义宽高（内容区自动撑满剩余高度） */
  resizable?: boolean
}

export default function Modal({ open, title, onClose, children, footer, width = 560, closable = true, resizable = false }: ModalProps): React.JSX.Element | null {
  useEffect(() => {
    if (!open || !closable) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, closable, onClose])

  if (!open) return null

  return (
    <div className="modal-overlay" role="presentation" onMouseDown={(event) => {
      if (closable && event.target === event.currentTarget) onClose()
    }}>
      <div className={`modal${resizable ? ' is-resizable' : ''}`} role="dialog" aria-modal="true" aria-label={title} style={{ width }}>
        <div className="modal-header">
          <span className="modal-title">{title}</span>
          {closable && (
            <button type="button" className="modal-close" aria-label="关闭" onClick={onClose}>✕</button>
          )}
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-footer">{footer}</div>}
      </div>
    </div>
  )
}
