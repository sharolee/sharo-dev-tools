/**
 * services/parse.ts — 纯解析函数集合（无 Electron / IO 依赖，可单测）。
 * 对标 devtools services/process_scan.py 的解析逻辑，移植到 Windows 宿主场景。
 */

import type { HttpProbeInfo, ProcKind } from '@shared/types'

/** 把 '127.0.0.1:8899' / '[::]:3000' / '*:3000' 拆成 (host, port) */
export function splitHostPort(addr: string): { host: string; port: number | null } {
  const a = addr.trim()
  if (!a) return { host: '', port: null }
  const m = a.match(/^\[([^\]]+)\]:(\d+)$/)
  if (m) return { host: `[${m[1]}]`, port: Number(m[2]) }
  const idx = a.lastIndexOf(':')
  if (idx > -1) {
    const portS = a.slice(idx + 1)
    if (/^\d+$/.test(portS)) return { host: a.slice(0, idx), port: Number(portS) }
  }
  return { host: a, port: null }
}

/** 把通配地址归一化为可探测的回环地址 */
export function normHost(host: string): string {
  const h = host.trim().replace(/^\[|\]$/g, '')
  if (h === '' || h === '*' || h === '0.0.0.0' || h === '::' || h === '::1') return '127.0.0.1'
  return h
}

export interface NetstatRow {
  proto: 'tcp' | 'udp'
  address: string
  port: number
  pid: number
  state: string
}

/** 解析一行 netstat -ano 输出；非监听行返回 null */
export function parseNetstatLine(line: string): NetstatRow | null {
  const parts = line.trim().split(/\s+/)
  if (parts.length < 4) return null
  const protoRaw = parts[0].toUpperCase()
  if (protoRaw !== 'TCP' && protoRaw !== 'UDP') return null
  const local = parts[1]
  const { host, port } = splitHostPort(local)
  if (port === null) return null
  const state = protoRaw === 'TCP' ? (parts[3] ?? '') : ''
  const pidS = parts[parts.length - 1]
  if (!/^\d+$/.test(pidS)) return null
  if (protoRaw === 'TCP' && state !== 'LISTENING') return null
  return { proto: protoRaw.toLowerCase() as 'tcp' | 'udp', address: host, port, pid: Number(pidS), state }
}

/**
 * 解析 tasklist /FO CSV 的一块输出 → pid → 进程名。
 * CSV 字段可能含引号包裹的逗号（如 "foo, bar.exe"），需要逐字符状态机解析。
 */
export function parseTasklistCsv(text: string): Map<number, string> {
  const table = new Map<number, string>()
  let row: string[] = []
  let field = ''
  let inQuotes = false
  const pushField = (): void => {
    row.push(field)
    field = ''
  }
  const pushRow = (): void => {
    if (row.length >= 2 && /^\d+$/.test(row[1])) table.set(Number(row[1]), row[0])
    row = []
  }
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (inQuotes) {
      if (ch === '"') {
        // 引号内双引号转义（"" → "）；否则视为结束
        if (text[i + 1] === '"') {
          field += '"'
          i++
        } else {
          inQuotes = false
        }
      } else {
        field += ch
      }
    } else if (ch === '"') {
      inQuotes = true
    } else if (ch === ',') {
      pushField()
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++
      pushField()
      pushRow()
    } else {
      field += ch
    }
  }
  pushField()
  pushRow()
  return table
}

/** 根据进程名/命令行判断进程类型（对标 devtools classify） */
export function classify(procName: string | null | undefined, procCmd: string | null | undefined): ProcKind {
  const name = (procName ?? '').toLowerCase()
  const cmd = (procCmd ?? '').toLowerCase()
  const has = (...subs: string[]): boolean => subs.some((s) => name.includes(s) || cmd.includes(s))

  if (has('cloudflared')) return { type: 'cloudflared', label: 'Cloudflare 隧道', icon: '🌐' }
  if (has('docker', 'containerd', 'dockerd')) return { type: 'docker', label: 'Docker', icon: '🐳' }
  if (name.startsWith('python') || has('python', 'uvicorn', 'gunicorn', 'flask', 'fastapi', 'streamlit', 'django'))
    return { type: 'python', label: 'Python', icon: '🐍' }
  if (name.startsWith('node') || has('node', 'npm', 'vite', 'next', 'nuxt', 'tsx', 'bun', 'deno', 'pnpm', 'yarn'))
    return { type: 'node', label: 'Node.js', icon: '🟢' }
  if (name === 'nginx' || name === 'nginx.exe' || has('nginx')) return { type: 'nginx', label: 'Nginx', icon: '🚀' }
  if (name.startsWith('java') || has('java', 'spring', 'tomcat', 'jar')) return { type: 'java', label: 'Java', icon: '☕' }
  if (name.startsWith('go') || has('go run', 'gin', 'fiber')) return { type: 'go', label: 'Go', icon: '🔷' }
  if (name.startsWith('httpd') || name === 'apache2' || name === 'httpd.exe' || has('apache'))
    return { type: 'http', label: 'Apache', icon: '🛠️' }
  if (has('mariadbd', 'mysqld', 'mysql', 'postgres', 'postgresql', 'redis-server', 'mongod'))
    return { type: 'db', label: '数据库服务', icon: '🗄️' }
  return { type: 'other', label: procName || '未知进程', icon: '⚙️' }
}

