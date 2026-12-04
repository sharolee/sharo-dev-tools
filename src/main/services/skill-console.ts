/**
 * services/skill-console.ts — 技能领域控制台主进程服务（对标 skilljack admin/core.ts）。
 *
 * 职责：扫描技能库、解析 SKILL.md 前置、组装领域映射状态、校验并原子写回
 * domains.json、列出/读取技能文件用于预览、持久化控制台路径配置。
 *
 * 整段逻辑只触碰文件系统，不涉及 HTTP。与 skilljack 的 scanSkills / computeState /
 * validateDomainMap / writeDomainMap 保持一致，使控制台展示与服务端路由一致。
 * 所有路径均由配置驱动，不在代码里硬编码机器特定路径。
 */

import * as fs from 'fs'
import * as path from 'path'
import type {
  AdminConfig,
  AdminPersistedPaths,
  AdminState,
  AdminStats,
  DomainDefinition,
  DomainMap,
  SkillFileContent,
  SkillFileEntry,
  SkillRecord,
  ValidationResult,
} from '@shared/types'

// ---------------------------------------------------------------------------
// 常量
// ---------------------------------------------------------------------------

const FRONTMATTER_RE = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/
const MAX_WALK_DEPTH = 12
/** 预览窗格最大读取字节数（超限只标记，不抛异常） */
export const MAX_PREVIEW_BYTES = 1024 * 1024

/** 二进制扩展名，不值得以文本渲染 */
const BINARY_EXTENSIONS = new Set([
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'ico', 'avif', 'tif', 'tiff',
  'pdf', 'zip', 'gz', 'tgz', 'bz2', 'xz', '7z', 'rar', 'jar', 'whl', 'egg',
  'exe', 'dll', 'so', 'dylib', 'bin', 'wasm', 'class', 'o', 'a', 'lib',
  'mp3', 'wav', 'ogg', 'flac', 'mp4', 'mov', 'avi', 'mkv', 'webm',
  'woff', 'woff2', 'ttf', 'otf', 'eot', 'psd', 'sketch', 'sqlite', 'db',
])

// ---------------------------------------------------------------------------
// 极简 YAML 前置解析器（skilljack 前置仅为 key: value 标量与一级数组）
// ---------------------------------------------------------------------------

function parseScalar(text: string): unknown {
  const t = text.trim()
  if (t.startsWith('"') && t.endsWith('"') && t.length >= 2) return t.slice(1, -1)
  if (t.startsWith("'") && t.endsWith("'") && t.length >= 2) return t.slice(1, -1)
  const lower = t.toLowerCase()
  if (lower === 'true') return true
  if (lower === 'false') return false
  if (lower === 'null' || lower === '~') return null
  const n = Number(t)
  if (!Number.isNaN(n) && t !== '') return n
  return t
}

function parseSimpleYaml(text: string): Record<string, unknown> {
  const result: Record<string, unknown> = {}
  const lines = text.split(/\r?\n/)
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    const m = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/)
    if (!m) { i += 1; continue }
    const key = m[1]
    const rest = m[2]
    // flow 数组：key: [a, b]
    const flow = rest.match(/^\[([^\]]*)\]\s*$/)
    if (flow) {
      result[key] = flow[1].split(',').map((s) => s.trim()).filter(Boolean)
      i += 1
      continue
    }
    // block 数组：key: 空行后跟 "- item"（缩进）
    if (rest.trim() === '') {
      const arr: string[] = []
      let j = i + 1
      while (j < lines.length) {
        const am = lines[j].match(/^\s*-\s+(.*)$/)
        if (!am) break
        arr.push(am[1].trim())
        j += 1
      }
      result[key] = arr
      i = j
      continue
    }
    result[key] = parseScalar(rest)
    i += 1
  }
  return result
}

function parseFrontmatter(content: string): { metadata: Record<string, unknown>; body: string } {
  if (!content.startsWith('---')) {
    throw new Error('SKILL.md 必须以 YAML 前置（---）开头')
  }
  const match = content.match(FRONTMATTER_RE)
  if (!match) throw new Error('SKILL.md 前置未被 --- 正确闭合')
  const metadata = parseSimpleYaml(match[1])
  if (typeof metadata !== 'object' || metadata === null || Array.isArray(metadata)) {
    throw new Error('SKILL.md 前置必须是 YAML 映射')
  }
  return { metadata: metadata as Record<string, unknown>, body: content.slice(match[0].length).trim() }
}

