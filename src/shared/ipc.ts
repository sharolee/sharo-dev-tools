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
  appInfo: 'devtools:app-info',
  /** 技能领域控制台：读取当前技能库与领域映射状态 */
  skillConsoleState: 'devtools:skill-console-state',
  /** 技能领域控制台：保存技能库目录与映射文件路径 */
  skillConsoleConfig: 'devtools:skill-console-config',
  /** 技能领域控制台：提交（校验 + 原子写）领域映射草稿 */
  skillConsoleDomains: 'devtools:skill-console-domains',
  /** 技能领域控制台：列出某技能目录下的附件文件 */
  skillConsoleFiles: 'devtools:skill-console-files',
  /** 技能领域控制台：读取单个附件文件内容（预览） */
  skillConsoleFile: 'devtools:skill-console-file'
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