/** 可安全终止的进程类型（用户级开发进程） */
export const SAFE_KILL_TYPES: ReadonlySet<string> = new Set(['python', 'node', 'cloudflared'])

/** 明确不可终止的系统/关键进程名（即使属于 SAFE_KILL_TYPES 也拦截） */
export const BLOCKED_KILL_PROC: ReadonlySet<string> = new Set([
  'systemd',
  'systemd-resolve',
  'systemd-network',
  'systemd-timesyncd',
  'init',
  'kthreadd',
  'dbus-daemon',
  'containerd',
  'dockerd',
  'wininit.exe',
  'winlogon.exe',
  'csrss.exe',
  'services.exe',
  'lsass.exe',
  'smss.exe',
  'svchost.exe',
  'explorer.exe',
  'system'
])

/** 是否可安全终止（真实 PID + 安全类型 + 不在拦截名单） */
export function isKillable(pid: number | null, procName: string | null | undefined, kind: ProcKind): boolean {
  if (!pid || pid <= 0) return false
  if (!SAFE_KILL_TYPES.has(kind.type)) return false
  const name = (procName ?? '').trim().toLowerCase()
  if (BLOCKED_KILL_PROC.has(name)) return false
  if (name.startsWith('systemd') || name === 'init' || name === 'kthreadd') return false
  return true
}

export const TRYCLOUDFLARE_RE = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/i

/** 从文本中提取 trycloudflare 公网 URL */
export function extractTrycloudflareUrl(text: string): string | null {
  const m = TRYCLOUDFLARE_RE.exec(text)
  return m ? m[0] : null
}

/** 从 cloudflared 命令行中解析 --url 目标 */
export function parseCfTarget(cmdline: string): string | null {
  const parts = cmdline.trim().split(/\s+/)
  for (let i = 0; i < parts.length; i++) {
    if (parts[i] === '--url' && i + 1 < parts.length) return parts[i + 1]
    if (parts[i].startsWith('--url=')) return parts[i].slice('--url='.length)
  }
  return null
}

/** 校验隧道目标（http/https + 主机名 + 端口） */
export function validateTunnelTarget(target: string): { ok: boolean; message: string } {
  const t = (target ?? '').trim()
  if (!t) return { ok: false, message: '目标地址不能为空' }
  let parsed: URL
  try {
    parsed = new URL(t)
  } catch {
    return { ok: false, message: `目标地址无法解析：${t}` }
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, message: `仅支持 http/https 协议，收到：${parsed.protocol.replace(':', '') || '(空)'}` }
  }
  if (!parsed.hostname) return { ok: false, message: `目标地址缺少主机名：${t}` }
  if (!parsed.port) return { ok: false, message: `目标地址缺少端口号：${t}` }
  return { ok: true, message: '' }
}

const TITLE_RE = /<title[^>]*>(.*?)<\/title>/is

export function emptyProbeInfo(): HttpProbeInfo {
  return { isHttp: false, status: null, server: null, contentType: null, title: null, size: null, url: null, error: null }
}

/** 从 HTML 正文中提取 <title>（最多 120 字符） */
export function extractTitle(html: string): string | null {
  const m = TITLE_RE.exec(html)
  if (!m) return null
  return m[1].replace(/\s+/g, ' ').trim().slice(0, 120) || null
}

/** 从 Windows 完整命令行中提取脚本/模块提示（跳过引号内的 exe 路径与选项） */
export function hintFromWindowsCmdline(cmdlineRaw: string): string {
  // 第一个 token 是带引号的 exe 路径；剥离后再取后续参数
  let rest = ''
  if (cmdlineRaw.startsWith('"')) {
    const end = cmdlineRaw.indexOf('"', 1)
    rest = end > -1 ? cmdlineRaw.slice(end + 1).trim() : ''
  } else {
    const firstSpace = cmdlineRaw.indexOf(' ')
    rest = firstSpace > -1 ? cmdlineRaw.slice(firstSpace + 1).trim() : ''
  }
  const tokens = rest.split(/\s+/).filter(Boolean)
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i]
    if (tok.startsWith('-')) {
      if ((tok === '-m' || tok === '--module') && i + 1 < tokens.length) return tokens[i + 1]
      continue
    }
    // 去掉引号后取文件名部分
    const bare = tok.replace(/"/g, '')
    const name = bare.split(/[\\/]/).pop() ?? bare
    return name
  }
  return ''
}
