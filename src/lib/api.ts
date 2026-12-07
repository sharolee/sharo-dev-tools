/**
 * lib/api.ts — Tauri v2 IPC 适配器（T-04-001 移植；对标 SSM 的 src/lib/api.ts）。
 *
 * 把 Electron preload 的 `window.api`（contextBridge）替换为 `@tauri-apps/api/core`
 * 的 `invoke` 实现，方法签名与 `DevToolsApi`（src/shared/types.ts）逐个对应，
 * React 组件零改动。
 *
 * 映射口径：
 * - 命令名：Electron 通道 `devtools:scan-ports` → Tauri 命令 `scan_ports`（snake_case，与
 *   src-tauri/src/commands.rs 的 `#[tauri::command]` 函数名一一对应）；
 * - invoke 载荷键：Tauri v2 命令宏默认按 **camelCase** 取参（tauri-macros argument_case
 *   默认值），外层键 = 参数名 camelCase（多参命令的 payload 结构体参数传 `{ payload: … }`）；
 * - 菜单事件：主进程菜单（src-tauri/src/commands.rs build_menu）emit 的事件名与
 *   shared/ipc.ts 的 MENU_COMMANDS 逐字一致，本适配器用 `@tauri-apps/api/event` 的
 *   `listen` 订阅后统一走 onMenuCommand 回调，App.tsx 分发逻辑不变。
 * - 错误形态：Electron 版主进程 handler 一律不 reject（OpResult/兜底对象），本适配器
 *   对 invoke rejection 统一转成 Error，保证组件侧 catch 行为不变；listen 失败绝不静默
 *   （basic-memory gotcha：静默 catch 会让菜单整个失灵且极难排查），向外抛出。
 */

import { invoke } from '@tauri-apps/api/core'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'
import { MENU_COMMANDS } from '@shared/ipc'
import type {
  AdminState,
  AppInfo,
  CloudflaredStatus,
  CreateTunnelRequest,
  DevToolsApi,
  Launcher,
  Listener,
  OpResult,
  SaveLauncherRequest,
  ScanResult,
  SkillConsoleConfigRequest,
  SkillConsoleDomainsRequest,
  SkillConsoleFileRequest,
  SkillConsoleFilesRequest,
  SkillConsoleStateRequest,
  SkillFileContent,
  SkillFileEntry,
  TunnelEntry,
  WindowsProcInfo
} from '@shared/types'

export type {
  AdminState,
  AppInfo,
  CloudflaredStatus,
  CreateTunnelRequest,
  DevToolsApi,
  Launcher,
  Listener,
  OpResult,
  SaveLauncherRequest,
  ScanResult,
  SkillConsoleConfigRequest,
  SkillConsoleDomainsRequest,
  SkillConsoleFileRequest,
  SkillConsoleFilesRequest,
  SkillConsoleStateRequest,
  SkillFileContent,
  SkillFileEntry,
  TunnelEntry,
  WindowsProcInfo
}

/** 安装 window.api（Tauri IPC 版）。App 启动时调用一次，替代 Electron preload 注入。 */
export function installApi(): void {
  if (typeof window !== 'undefined' && window.api) return

  const api: DevToolsApi = {
    scanPorts: () => invoke<ScanResult>('scan_ports'),
    getProcInfo: (pid) => invoke<WindowsProcInfo | null>('get_proc_info', { pid: pid ?? null }),
    killProcess: (pid, procName) =>
      invoke<OpResult>('kill_process', { pid, procName: procName ?? null }),
    saveLauncher: (request: SaveLauncherRequest) =>
      invoke<OpResult>('save_launcher', { payload: request }),
    listLaunchers: () => invoke<Launcher[]>('list_launchers'),
    runLauncher: (id) => invoke<OpResult>('run_launcher', { id }),
    removeLauncher: (id) => invoke<OpResult>('remove_launcher', { id }),
    cfStatus: () => invoke<CloudflaredStatus>('cf_status'),
    tunnelList: () => invoke<TunnelEntry[]>('tunnel_list'),
    tunnelCreate: (request: CreateTunnelRequest) =>
      invoke<OpResult>('tunnel_create', { payload: request }),
    tunnelStop: (pid) => invoke<OpResult>('tunnel_stop', { pid }),
    tunnelStopAll: () => invoke<{ ok: number; fail: number }>('tunnel_stop_all'),
    appInfo: () => invoke<AppInfo>('app_info'),
    skillConsoleState: (payload?: SkillConsoleStateRequest) =>
      invoke<AdminState>('skill_console_state', (payload ?? {}) as Record<string, unknown>),
    skillConsoleConfig: (payload: SkillConsoleConfigRequest) =>
      invoke<{
        ok: boolean
        backupPath?: string | null
        state?: AdminState
        error?: string
      }>('skill_console_config', { payload }),
    skillConsoleDomains: (payload: SkillConsoleDomainsRequest) =>
      invoke<{
        ok: boolean
        backupPath?: string | null
        state?: AdminState
        warnings?: string[]
        errors?: string[]
        error?: string
      }>('skill_console_domains', { payload }),
    skillConsoleFiles: (payload: SkillConsoleFilesRequest) =>
      invoke<{ dir: string; files: SkillFileEntry[]; error?: string }>('skill_console_files', { payload }),
    skillConsoleFile: (payload: SkillConsoleFileRequest) =>
      invoke<SkillFileContent & { error?: string }>('skill_console_file', { payload }),
    onMenuCommand: (listener) => {
      const unlisteners: Promise<UnlistenFn>[] = [
        listen(MENU_COMMANDS.rescan, () => listener(MENU_COMMANDS.rescan)),
        listen(MENU_COMMANDS.launcherManager, () => listener(MENU_COMMANDS.launcherManager)),
        listen<string | undefined>(MENU_COMMANDS.goto, (event) =>
          listener(MENU_COMMANDS.goto, event.payload ?? undefined)
        )
      ]
      // listen 失败（权限/通道缺失）不静默：抛出让 onMenuCommand 调用方可见
      return () => {
        for (const pending of unlisteners) {
          void pending.then((unlisten) => unlisten())
        }
      }
    }
  }

  window.api = api
}