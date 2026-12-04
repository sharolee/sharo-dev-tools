/**
 * preload/index.ts — contextBridge 类型化 API。
 * 只暴露 invoke 封装与菜单事件订阅，绝不向渲染进程暴露 Node 原语。
 */

import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import { IPC_CHANNELS, MENU_COMMANDS } from '@shared/ipc'
import type { DevToolsApi } from '@shared/types'

function invoke(channel: string, payload?: unknown): Promise<unknown> {
  return ipcRenderer.invoke(channel, payload)
}

const menuListeners = new Set<(command: string, payload?: string) => void>()
for (const command of Object.values(MENU_COMMANDS)) {
  ipcRenderer.on(command, (_event: IpcRendererEvent, payload?: string) => {
    for (const listener of menuListeners) listener(command, payload)
  })
}

const api: DevToolsApi = {
  scanPorts: () => invoke(IPC_CHANNELS.scanPorts) as ReturnType<DevToolsApi['scanPorts']>,
  getProcInfo: (pid) => invoke(IPC_CHANNELS.getProcInfo, pid) as ReturnType<DevToolsApi['getProcInfo']>,
  killProcess: (pid, procName) => invoke(IPC_CHANNELS.killProcess, { pid, procName }) as ReturnType<DevToolsApi['killProcess']>,
  saveLauncher: (request) => invoke(IPC_CHANNELS.saveLauncher, request) as ReturnType<DevToolsApi['saveLauncher']>,
  listLaunchers: () => invoke(IPC_CHANNELS.listLaunchers) as ReturnType<DevToolsApi['listLaunchers']>,
  runLauncher: (id) => invoke(IPC_CHANNELS.runLauncher, id) as ReturnType<DevToolsApi['runLauncher']>,
  removeLauncher: (id) => invoke(IPC_CHANNELS.removeLauncher, id) as ReturnType<DevToolsApi['removeLauncher']>,
  cfStatus: () => invoke(IPC_CHANNELS.cfStatus) as ReturnType<DevToolsApi['cfStatus']>,
  tunnelList: () => invoke(IPC_CHANNELS.tunnelList) as ReturnType<DevToolsApi['tunnelList']>,
  tunnelCreate: (request) => invoke(IPC_CHANNELS.tunnelCreate, request) as ReturnType<DevToolsApi['tunnelCreate']>,
  tunnelStop: (pid) => invoke(IPC_CHANNELS.tunnelStop, pid) as ReturnType<DevToolsApi['tunnelStop']>,
  tunnelStopAll: () => invoke(IPC_CHANNELS.tunnelStopAll) as ReturnType<DevToolsApi['tunnelStopAll']>,
  appInfo: () => invoke(IPC_CHANNELS.appInfo) as ReturnType<DevToolsApi['appInfo']>,
  skillConsoleState: (payload) =>
    invoke(IPC_CHANNELS.skillConsoleState, payload) as ReturnType<DevToolsApi['skillConsoleState']>,
  skillConsoleConfig: (payload) =>
    invoke(IPC_CHANNELS.skillConsoleConfig, payload) as ReturnType<DevToolsApi['skillConsoleConfig']>,
  skillConsoleDomains: (payload) =>
    invoke(IPC_CHANNELS.skillConsoleDomains, payload) as ReturnType<DevToolsApi['skillConsoleDomains']>,
  skillConsoleFiles: (payload) =>
    invoke(IPC_CHANNELS.skillConsoleFiles, payload) as ReturnType<DevToolsApi['skillConsoleFiles']>,
  skillConsoleFile: (payload) =>
    invoke(IPC_CHANNELS.skillConsoleFile, payload) as ReturnType<DevToolsApi['skillConsoleFile']>,
  onMenuCommand: (listener) => {
    menuListeners.add(listener)
    return () => menuListeners.delete(listener)
  }
}

contextBridge.exposeInMainWorld('api', api)
