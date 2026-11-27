/**
 * services/cloudflared.ts — Cloudflare 快速通道（trycloudflare.com）管理器。
 * 对标 devtools services/cloudflared.py：定位二进制、发现运行中的隧道、
 * 创建（解析公网 URL）、停止、登记表持久化与对账。
 */

import { spawn } from 'child_process'
import { existsSync, mkdirSync, readFileSync } from 'fs'
import { homedir } from 'os'
import { join } from 'path'
import type { CloudflaredStatus, CreateTunnelRequest, OpResult, TunnelEntry } from '@shared/types'
import { CMD_TIMEOUT_MS, TUNNEL_URL_WAIT_MS, ensureDataDirs, tunnelLogDir, tunnelStateFile } from '../config'
import { runCmd } from './cmd'
import { extractTrycloudflareUrl, parseCfTarget, validateTunnelTarget } from './parse'
import { isPidAlive } from './process-scan'
import { readJson, writeJsonAtomic } from './json-store'

let binaryCache: string | null | undefined

/** 定位 cloudflared.exe：CLOUDFLARED 环境变量 → 常见安装路径 → PATH */
export async function findBinary(): Promise<string | null> {
  if (binaryCache !== undefined) return binaryCache
  const candidates = [
    process.env.CLOUDFLARED ?? '',
    join(homedir(), '.cloudflared', 'cloudflared.exe'),
    'C:\\Program Files\\Cloudflare\\cloudflared.exe',
    'C:\\Program Files (x86)\\Cloudflare\\cloudflared.exe'
  ].filter(Boolean)
  for (const path of candidates) {
    if (existsSync(path)) {
      binaryCache = path
      return path
    }
  }
  const { out, code } = await Promise.resolve(runCmd(['where.exe', 'cloudflared'], 10_000))
  const hit = code === 0 ? out.split(/\r?\n/).find((line) => line.trim().endsWith('.exe')) : undefined
  binaryCache = hit?.trim() || null
  return binaryCache
}

/** 查询 cloudflared 版本 */
export async function binaryVersion(): Promise<string | null> {
  const binary = await findBinary()
  if (!binary) return null
  const { out, code } = await Promise.resolve(runCmd([binary, '--version'], 8_000))
  return code === 0 ? out.trim() || null : null
}

export async function getStatus(): Promise<CloudflaredStatus> {
  return { binary: await findBinary(), version: await binaryVersion() }
}

/** 登记表（tunnels.json）读写 */
function loadState(): { tunnels: TunnelEntry[] } {
  const state = readJson<{ tunnels?: TunnelEntry[] }>(tunnelStateFile(), {})
  return { tunnels: Array.isArray(state.tunnels) ? state.tunnels : [] }
}

function saveState(state: { tunnels: TunnelEntry[] }): void {
  ensureDataDirs()
  writeJsonAtomic(tunnelStateFile(), state)
}

