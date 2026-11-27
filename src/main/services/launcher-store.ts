/**
 * services/launcher-store.ts — 启动命令保存 / 去重 / 一键后台运行。
 * 对标 devtools services/launcher_store.py 的 Windows 侧实现：
 * launchers.json 持久化、(origin+cmdline) 指纹去重、日志落 launcher_logs/、PID 存活追踪。
 */

import { spawn } from 'child_process'
import { randomUUID } from 'crypto'
import { appendFileSync, closeSync, existsSync, openSync } from 'fs'
import { join } from 'path'
import type { Launcher, Listener, OpResult, SaveLauncherRequest, WindowsProcInfo } from '@shared/types'
import { ensureDataDirs, launcherLogDir, launchersFile } from '../config'
import { readJson, writeJsonAtomic } from './json-store'
import { hintFromWindowsCmdline } from './parse'
import { isPidAlive } from './process-scan'

/** 与 SAFE_KILL_TYPES 对齐：可保存启动命令的进程类型 */
const SAVABLE_TYPES: ReadonlySet<string> = new Set(['python', 'node', 'cloudflared'])

function now(): string {
  return new Date().toLocaleString('zh-CN', { hour12: false })
}

export function loadLaunchers(): Launcher[] {
  const data = readJson<unknown[]>(launchersFile(), [])
  if (!Array.isArray(data)) return []
  return data.filter((item): item is Launcher => {
    if (!item || typeof item !== 'object') return false
    const row = item as Partial<Launcher>
    return typeof row.id === 'string' && typeof row.cmdlineRaw === 'string'
  })
}

export function saveLaunchers(items: Launcher[]): void {
  ensureDataDirs()
  writeJsonAtomic(launchersFile(), items)
}

/** 去重指纹：Windows 侧以完整命令行标识一条启动命令 */
export function launcherFingerprint(item: Launcher): string {
  return `windows|${(item.cmdlineRaw ?? '').trim()}`
}

export function addLauncher(item: Launcher): { ok: boolean; message: string; duplicate: boolean } {
  const items = loadLaunchers()
  const fp = launcherFingerprint(item)
  const existing = items.find((row) => launcherFingerprint(row) === fp)
  if (existing) return { ok: true, message: `已存在相同启动命令：${existing.name}`, duplicate: true }
  items.push(item)
  saveLaunchers(items)
  return { ok: true, message: `已保存：${item.name}`, duplicate: false }
}

export function removeLauncher(id: string): boolean {
  const items = loadLaunchers()
  const kept = items.filter((item) => item.id !== id)
  if (kept.length === items.length) return false
  saveLaunchers(kept)
  return true
}

function updateLauncher(item: Launcher): void {
  const items = loadLaunchers()
  const index = items.findIndex((row) => row.id === item.id)
  if (index > -1) {
    items[index] = item
    saveLaunchers(items)
  }
}

/** 从扫描条目 + 按需采集的进程信息构造 Launcher */
export function makeLauncherFromListener(
  listener: Listener,
  request: SaveLauncherRequest,
  procInfo: WindowsProcInfo | null
): { ok: boolean; message: string; launcher?: Launcher } {
  if (!SAVABLE_TYPES.has(listener.kind.type)) {
    return { ok: false, message: '该进程类型不支持保存启动命令（仅 Python / Node.js / Cloudflare）' }
  }
  if (!procInfo || !procInfo.commandLine) {
    return { ok: false, message: '未能获取进程命令行（PowerShell CIM 查询失败），暂不可保存' }
  }

  const hint = hintFromWindowsCmdline(procInfo.commandLine)
  const autoName = `${listener.kind.label} :${listener.port}${hint ? ` ${hint}` : ''}`
  const launcher: Launcher = {
    id: randomUUID(),
    name: request.name.trim() || autoName,
    type: listener.kind.type,
    origin: 'windows',
    port: listener.port,
    proto: listener.proto,
    cwd: request.cwd.trim() || procInfo.cwd,
    command: null,
    cmdlineRaw: procInfo.commandLine,
    exePath: procInfo.exePath || null,
    sourcePid: listener.pid,
    addedAt: now(),
    runningPid: null,
    note: ''
  }
  return { ok: true, message: 'ok', launcher }
}

/** 最近一次启动的进程是否仍存活 */
export function isLauncherRunning(item: Launcher): boolean {
  return isPidAlive(item.runningPid)
}

/**
 * 后台启动一条已保存命令。
 * 与 devtools 的 `cmd /c start` 不同：Electron 侧直接 spawn（shell 解析命令行），
 * 可以拿到真实 PID 做存活追踪，并把输出写进日志。
 */
export async function runLauncher(item: Launcher): Promise<OpResult> {
  if (!item.cmdlineRaw) return { ok: false, message: '该条目缺少 Windows 命令行' }
  if (item.cwd && !existsSync(item.cwd)) return { ok: false, message: `工作目录不存在：${item.cwd}` }

  ensureDataDirs()
  const logFile = join(launcherLogDir(), `${item.id}.log`)
  let fd: number
  try {
    fd = openSync(logFile, 'a')
    appendFileSync(fd, `\n===== ${now()} 启动 ${item.name} =====\n`, 'utf-8')
  } catch (error) {
    return { ok: false, message: `无法写日志：${String(error)}` }
  }

  const child = spawn(item.cmdlineRaw, {
    shell: true,
    cwd: item.cwd || undefined,
    detached: true,
    windowsHide: true,
    stdio: ['ignore', fd, fd]
  })
  let spawnError = ''
  child.on('error', (error) => {
    spawnError = error.message
  })
  child.unref()
  closeSync(fd)

  if (spawnError) return { ok: false, message: `启动失败：${spawnError}` }
  item.runningPid = child.pid ?? null
  updateLauncher(item)
  return {
    ok: true,
    message: `已启动：${item.name}${item.runningPid ? `（PID ${item.runningPid}）` : ''}，日志 ${logFile}`
  }
}
