/**
 * shared/types.ts — 主进程与渲染进程共享的数据契约（唯一事实源）。
 * 两端都只允许从这里导入形状，禁止各自另写一套。
 */

/** HTTP 探测结果（对标 devtools services/process_scan.probe_http） */
export interface HttpProbeInfo {
  isHttp: boolean
  status: number | null
  server: string | null
  contentType: string | null
  title: string | null
  size: number | null
  url: string | null
  error: string | null
}

/** 进程类型分类结果 */
export interface ProcKind {
  type: string
  label: string
  icon: string
}

/** 一个监听端口条目（Windows 宿主采集；origin 预留 wsl 以便未来扩展） */
export interface Listener {
  port: number
  proto: 'tcp' | 'udp'
  /** 绑定 IP（原始展示用） */
  address: string
  pid: number | null
  procName: string | null
  /** 完整命令行（懒加载，仅详情弹窗按需采集） */
  procCmd: string | null
  http: HttpProbeInfo | null
  kind: ProcKind
  origin: 'windows' | 'wsl'
  /** 主进程判定的可安全终止标志（权威口径；渲染进程只用于显示按钮） */
  killable: boolean
  key: string
}

/** PowerShell CIM 按需采集的 Windows 进程信息 */
export interface WindowsProcInfo {
  commandLine: string
  exePath: string
  /** Windows 无可靠 cwd 来源，以 exe 目录近似 */
  cwd: string
}

/** 一条可复用的启动命令 */
export interface Launcher {
  id: string
  name: string
  type: string
  origin: 'windows' | 'wsl'
  port: number
  proto: string
  cwd: string
  command: string[] | null
  cmdlineRaw: string | null
  exePath: string | null
  sourcePid: number | null
  addedAt: string
  runningPid: number | null
  note: string
  /** 最近一次启动的进程是否仍存活（由主进程查询后附加，不落盘） */
  running?: boolean
}

/** Cloudflare 快速通道条目（运行中发现 + 登记表合并） */
export interface TunnelEntry {
  pid: number
  target: string
  url: string | null
  logPath: string | null
  origin: 'windows' | 'wsl'
  started: string
  name: string | null
}

export interface CloudflaredStatus {
  binary: string | null
  version: string | null
}

export interface OpResult {
  ok: boolean
  message: string
}

export interface SaveLauncherRequest {
  listener: Listener
  /** 用户可修改的名称；空则自动生成 */
  name: string
  /** 用户可修改的工作目录；空则用 exe 目录近似 */
  cwd: string
}

export interface CreateTunnelRequest {
  target: string
  name: string
}

export interface ScanResult {
  listeners: Listener[]
  scannedAt: string
  durationMs: number
}

export interface AppInfo {
  version: string
  dataDir: string
  platform: string
}

// ---------------------------------------------------------------------------
// 技能领域控制台（对标 skilljack admin/core.ts + admin/server.ts）
// 技能库扫描、领域映射（domains.json）读写、SKILL.md 文件预览
// ---------------------------------------------------------------------------

export interface DomainDefinition {
  name: string
  description?: string
  triggers?: string[]
  antiTriggers?: string[]
  skills: string[]
}

export interface DomainMap {
  version?: number
  domains: DomainDefinition[]
}

export interface SkillRecord {
  dirName: string
  /** Frontmatter `name`（非限定名） */
  name: string
  description: string
  /** SKILL.md 绝对路径 */
  skillPath: string
  frontmatter: Record<string, unknown>
  /** SKILL.md 全文，供详情页预览 */
  content: string
  fileCount: number
  totalBytes: number
  topDirs: string[]
  /** 符号链接 / junction：服务端发现时会跳过 */
  isLink: boolean
  valid: boolean
  issue?: string
  /** disable-model-invocation: true 时不参与模型自动发现/路由 */
  modelInvocable: boolean
  /** 归入的领域（null = 全局） */
  domain: string | null
  /** 分配依据：map / frontmatter / null */
  domainSource: 'map' | 'frontmatter' | null
}