function readLogLimited(path: string, limit = 512 * 1024): string {
  try {
    return readFileSync(path).subarray(0, limit).toString('utf8')
  } catch {
    return ''
  }
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/** 通过 PowerShell CIM 发现当前运行中的 cloudflared 隧道进程 */
async function discoverWindows(): Promise<TunnelEntry[]> {
  const script =
    'Get-CimInstance Win32_Process -Filter "name=\'cloudflared.exe\'" ' +
    '| Select-Object ProcessId,CommandLine,CreationDate | ConvertTo-Json -Compress'
  const { out, code } = await Promise.resolve(runCmd(['powershell.exe', '-NoProfile', '-NonInteractive', '-Command', script], 15_000, 'utf8'))
  if (code !== 0 || !out.trim()) return []
  let data: unknown
  try {
    data = JSON.parse(out)
  } catch {
    return []
  }
  const items = Array.isArray(data) ? data : [data]
  const tunnels: TunnelEntry[] = []
  for (const item of items) {
    const row = item as { ProcessId?: number; CommandLine?: string; CreationDate?: string }
    const target = parseCfTarget(String(row.CommandLine ?? ''))
    const pid = Number(row.ProcessId ?? 0)
    if (!target || !pid) continue
    tunnels.push({
      pid,
      target,
      url: null,
      logPath: null,
      origin: 'windows',
      started: String(row.CreationDate ?? ''),
      name: null
    })
  }
  return tunnels
}

/** 发现运行中的隧道，并与登记表合并（名称、URL、日志路径） */
export async function discoverTunnels(): Promise<TunnelEntry[]> {
  const discovered = await discoverWindows()
  const stateByPid = new Map(loadState().tunnels.map((t) => [t.pid, t]))
  return discovered.map((t) => {
    const meta = stateByPid.get(t.pid)
    if (!meta) return t
    return {
      ...t,
      name: meta.name ?? t.name,
      url: t.url ?? meta.url,
      logPath: t.logPath ?? meta.logPath
    }
  })
}

function removeStateEntry(pid: number): void {
  const state = loadState()
  state.tunnels = state.tunnels.filter((t) => t.pid !== pid)
  saveState(state)
}

/** 创建一条快速通道：启动 cloudflared → 轮询日志捕获公网 URL → 写登记表 */
export async function startTunnel(request: CreateTunnelRequest): Promise<OpResult & { tunnel?: TunnelEntry }> {
  const check = validateTunnelTarget(request.target)
  if (!check.ok) return { ok: false, message: check.message }
  const binary = await findBinary()
  if (!binary) {
    return { ok: false, message: '未找到 cloudflared.exe。请安装并加入 PATH，或设置 CLOUDFLARED 环境变量指向二进制。' }
  }

  ensureDataDirs()
  mkdirSync(tunnelLogDir(), { recursive: true })
  const logPath = join(tunnelLogDir(), `tunnel_${Date.now()}.log`)
  const child = spawn(binary, ['tunnel', '--url', request.target, '--no-autoupdate', '--logfile', logPath], {
    detached: true,
    windowsHide: true,
    stdio: 'ignore'
  })
  let spawnError = ''
  child.on('error', (error) => {
    spawnError = error.message
  })
  child.unref()

  const deadline = Date.now() + TUNNEL_URL_WAIT_MS
  let url: string | null = null
  while (Date.now() < deadline) {
    if (spawnError) return { ok: false, message: `启动 cloudflared 失败：${spawnError}` }
    if (child.exitCode !== null || child.signalCode !== null) {
      return { ok: false, message: `cloudflared 进程提前退出（code=${child.exitCode}），请查看日志：${logPath}` }
    }
    url = extractTrycloudflareUrl(readLogLimited(logPath))
    if (url) break
    await sleep(500)
  }

  const tunnel: TunnelEntry = {
    pid: child.pid ?? 0,
    target: request.target,
    url,
    logPath,
    origin: 'windows',
    started: new Date().toLocaleString('zh-CN', { hour12: false }),
    name: request.name.trim() || null
  }
  const state = loadState()
  state.tunnels = state.tunnels.filter((t) => t.pid !== tunnel.pid)
  state.tunnels.push(tunnel)
  saveState(state)

  if (!url) {
    return { ok: false, message: `通道已启动但未在 25 秒内获取到公网 URL，日志：${logPath}`, tunnel }
  }
  return { ok: true, message: `通道已创建：${url}`, tunnel }
}

/** 停止指定隧道进程 */
export async function stopTunnel(pid: number): Promise<OpResult> {
  if (!pid || pid <= 0) return { ok: false, message: '无效的进程 PID' }
  if (!isPidAlive(pid)) {
    removeStateEntry(pid)
    return { ok: true, message: '进程已不在运行（已清理登记表）' }
  }
  const { out, code } = await Promise.resolve(runCmd(['taskkill', '/PID', String(pid), '/T', '/F'], CMD_TIMEOUT_MS))
  removeStateEntry(pid)
  if (code === 0) return { ok: true, message: `已停止隧道进程 ${pid}` }
  if (/not found|不存在|没有找到/i.test(out)) return { ok: true, message: `进程 ${pid} 已不存在` }
  return { ok: false, message: out.trim() || `taskkill 失败（rc=${code}）` }
}

/** 停止全部隧道，返回 (成功数, 失败数) */
export async function stopAllTunnels(): Promise<{ ok: number; fail: number }> {
  const tunnels = await discoverTunnels()
  let ok = 0
  let fail = 0
  for (const t of tunnels) {
    const result = await stopTunnel(t.pid)
    if (result.ok) ok++
    else fail++
  }
  return { ok, fail }
}

/** 清理登记表中已不存在的进程（启动时调用） */
export async function cleanupStaleState(): Promise<void> {
  const state = loadState()
  const keep = state.tunnels.filter((t) => isPidAlive(t.pid))
  if (keep.length !== state.tunnels.length) {
    state.tunnels = keep
    saveState(state)
  }
}
