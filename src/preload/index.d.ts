/** preload/index.d.ts — 渲染进程全局 API 类型声明 */

import type { DevToolsApi } from '@shared/types'

declare global {
  interface Window {
    api: DevToolsApi
  }
}

export {}
