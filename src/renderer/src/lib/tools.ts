/**
 * lib/tools.ts — 可扩展工具注册表（对标 devtools registry.py 的 @register）。
 * 新增工具：写页面组件 → 调用 registerTool → 在 tools/index.ts import 触发注册，
 * 侧边栏与「工具」菜单自动出现，无需改动 App。
 */

import type { Listener } from '@shared/types'

export interface ToolContext {
  listeners: Listener[]
  scanning: boolean
  scanError: string | null
  scannedAt: string | null
  /** 触发一次全量端口扫描 */
  refresh: () => void
  /** 打开启动管理弹窗 */
  openLaunchers: () => void
  /** 右下角通知 */
  notify: (message: string, kind?: 'info' | 'success' | 'error') => void
}

export interface ToolDef {
  key: string
  name: string
  icon: string
  description: string
  order: number
  render: (ctx: ToolContext) => React.JSX.Element
}

const registry = new Map<string, ToolDef>()

export function registerTool(tool: ToolDef): void {
  registry.set(tool.key, tool)
}

export function allTools(): ToolDef[] {
  return [...registry.values()].sort((a, b) => a.order - b.order)
}

/** 菜单事件 payload 校验：只有已注册工具可跳转 */
export function hasTool(key: string | undefined): key is string {
  return !!key && registry.has(key)
}
