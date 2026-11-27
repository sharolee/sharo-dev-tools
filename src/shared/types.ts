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
}