// ---------------------------------------------------------------------------
// 技能发现（与 skilljack src/skill-discovery.ts 规则一致）
// ---------------------------------------------------------------------------

function findSkillMd(dir: string): string | null {
  for (const name of ['SKILL.md', 'skill.md']) {
    const candidate = path.join(dir, name)
    try {
      if (fs.statSync(candidate).isFile()) return candidate
    } catch {
      /* not present */
    }
  }
  return null
}

function summarizeFiles(dir: string): { fileCount: number; totalBytes: number; topDirs: string[] } {
  let fileCount = 0
  let totalBytes = 0
  const topDirs = new Set<string>()

  const walk = (current: string, depth: number, isTop: boolean): void => {
    if (depth > MAX_WALK_DEPTH) return
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(current, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.name === 'node_modules') continue
      if (isTop && entry.isDirectory()) topDirs.add(entry.name)
      const full = path.join(current, entry.name)
      if (entry.isDirectory()) {
        walk(full, depth + 1, false)
      } else if (entry.isFile()) {
        fileCount += 1
        try {
          totalBytes += fs.statSync(full).size
        } catch {
          /* file vanished mid-walk */
        }
      }
    }
  }

  walk(dir, 0, true)
  return { fileCount, totalBytes, topDirs: [...topDirs].sort() }
}

function blankRecord(dirName: string, isLink: boolean, issue: string): SkillRecord {
  return {
    dirName,
    name: '',
    description: '',
    skillPath: '',
    frontmatter: {},
    content: '',
    fileCount: 0,
    totalBytes: 0,
    topDirs: [],
    isLink,
    valid: false,
    issue,
    modelInvocable: false,
    domain: null,
    domainSource: null,
  }
}

/** 前置字段中可给技能打一个或多个领域标签的键。 */
function frontmatterDomains(skill: SkillRecord): string[] {
  const raw = skill.frontmatter['domain'] ?? skill.frontmatter['domains']
  const values = typeof raw === 'string' ? [raw] : Array.isArray(raw) ? raw : []
  return values.filter((v): v is string => typeof v === 'string' && v.trim() !== '').map((v) => v.trim().toLowerCase())
}

/**
 * 扫描技能库根目录。规则与服务端一致：只扫描直接子目录，要求 SKILL.md
 *（或 skill.md），并要求前置含非空 name 与 description。符号链接列出但标记
 *为跳过，方便 UI 曝光而非静默隐藏。
 */
export function scanSkills(skillsDir: string): SkillRecord[] {
  if (!skillsDir || !fs.existsSync(skillsDir)) return []

  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(skillsDir, { withFileTypes: true })
  } catch {
    return []
  }

  const records: SkillRecord[] = []
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue

    if (entry.isSymbolicLink()) {
      records.push(blankRecord(entry.name, true, '符号链接 / junction：服务端发现时会跳过'))
      continue
    }
    if (!entry.isDirectory()) continue

    const skillDir = path.join(skillsDir, entry.name)
    const skillMd = findSkillMd(skillDir)
    if (!skillMd) {
      records.push(blankRecord(entry.name, false, '缺少 SKILL.md / skill.md'))
      continue
    }

    let content: string
    try {
      content = fs.readFileSync(skillMd, 'utf-8')
    } catch (error) {
      records.push(blankRecord(entry.name, false, `读取失败：${String(error)}`))
      continue
    }

    let metadata: Record<string, unknown>
    try {
      metadata = parseFrontmatter(content).metadata
    } catch (error) {
      records.push(blankRecord(entry.name, false, error instanceof Error ? error.message : String(error)))
      continue
    }

    const name = typeof metadata.name === 'string' ? metadata.name.trim() : ''
    const description = typeof metadata.description === 'string' ? metadata.description.trim() : ''
    if (!name || !description) {
      records.push(blankRecord(entry.name, false, 'frontmatter 缺少 name 或 description'))
      continue
    }

    const summary = summarizeFiles(skillDir)
    records.push({
      dirName: entry.name,
      name,
      description,
      skillPath: skillMd,
      frontmatter: metadata,
      content,
      fileCount: summary.fileCount,
      totalBytes: summary.totalBytes,
      topDirs: summary.topDirs,
      isLink: false,
      valid: true,
      modelInvocable: metadata['disable-model-invocation'] !== true,
      domain: null,
      domainSource: null,
    })
  }

  return records.sort((a, b) => a.dirName.localeCompare(b.dirName))
}

