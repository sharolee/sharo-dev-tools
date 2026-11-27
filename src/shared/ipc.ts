/**
 * shared/ipc.ts — IPC 通道名与菜单事件契约。
 * 渲染进程只允许通过 preload 暴露的 window.api 调用，通道名字符串只在此出现。
 */

export const IPC_CHANNELS = {
  scanPorts: 'devtools:scan-ports',
  getProcInfo: 'devtools:get-proc-info',
  killProcess: 'devtools:kill-process',
  saveLauncher: 'devtools:save-launcher',
  listLaunchers: 'devtools:list-launchers',
  runLauncher: 'devtools:run-launcher',
  removeLauncher: 'devtools:remove-launcher',
  cfStatus: 'devtools:cf-status',
  tunnelList: 'devtools:tunnel-list',
  tunnelCreate: 'devtools:tunnel-create',
  tunnelStop: 'devtools:tunnel-stop',
  tunnelStopAll: 'devtools:tunnel-stop-all',
  appInfo: 'devtools:app-info'
} as const

export type IpcChannelKey = keyof typeof IPC_CHANNELS

/**
 * 主进程菜单 → 渲染进程命令事件（webContents.send）。
 * 渲染进程经 window.api.onMenuCommand 订阅。
 */
export const MENU_COMMANDS = {
  rescan: 'menu:rescan',
  launcherManager: 'menu:launcher-manager',
  goto: 'menu:goto'
} as const

export type MenuCommand = (typeof MENU_COMMANDS)[keyof typeof MENU_COMMANDS]
