/**
 * services/process-scan.ts — Windows 宿主监听端口采集 + HTTP 探测 + 分类 + 安全终止。
 * 对标 devtools services/process_scan.py 的 Windows 侧实现：
 * netstat -ano + tasklist /FO CSV → 分类 → 并发 HTTP 探测；命令行按需通过 PowerShell CIM 采集。
 */

import http from 'node:http'
import type { HttpProbeInfo, Listener, OpResult, WindowsProcInfo } from '@shared/types'
import { CMD_TIMEOUT_MS, HTTP_PROBE_CONCURRENCY, HTTP_PROBE_MAX_BYTES, HTTP_PROBE_TIMEOUT_MS } from '../config'
import { runCmd } from './cmd'
import {
  classify,
  emptyProbeInfo,
  extractTitle,
  isKillable,
  normHost,
  parseNetstatLine,
  parseTasklistCsv
} from './parse'

/** 并发执行（有界池），用于 HTTP 探测 */
async function mapPool<T>(items: readonly T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let index = 0
  const worker = async (): Promise<void> => {
    while (index < items.length) {
      const item = items[index++]
      await fn(item)
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => worker()))
}

/** 探测 (host, port) 是否为 HTTP 服务（对标 devtools probe_http） */
function probeHttp(host: string, port: number, timeoutMs = HTTP_PROBE_TIMEOUT_MS): Promise<HttpProbeInfo> {
  return new Promise((resolve) => {
    const info = emptyProbeInfo()
    let settled = false
    const finish = (): void => {
      if (settled) return
      settled = true
      resolve(info)
    }

    let req: http.ClientRequest
    try {
      req = http.get(
        {
          hostname: host,
          port,
          path: '/',
          method: 'GET',
          agent: false,
          timeout: timeoutMs,
          headers: {
            'User-Agent': 'SharoDevTools-Probe/1.0',
            Accept: 'text/html,application/json,*/*'
          }
        },
        (res) => {
          info.status = res.statusCode ?? null
          info.server = headerString(res.headers['server'])
          info.contentType = headerString(res.headers['content-type'])
          const chunks: Buffer[] = []
          let collected = 0
          res.on('data', (chunk: Buffer) => {
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))
            if (collected < HTTP_PROBE_MAX_BYTES) {
              const slice = buf.subarray(0, HTTP_PROBE_MAX_BYTES - collected)
              chunks.push(slice)
              collected += slice.length
            }
          })
          res.on('error', (error) => {
            info.error = error.message
          })
          res.on('end', () => {
            const body = Buffer.concat(chunks)
            info.size = collected
            const ct = (info.contentType ?? '').toLowerCase()
            if (ct.includes('html') || body.subarray(0, 200).toString('utf8').trimStart().startsWith('<')) {
              info.title = extractTitle(body.toString('utf8'))
            }
            // 4xx/5xx 也是 HTTP 服务
            info.isHttp = info.status !== null
            info.url = info.isHttp ? `http://${host}:${port}/` : null
            finish()
          })
        }
      )
    } catch (error) {
      info.error = error instanceof Error ? error.message : String(error)
      finish()
      return
    }

    req.on('timeout', () => {
      req.destroy()
      info.error = '探测超时'
      finish()
    })
    req.on('error', (error) => {
      info.error = error.message
      finish()
    })
  })
}

function headerString(value: string | string[] | undefined): string | null {
  if (Array.isArray(value)) return value[0] ?? null
  return value ?? null
}