// ---------------------------------------------------------------------------
// 技能文件（详情页：SKILL.md 自带，附件 lazy 加载）
// ---------------------------------------------------------------------------

function isWithin(base: string, target: string): boolean {
  const rel = path.relative(base, target)
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel)
}

/** 解析 <skillsDir>/<dirName>，拒绝越界。 */
function resolveSkillDir(skillsDir: string, dirName: string): string {
  if (!skillsDir) throw new Error('尚未配置技能库目录')
  const root = path.resolve(skillsDir)
  const trimmed = (dirName ?? '').trim()
  if (!trimmed || trimmed === '.' || trimmed === '..' || /[\\/]/.test(trimmed)) {
    throw new Error(`非法的技能目录名：${dirName || '(空)'}`)
  }
  const dir = path.resolve(root, trimmed)
  if (!isWithin(root, dir)) throw new Error(`技能目录超出了技能库范围：${trimmed}`)
  let stat: fs.Stats
  try {
    stat = fs.statSync(dir)
  } catch {
    throw new Error(`技能目录不存在：${trimmed}`)
  }
  if (!stat.isDirectory()) throw new Error(`不是目录：${trimmed}`)
  return dir
}

/**
 * 列出技能目录下全部文件（递归，隐藏文件与 node_modules 跳过）。路径排序稳定。
 */
export function listSkillFiles(skillsDir: string, dirName: string): SkillFileEntry[] {
  const dir = resolveSkillDir(skillsDir, dirName)
  const files: SkillFileEntry[] = []

  const walk = (current: string, depth: number): void => {
    if (depth > MAX_WALK_DEPTH) return
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(current, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.name === 'node_modules') continue
      const full = path.join(current, entry.name)
      if (entry.isDirectory()) {
        walk(full, depth + 1)
        continue
      }
      if (!entry.isFile()) continue
      const rel = path.relative(dir, full).split(path.sep).join('/')
      let size = 0
      try {
        size = fs.statSync(full).size
      } catch {
        /* file vanished mid-walk */
      }
      files.push({
        path: rel,
        name: entry.name,
        group: rel.includes('/') ? rel.slice(0, rel.indexOf('/')) : '',
        size,
      })
    }
  }

  walk(dir, 0)
  // 代码单元顺序（非 localeCompare），跨机器稳定，且把根目录 SKILL.md 排在前面
  return files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
}

/**
 * 读取技能目录下单一文件作预览。越界、目录、二进制、超限均不抛，而是标记。
 */
export function readSkillFile(skillsDir: string, dirName: string, relPath: string): SkillFileContent {
  const dir = resolveSkillDir(skillsDir, dirName)
  const rel = (relPath ?? '').trim()
  if (!rel) throw new Error('缺少文件路径')
  if (path.isAbsolute(rel) || /^[a-zA-Z]:/.test(rel)) throw new Error(`不允许读取绝对路径：${rel}`)
  const target = path.resolve(dir, rel)
  if (!isWithin(dir, target)) throw new Error(`文件路径超出了技能目录：${rel}`)

  let stat: fs.Stats
  try {
    stat = fs.statSync(target)
  } catch {
    throw new Error(`文件不存在：${rel}`)
  }
  if (!stat.isFile()) throw new Error(`不是文件：${rel}`)

  const size = stat.size
  if (size > MAX_PREVIEW_BYTES) return { path: rel, size, content: null, binary: false, oversized: true }

  const buffer = fs.readFileSync(target)
  const ext = path.extname(target).slice(1).toLowerCase()
  const head = buffer.subarray(0, 8192)
  const binary = BINARY_EXTENSIONS.has(ext) || head.includes(0)
  return {
    path: rel,
    size,
    content: binary ? null : buffer.toString('utf-8'),
    binary,
    oversized: false,
  }
}

