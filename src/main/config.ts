/**
 * config.ts — 运行期路径与常量（主进程专用）。
 * 所有状态落 userData/devtools/，不出现在源码树（AGENTS.md 第 2 节）。
 */

import { app } from 'electron'
import { mkdirSync } from 'fs'
import { join } from 'path'

/** HTTP 探测超时（毫秒） */
export const HTTP_PROBE_TIMEOUT_MS = 1600
/** HTTP 探测并发数 */
export const HTTP_PROBE_CONCURRENCY = 16
/** 单次 HTTP 探测最多读取的响应体字节数（用于提取 title） */
export const HTTP_PROBE_MAX_BYTES = 200_000
/** 命令行工具子进程超时（毫秒） */
export const CMD_TIMEOUT_MS = 30_000
/** 创建隧道后等待公网 URL 出现的时间（毫秒） */
export const TUNNEL_URL_WAIT_MS = 25_000

let cachedDataDir: string | null = null

export function dataDir(): string {
  if (!cachedDataDir) cachedDataDir = join(app.getPath('userData'), 'devtools')
  return cachedDataDir
}

export function tunnelLogDir(): string {
  return join(dataDir(), 'tunnels')
}

export function tunnelStateFile(): string {
  return join(dataDir(), 'tunnels.json')
}

export function launchersFile(): string {
  return join(dataDir(), 'launchers.json')
}

export function launcherLogDir(): string {
  return join(dataDir(), 'launcher_logs')
}

export function skillConsoleDir(): string {
  return join(dataDir(), 'skilljack-console')
}

export function skillConsoleConfigFile(): string {
  return join(skillConsoleDir(), 'config.json')
}

export function ensureDataDirs(): void {
  for (const dir of [dataDir(), tunnelLogDir(), launcherLogDir(), skillConsoleDir()]) {
    mkdirSync(dir, { recursive: true })
  }
}
