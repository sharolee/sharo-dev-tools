/**
 * logger.ts — 主进程日志（落 dataDir/main.log）。
 * Windows 打包版 electron.exe 无控制台输出，崩溃与 IPC 失败只能靠这些日志诊断（沿用 ssm 的做法）。
 */

import { appendFileSync, mkdirSync } from 'fs'
import { join } from 'path'

type Level = 'info' | 'warn' | 'error'

let logFile: string | null = null

export function initLogger(baseDir: string): void {
  try {
    mkdirSync(baseDir, { recursive: true })
    logFile = join(baseDir, 'main.log')
  } catch (error) {
    console.error('[logger] init failed:', error)
  }
}

export function appendLog(level: Level, message: string): void {
  const line = `[${new Date().toISOString()}] [${level}] ${message}\n`
  if (logFile) {
    try {
      appendFileSync(logFile, line, 'utf-8')
    } catch {
      // 日志写失败时退化到控制台，不能让日志本身拖垮主流程
      console.error(line.trim())
    }
  } else {
    console.error(line.trim())
  }
}