// ---------------------------------------------------------------------------
// 领域映射：读取、校验、原子写
// ---------------------------------------------------------------------------

function toStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.filter((v): v is string => typeof v === 'string' && v.trim() !== '').map((v) => v.trim())
}

/** 严格读取并校验领域映射文件，有问题则抛出。 */
export function readDomainMap(mapPath: string): DomainMap {
  let text: string
  try {
    text = fs.readFileSync(mapPath, 'utf-8')
  } catch (error) {
    throw new Error(`无法读取领域映射 ${mapPath}: ${error instanceof Error ? error.message : String(error)}`)
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    throw new Error(`${mapPath} 不是合法 JSON: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (typeof parsed !== 'object' || parsed === null || !Array.isArray((parsed as DomainMap).domains)) {
    throw new Error(`${mapPath}: 需要包含 domains 数组的对象`)
  }

  const domains: DomainDefinition[] = []
  const seen = new Set<string>()
  for (const [i, raw] of ((parsed as DomainMap).domains as unknown[]).entries()) {
    if (typeof raw !== 'object' || raw === null) throw new Error(`${mapPath}: domains[${i}] 不是对象`)
    const def = raw as Partial<DomainDefinition>
    if (typeof def.name !== 'string' || def.name.trim() === '') {
      throw new Error(`${mapPath}: domains[${i}] 缺少非空 name`)
    }
    const name = def.name.trim()
    if (seen.has(name.toLowerCase())) throw new Error(`${mapPath}: 领域名重复 "${name}"`)
    seen.add(name.toLowerCase())
    domains.push({
      name,
      description: typeof def.description === 'string' ? def.description.trim() : '',
      triggers: toStringArray(def.triggers),
      antiTriggers: toStringArray(def.antiTriggers),
      skills: toStringArray(def.skills),
    })
  }
  return { version: typeof (parsed as DomainMap).version === 'number' ? (parsed as DomainMap).version : 1, domains }
}

/** 技能已知标识：基名、目录名、限定名（prefix__name）。 */
function skillKeys(skill: SkillRecord, prefix: string): string[] {
  const keys = [skill.name.toLowerCase(), skill.dirName.toLowerCase()]
  if (prefix) keys.push(`${prefix}__${skill.name}`.toLowerCase())
  return [...new Set(keys)]
}

/**
 * 校验并规范化来自 UI 的领域映射。
 *
 * 阻塞错误：结构错误、空/重复领域名、同一技能出现在多个领域（服务端会保留第一个）。
 * 未知技能名仅警告（可移植的映射可能引用尚未安装的技能）。
 */
export function validateDomainMap(raw: unknown, skills: SkillRecord[], prefix: string): ValidationResult {
  const errors: string[] = []
  const warnings: string[] = []
  const normalized: DomainDefinition[] = []

  if (typeof raw !== 'object' || raw === null) {
    return { map: { version: 1, domains: [] }, errors: ['请求体必须是对象'], warnings }
  }
  const candidate = raw as { version?: unknown; domains?: unknown }
  if (!Array.isArray(candidate.domains)) {
    return { map: { version: 1, domains: [] }, errors: ['domains 必须是数组'], warnings }
  }

  const known = new Map<string, SkillRecord>()
  for (const skill of skills) {
    for (const key of skillKeys(skill, prefix)) known.set(key, skill)
  }

  const seenDomains = new Set<string>()
  const assigned = new Map<string, string>() // skill key -> domain name

  for (const [i, item] of (candidate.domains as unknown[]).entries()) {
    if (typeof item !== 'object' || item === null) {
      errors.push(`domains[${i}] 不是对象`)
      continue
    }
    const def = item as Record<string, unknown>
    const name = typeof def.name === 'string' ? def.name.trim() : ''
    if (!name) {
      errors.push(`domains[${i}] 缺少非空 name`)
      continue
    }
    if (seenDomains.has(name.toLowerCase())) {
      errors.push(`领域名重复："${name}"`)
      continue
    }
    seenDomains.add(name.toLowerCase())

    if (def.description !== undefined && typeof def.description !== 'string') {
      warnings.push(`领域 "${name}" 的 description 不是字符串，已忽略`)
    }
    for (const field of ['triggers', 'antiTriggers'] as const) {
      if (def[field] !== undefined && !Array.isArray(def[field])) {
        warnings.push(`领域 "${name}" 的 ${field} 不是数组，已忽略`)
      }
    }
    if (!Array.isArray(def.skills)) {
      errors.push(`领域 "${name}" 的 skills 必须是数组`)
      continue
    }

    const members: string[] = []
    const seenInDomain = new Set<string>()
    for (const rawName of def.skills as unknown[]) {
      if (typeof rawName !== 'string' || rawName.trim() === '') {
        errors.push(`领域 "${name}" 的 skills 含非字符串或空值`)
        continue
      }
      const trimmed = rawName.trim()
      const key = trimmed.toLowerCase()
      const skill = known.get(key)
      if (!skill) warnings.push(`领域 "${name}" 引用的技能 "${trimmed}" 在当前技能库中不存在（服务端会忽略）`)
      else if (!skill.modelInvocable) warnings.push(`领域 "${name}" 引用的技能 "${trimmed}" 标记为 disable-model-invocation（仅用户手动触发），不参与路由，建议从领域移除`)
      const identity = skill ? skill.dirName : key
      if (seenInDomain.has(identity)) continue
      seenInDomain.add(identity)
      const previous = assigned.get(identity)
      if (previous && previous.toLowerCase() !== name.toLowerCase()) {
        errors.push(`技能 "${trimmed}" 同时出现在领域 "${previous}" 和 "${name}"；一个技能只能属于一个领域`)
      } else {
        assigned.set(identity, name)
      }
      members.push(trimmed)
    }

    normalized.push({
      name,
      description: typeof def.description === 'string' ? def.description.trim() : '',
      triggers: toStringArray(def.triggers),
      antiTriggers: toStringArray(def.antiTriggers),
      skills: members,
    })
  }

  const version = typeof candidate.version === 'number' ? candidate.version : 1
  return { map: { version, domains: normalized }, errors, warnings }
}

function backupStamp(): string {
  const d = new Date()
  const p = (n: number, width = 2): string => String(n).padStart(width, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}${p(d.getMilliseconds(), 3)}`
}

function pruneBackups(mapPath: string, keep = 5): void {
  const dir = path.dirname(mapPath)
  const base = path.basename(mapPath)
  const escaped = base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const re = new RegExp(`^${escaped}\\.bak-\\d{8}-\\d{9}(?:-\\d+)?$`)
  let files: string[]
  try {
    files = fs.readdirSync(dir).filter((f) => re.test(f)).sort().reverse()
  } catch {
    return
  }
  for (const file of files.slice(keep)) {
    try {
      fs.unlinkSync(path.join(dir, file))
    } catch {
      /* best effort */
    }
  }
}

/** 原子写入映射，旧文件保留带时间戳备份。 */
export function writeDomainMap(mapPath: string, map: DomainMap): { backupPath: string | null } {
  const dir = path.dirname(mapPath)
  fs.mkdirSync(dir, { recursive: true })

  let backupPath: string | null = null
  if (fs.existsSync(mapPath)) {
    const stamp = backupStamp()
    let candidate = `${mapPath}.bak-${stamp}`
    let suffix = 1
    while (fs.existsSync(candidate)) candidate = `${mapPath}.bak-${stamp}-${suffix++}`
    backupPath = candidate
    fs.copyFileSync(mapPath, backupPath)
    pruneBackups(mapPath)
  }

  const tmp = `${mapPath}.tmp-${process.pid}`
  try {
    fs.writeFileSync(tmp, `${JSON.stringify(map, null, 2)}\n`, 'utf-8')
    fs.renameSync(tmp, mapPath)
  } catch (error) {
    try {
      if (fs.existsSync(tmp)) fs.unlinkSync(tmp)
    } catch {
      /* best effort */
    }
    throw error
  }
  return { backupPath }
}

// ---------------------------------------------------------------------------
// 状态组装
// ---------------------------------------------------------------------------

function estimateSkillXmlBytes(skill: SkillRecord, prefix: string): number {
  const xml =
    `<skill>\n<name>${skill.name}</name>\n<description>${skill.description}</description>\n` +
    `<uri>skill://${prefix}/${skill.name}/SKILL.md</uri>\n<location>${skill.skillPath}</location>\n</skill>\n`
  return Buffer.byteLength(xml, 'utf-8')
}

function estimateDomainIndexBytes(def: DomainDefinition, count: number): number {
  const xml =
    `<domain>\n<name>${def.name}</name>\n<description>${def.description ?? ''}</description>\n` +
    `<skill_count>${count}</skill_count>\n<triggers>${(def.triggers ?? []).join(', ')}</triggers>\n` +
    `<anti_triggers>${(def.antiTriggers ?? []).join(', ')}</anti_triggers>\n</domain>\n`
  return Buffer.byteLength(xml, 'utf-8')
}

/**
 * 组装 UI 渲染所需完整状态。领域分配与 routeSkills 一致：映射条目优先，
 * frontmatter domain/domains 作为可移植回退，先匹配优先，未标记的为全局。
 */
export function computeState(config: AdminConfig): AdminState {
  const warnings: string[] = []
  const skillsDir = config.skillsDir ? path.resolve(config.skillsDir) : ''
  const mapPath = config.mapPath ? path.resolve(config.mapPath) : ''
  const prefix = skillsDir ? path.basename(skillsDir) : ''

  const skills = scanSkills(skillsDir)
  if (!skillsDir) {
    warnings.push('尚未配置技能库目录：请在设置中填写，或在启动时指定。')
  } else if (!fs.existsSync(skillsDir)) {
    warnings.push(`技能库目录不存在：${skillsDir}`)
  } else if (skills.length === 0) {
    warnings.push(`技能库目录为空或未发现技能：${skillsDir}`)
  }

  let map: DomainMap = { version: 1, domains: [] }
  if (!mapPath) {
    warnings.push('尚未配置领域映射路径。')
  } else {
    try {
      map = readDomainMap(mapPath)
    } catch (error) {
      warnings.push(`${error instanceof Error ? error.message : String(error)}；将以空映射启动，保存时会创建文件。`)
    }
  }

  // 分配技能到领域（与服务端 routeSkills 同一优先级）。
  const byKey = new Map<string, SkillRecord>()
  const allValidByKey = new Map<string, SkillRecord>()
  for (const skill of skills) {
    if (!skill.valid || skill.isLink) continue
    for (const key of skillKeys(skill, prefix)) allValidByKey.set(key, skill)
    if (!skill.modelInvocable) continue
    for (const key of skillKeys(skill, prefix)) byKey.set(key, skill)
  }
  const claimed = new Set<string>() // dirName

  for (const def of map.domains) {
    for (const rawName of def.skills) {
      const skill = byKey.get(rawName.toLowerCase())
      if (!skill) {
        const maybe = allValidByKey.get(rawName.toLowerCase())
        if (maybe && !maybe.modelInvocable) {
          warnings.push(`领域 "${def.name}" 引用的技能 "${rawName}" 标记为 disable-model-invocation（仅用户手动触发），服务端会忽略`)
        } else {
          warnings.push(`领域 "${def.name}" 引用的技能 "${rawName}" 未发现（目录不存在或无效，服务端会忽略）`)
        }
        continue
      }
      if (claimed.has(skill.dirName)) {
        warnings.push(`领域 "${def.name}" 中的 "${rawName}" 已被其他领域认领（服务端取首个）`)
        continue
      }
      skill.domain = def.name
      skill.domainSource = 'map'
      claimed.add(skill.dirName)
    }
    for (const skill of skills) {
      if (!skill.valid || !skill.modelInvocable || claimed.has(skill.dirName)) continue
      if (frontmatterDomains(skill).includes(def.name.toLowerCase())) {
        skill.domain = def.name
        skill.domainSource = 'frontmatter'
        claimed.add(skill.dirName)
      }
    }
  }

  const eligible = skills.filter((s) => s.valid && s.modelInvocable && !s.isLink)
  const userCommandSkills = skills.filter((s) => s.valid && !s.modelInvocable && !s.isLink)
  const globalSkills = eligible.filter((s) => s.domain === null)
  const byDomain: Record<string, number> = {}
  for (const def of map.domains) byDomain[def.name] = 0
  for (const skill of eligible) {
    if (skill.domain && byDomain[skill.domain] !== undefined) byDomain[skill.domain] += 1
  }

  let flatCatalogBytes = 0
  for (const skill of eligible) flatCatalogBytes += estimateSkillXmlBytes(skill, prefix)
  let routedCatalogBytes = 0
  for (const skill of globalSkills) routedCatalogBytes += estimateSkillXmlBytes(skill, prefix)
  for (const def of map.domains) routedCatalogBytes += estimateDomainIndexBytes(def, byDomain[def.name] ?? 0)

  const stats: AdminStats = {
    total: skills.length,
    valid: skills.filter((s) => s.valid).length,
    linked: skills.filter((s) => s.isLink).length,
    eligible: eligible.length,
    global: globalSkills.length,
    userCommand: userCommandSkills.length,
    domainCount: map.domains.length,
    byDomain,
    flatCatalogBytes,
    routedCatalogBytes,
    savedPercent: flatCatalogBytes > 0 ? Math.round(((flatCatalogBytes - routedCatalogBytes) / flatCatalogBytes) * 1000) / 10 : 0,
  }

  return {
    skillsDir,
    mapPath,
    skills,
    version: map.version ?? 1,
    domains: map.domains,
    stats,
    warnings,
    serverTime: new Date().toISOString(),
  }
}

// ---------------------------------------------------------------------------
// 控制台路径持久化（fork，与 skilljack ~/.skilljack/config.json 思路一致，落 sharoDevTools userData）
// ---------------------------------------------------------------------------

/** 读取控制台已保存的路径。缺失/不可读不报错。 */
export function readPersistedPaths(configPath: string): AdminPersistedPaths {
  if (!configPath || !fs.existsSync(configPath)) return { skillsDir: '', mapPath: '' }
  let parsed: unknown
  try {
    parsed = JSON.parse(fs.readFileSync(configPath, 'utf-8')) as unknown
  } catch {
    return { skillsDir: '', mapPath: '' }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { skillsDir: '', mapPath: '' }
  }
  const root = parsed as Record<string, unknown>
  const rawSkills = typeof root.skillsDir === 'string' ? root.skillsDir.trim() : ''
  const rawMap = typeof root.mapPath === 'string' ? root.mapPath.trim() : ''
  return {
    skillsDir: rawSkills ? path.resolve(rawSkills) : '',
    mapPath: rawMap ? path.resolve(rawMap) : '',
  }
}

/** 将路径原子写入配置文件，旧文件备份。 */
export function writePersistedPaths(configPath: string, paths: AdminPersistedPaths): { backupPath: string | null } {
  if (!configPath) throw new Error('未配置文件存储路径')
  const skillsDir = paths.skillsDir.trim() ? path.resolve(paths.skillsDir.trim()) : ''
  const mapPath = paths.mapPath.trim() ? path.resolve(paths.mapPath.trim()) : ''

  const dir = path.dirname(configPath)
  fs.mkdirSync(dir, { recursive: true })

  let backupPath: string | null = null
  if (fs.existsSync(configPath)) {
    const stamp = backupStamp()
    let candidate = `${configPath}.bak-${stamp}`
    let suffix = 1
    while (fs.existsSync(candidate)) candidate = `${configPath}.bak-${stamp}-${suffix++}`
    backupPath = candidate
    fs.copyFileSync(configPath, backupPath)
  }

  const tmp = `${configPath}.tmp-${process.pid}`
  try {
    const payload = { skillsDir, mapPath }
    fs.writeFileSync(tmp, `${JSON.stringify(payload, null, 2)}\n`, 'utf-8')
    fs.renameSync(tmp, configPath)
  } catch (error) {
    try {
      if (fs.existsSync(tmp)) fs.unlinkSync(tmp)
    } catch {
      /* best effort */
    }
    throw error
  }
  return { backupPath }
}