export interface AdminStats {
  total: number
  valid: number
  linked: number
  eligible: number
  global: number
  /** 标记 disable-model-invocation，仅用户手动触发 */
  userCommand: number
  domainCount: number
  byDomain: Record<string, number>
  flatCatalogBytes: number
  routedCatalogBytes: number
  savedPercent: number
}

export interface AdminConfig {
  skillsDir: string
  mapPath: string
}

export interface AdminState {
  skillsDir: string
  mapPath: string
  skills: SkillRecord[]
  version: number
  domains: DomainDefinition[]
  stats: AdminStats
  warnings: string[]
  serverTime: string
}

export interface ValidationResult {
  /** 校验通过且可安全写入的规范化映射 */
  map: DomainMap
  /** 阻塞性错误：非空时不得写入 */
  errors: string[]
  /** 非阻塞提示，值得在 UI 展示 */
  warnings: string[]
}

export interface SkillFileEntry {
  /** 相对技能目录的 POSIX 风格路径 */
  path: string
  name: string
  /** 所在顶级子目录，根目录下文件为 "" */
  group: string
  size: number
}

export interface SkillFileContent {
  path: string
  size: number
  /** UTF-8 文本；二进制或超限时为 null */
  content: string | null
  binary: boolean
  oversized: boolean
}

export interface AdminPersistedPaths {
  skillsDir: string
  mapPath: string
}

/* ---------- 控制台 IPC 请求/响应 payload ---------- */

export interface SkillConsoleStateRequest {
  skillsDir?: string
  mapPath?: string
}

export interface SkillConsoleConfigRequest {
  skillsDir: string
  mapPath: string
}

export interface SkillConsoleDomainsRequest {
  skillsDir: string
  mapPath: string
  version: number
  domains: DomainDefinition[]
}

export interface SkillConsoleFilesRequest {
  skillsDir: string
  dir: string
}

export interface SkillConsoleFileRequest {
  skillsDir: string
  dirName: string
  path: string
}

/** preload 暴露给渲染进程的唯一入口（contextBridge，零 Node 原语） */
export interface DevToolsApi {
  scanPorts(): Promise<ScanResult>
  getProcInfo(pid: number): Promise<WindowsProcInfo | null>
  killProcess(pid: number, procName: string | null): Promise<OpResult>
  saveLauncher(request: SaveLauncherRequest): Promise<OpResult>
  listLaunchers(): Promise<Launcher[]>
  runLauncher(id: string): Promise<OpResult>
  removeLauncher(id: string): Promise<OpResult>
  cfStatus(): Promise<CloudflaredStatus>
  tunnelList(): Promise<TunnelEntry[]>
  tunnelCreate(request: CreateTunnelRequest): Promise<OpResult>
  tunnelStop(pid: number): Promise<OpResult>
  tunnelStopAll(): Promise<{ ok: number; fail: number }>
  appInfo(): Promise<AppInfo>
  onMenuCommand(listener: (command: string, payload?: string) => void): () => void

  /* ---- 技能领域控制台 ---- */
  skillConsoleState(payload?: SkillConsoleStateRequest): Promise<AdminState>
  skillConsoleConfig(payload: SkillConsoleConfigRequest): Promise<{
    ok: boolean
    backupPath?: string | null
    state?: AdminState
    error?: string
  }>
  skillConsoleDomains(payload: SkillConsoleDomainsRequest): Promise<{
    ok: boolean
    backupPath?: string | null
    state?: AdminState
    warnings?: string[]
    errors?: string[]
    error?: string
  }>
  skillConsoleFiles(payload: SkillConsoleFilesRequest): Promise<{ dir: string; files: SkillFileEntry[]; error?: string }>
  skillConsoleFile(payload: SkillConsoleFileRequest): Promise<SkillFileContent & { error?: string }>
}