/** 全量扫描：netstat + tasklist 并行采集 → 分类 → 并发 HTTP 探测 */
export async function scanListeners(): Promise<Listener[]> {
  const [netstat, tasklist] = await Promise.all([
    Promise.resolve(runCmd(['netstat', '-ano'], CMD_TIMEOUT_MS)),
    Promise.resolve(runCmd(['tasklist', '/FO', 'CSV'], CMD_TIMEOUT_MS))
  ])
  if (netstat.code !== 0) throw new Error(`netstat 执行失败（rc=${netstat.code}）：${netstat.out.slice(0, 200)}`)

  const nameTable = tasklist.code === 0 ? parseTasklistCsv(tasklist.out) : new Map<number, string>()

  const seen = new Set<string>()
  const listeners: Listener[] = []
  for (const line of netstat.out.split(/\r?\n/)) {
    const row = parseNetstatLine(line)
    if (!row) continue
    const key = `windows:${row.proto}:${row.address}:${row.port}:${row.pid}`
    if (seen.has(key)) continue
    seen.add(key)
    const procName = nameTable.get(row.pid) ?? null
    const kind = classify(procName, null)
    listeners.push({
      port: row.port,
      proto: row.proto,
      address: row.address,
      pid: row.pid,
      procName,
      procCmd: null,
      http: null,
      kind,
      origin: 'windows',
      killable: isKillable(row.pid, procName, kind),
      key
    })
  }

  const tcpListeners = listeners.filter((ln) => ln.proto === 'tcp')
  await mapPool(tcpListeners, HTTP_PROBE_CONCURRENCY, async (ln) => {
    ln.http = await probeHttp(normHost(ln.address), ln.port)
  })

  return listeners
}

const procInfoCache = new Map<number, WindowsProcInfo | null>()

/** 按需采集 Windows 进程命令行 + 可执行路径（PowerShell CIM，按 PID 缓存） */
export async function getWindowsProcInfo(pid: number): Promise<WindowsProcInfo | null> {
  if (!pid || pid <= 0) return null
  if (procInfoCache.has(pid)) return procInfoCache.get(pid) ?? null

  const separator = '|||SHARO_SEP|||'
  const script =
    "$ErrorActionPreference='SilentlyContinue';" +
    `$p = Get-CimInstance Win32_Process -Filter "ProcessId=${pid}";` +
    `if ($p) { $p.CommandLine; '${separator}'; $p.ExecutablePath }`
  const { out, code } = await Promise.resolve(
    runCmd(['powershell.exe', '-NoProfile', '-NonInteractive', '-Command', script], 25_000, 'utf8')
  )
  let info: WindowsProcInfo | null = null
  if (code === 0 && out.trim()) {
    const [cmdline = '', rawExe = ''] = out.split(separator)
    const commandLine = cmdline.trim()
    const exePath = rawExe.trim()
    if (commandLine) {
      // Windows 无可靠 cwd 来源：以 exe 目录近似（保存启动命令时用户可改）
      const bs = exePath.lastIndexOf('\\')
      const cwd = bs > -1 ? exePath.slice(0, bs) : ''
      info = { commandLine, exePath, cwd }
    }
  }
  procInfoCache.set(pid, info)
  return info
}

/** 进程存活探测（Node 在 Windows 上 signal=0 仅查询，不终止） */
export function isPidAlive(pid: number | null | undefined): boolean {
  if (!pid || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    // EPERM = 进程存在但无权限查询；其他情况视为已退出
    return code === 'EPERM'
  }
}

/** 安全终止进程以释放端口（任务类型检查 + 拦截名单 + taskkill） */
export async function killProcess(pid: number, procName: string | null): Promise<OpResult> {
  if (!pid || pid <= 0) return { ok: false, message: '无有效 PID，无法终止' }
  const kind = classify(procName, null)
  if (!isKillable(pid, procName, kind)) {
    return { ok: false, message: '该进程不属于可安全终止类型（或属于系统关键进程），已拦截' }
  }
  const { out, code } = await Promise.resolve(runCmd(['taskkill', '/PID', String(pid), '/T', '/F'], 20_000))
  if (code === 0) return { ok: true, message: out.trim() || `已终止进程 ${pid}` }
  if (/not found|不存在|没有找到/i.test(out)) return { ok: true, message: `进程 ${pid} 已不存在` }
  return { ok: false, message: out.trim() || `taskkill 失败（rc=${code}）` }
}
