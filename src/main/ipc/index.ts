/**
 * ipc/index.ts — 主进程 IPC 接线。
 * 所有系统操作只在这里暴露给渲染进程；通道名一律取自 shared/ipc.ts。
 */

import { app, ipcMain } from 'electron'
import { basename } from 'path'
import { IPC_CHANNELS } from '@shared/ipc'
import type {
  AdminConfig,
  AdminState,
  CreateTunnelRequest,
  OpResult,
  SaveLauncherRequest,
  SkillConsoleConfigRequest,
  SkillConsoleDomainsRequest,
  SkillConsoleFileRequest,
  SkillConsoleFilesRequest,
  SkillConsoleStateRequest,
  SkillFileContent,
  SkillFileEntry,
} from '@shared/types'
import { dataDir, skillConsoleConfigFile } from '../config'
import { appendLog } from '../logger'
import * as cloudflared from '../services/cloudflared'
import * as launchers from '../services/launcher-store'
import { getWindowsProcInfo, killProcess, scanListeners } from '../services/process-scan'
import {
  computeState,
  listSkillFiles,
  readPersistedPaths,
  readSkillFile,
  validateDomainMap,
  writeDomainMap,
  writePersistedPaths,
} from '../services/skill-console'

function fail(error: unknown, fallback: string): OpResult {
  appendLog('error', `ipc failure: ${error instanceof Error ? error.stack ?? error.message : String(error)}`)
  return { ok: false, message: fallback }
}

export function registerIpcHandlers(): void {
  ipcMain.handle(IPC_CHANNELS.scanPorts, async () => {
    const startedAt = Date.now()
    const listeners = await scanListeners()
    return {
      listeners,
      scannedAt: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
      durationMs: Date.now() - startedAt
    }
  })

  ipcMain.handle(IPC_CHANNELS.getProcInfo, async (_event, pid: number) => {
    try {
      return await getWindowsProcInfo(pid)
    } catch (error) {
      appendLog('error', `getProcInfo(${pid}) failed: ${String(error)}`)
      return null
    }
  })

  ipcMain.handle(IPC_CHANNELS.killProcess, async (_event, payload: { pid: number; procName: string | null }): Promise<OpResult> => {
    try {
      return await killProcess(payload.pid, payload.procName)
    } catch (error) {
      return fail(error, `终止进程失败：${String(error)}`)
    }
  })

  ipcMain.handle(IPC_CHANNELS.saveLauncher, async (_event, payload: SaveLauncherRequest): Promise<OpResult> => {
    try {
      const info = payload.listener.pid ? await getWindowsProcInfo(payload.listener.pid) : null
      const built = launchers.makeLauncherFromListener(payload.listener, payload, info)
      if (!built.ok || !built.launcher) return { ok: false, message: built.message }
      const added = launchers.addLauncher(built.launcher)
      return { ok: added.ok, message: added.message }
    } catch (error) {
      return fail(error, `保存启动命令失败：${String(error)}`)
    }
  })

  ipcMain.handle(IPC_CHANNELS.listLaunchers, async () => {
    try {
      return launchers.loadLaunchers().map((item) => ({
        ...item,
        running: launchers.isLauncherRunning(item)
      }))
    } catch (error) {
      appendLog('error', `listLaunchers failed: ${String(error)}`)
      return []
    }
  })

  ipcMain.handle(IPC_CHANNELS.runLauncher, async (_event, id: string): Promise<OpResult> => {
    try {
      const item = launchers.loadLaunchers().find((row) => row.id === id)
      if (!item) return { ok: false, message: '启动命令不存在（可能已被删除）' }
      return await launchers.runLauncher(item)
    } catch (error) {
      return fail(error, `启动失败：${String(error)}`)
    }
  })

  ipcMain.handle(IPC_CHANNELS.removeLauncher, async (_event, id: string): Promise<OpResult> => {
    try {
      return { ok: launchers.removeLauncher(id), message: '已删除' }
    } catch (error) {
      return fail(error, `删除失败：${String(error)}`)
    }
  })

  ipcMain.handle(IPC_CHANNELS.cfStatus, async () => {
    try {
      return await cloudflared.getStatus()
    } catch (error) {
      appendLog('error', `cfStatus failed: ${String(error)}`)
      return { binary: null, version: null }
    }
  })

  ipcMain.handle(IPC_CHANNELS.tunnelList, async () => {
    try {
      return await cloudflared.discoverTunnels()
    } catch (error) {
      appendLog('error', `tunnelList failed: ${String(error)}`)
      return []
    }
  })

  ipcMain.handle(IPC_CHANNELS.tunnelCreate, async (_event, payload: CreateTunnelRequest): Promise<OpResult> => {
    try {
      return await cloudflared.startTunnel(payload)
    } catch (error) {
      return fail(error, `创建通道失败：${String(error)}`)
    }
  })

  ipcMain.handle(IPC_CHANNELS.tunnelStop, async (_event, pid: number): Promise<OpResult> => {
    try {
      return await cloudflared.stopTunnel(pid)
    } catch (error) {
      return fail(error, `停止通道失败：${String(error)}`)
    }
  })

  ipcMain.handle(IPC_CHANNELS.tunnelStopAll, async () => {
    try {
      return await cloudflared.stopAllTunnels()
    } catch (error) {
      appendLog('error', `tunnelStopAll failed: ${String(error)}`)
      return { ok: 0, fail: 1 }
    }
  })

  ipcMain.handle(IPC_CHANNELS.appInfo, async () => ({
    version: app.getVersion(),
    dataDir: dataDir(),
    platform: process.platform
  }))

  /* ---------------- 技能领域控制台 ---------------- */

  ipcMain.handle(
    IPC_CHANNELS.skillConsoleState,
    async (_event, payload: SkillConsoleStateRequest = {}): Promise<AdminState> => {
      // 渲染端首次加载可不传 payload（契约 payload?），必须兜底空对象
      try {
        // 未显式传入路径时回退到已持久化配置，使控制台跨会话记住技能库/映射位置
        const persisted = readPersistedPaths(skillConsoleConfigFile())
        const config: AdminConfig = {
          skillsDir: payload.skillsDir ?? persisted.skillsDir,
          mapPath: payload.mapPath ?? persisted.mapPath,
        }
        return computeState(config)
      } catch (error) {
        appendLog('error', `skillConsoleState failed: ${String(error)}`)
        return {
          skillsDir: payload.skillsDir ?? '',
          mapPath: payload.mapPath ?? '',
          skills: [],
          version: 1,
          domains: [],
          stats: {
            total: 0, valid: 0, linked: 0, eligible: 0, global: 0, userCommand: 0,
            domainCount: 0, byDomain: {}, flatCatalogBytes: 0, routedCatalogBytes: 0, savedPercent: 0,
          },
          warnings: [error instanceof Error ? error.message : String(error)],
          serverTime: new Date().toISOString(),
        }
      }
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.skillConsoleConfig,
    async (_event, payload: SkillConsoleConfigRequest): Promise<{ ok: boolean; backupPath?: string | null; state?: AdminState; error?: string }> => {
      try {
        const { backupPath } = writePersistedPaths(skillConsoleConfigFile(), {
          skillsDir: payload.skillsDir,
          mapPath: payload.mapPath,
        })
        const state = computeState({ skillsDir: payload.skillsDir, mapPath: payload.mapPath })
        return { ok: true, backupPath, state }
      } catch (error) {
        appendLog('error', `skillConsoleConfig failed: ${String(error)}`)
        return {
          ok: false,
          error: `路径保存失败：${error instanceof Error ? error.message : String(error)}`,
        }
      }
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.skillConsoleDomains,
    async (_event, payload: SkillConsoleDomainsRequest): Promise<{ ok: boolean; backupPath?: string | null; state?: AdminState; warnings?: string[]; errors?: string[]; error?: string }> => {
      try {
        const state = computeState({ skillsDir: payload.skillsDir, mapPath: payload.mapPath })
        const prefix = state.skillsDir ? basename(state.skillsDir) : ''
        const result = validateDomainMap(payload, state.skills, prefix)
        if (result.errors.length > 0) {
          return { ok: false, errors: result.errors, warnings: result.warnings }
        }
        if (!state.mapPath) {
          return { ok: false, error: '未配置领域映射路径', warnings: result.warnings }
        }
        const { backupPath } = writeDomainMap(state.mapPath, result.map)
        const saved = computeState({ skillsDir: state.skillsDir, mapPath: state.mapPath })
        return { ok: true, backupPath, warnings: result.warnings, state: saved }
      } catch (error) {
        appendLog('error', `skillConsoleDomains failed: ${String(error)}`)
        return { ok: false, error: `领域映射保存失败：${error instanceof Error ? error.message : String(error)}` }
      }
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.skillConsoleFiles,
    async (_event, payload: SkillConsoleFilesRequest): Promise<{ dir: string; files: SkillFileEntry[]; error?: string }> => {
      try {
        const files = listSkillFiles(payload.skillsDir, payload.dir)
        return { dir: payload.dir, files }
      } catch (error) {
        appendLog('error', `skillConsoleFiles failed: ${String(error)}`)
        return { dir: payload.dir, files: [], error: error instanceof Error ? error.message : String(error) }
      }
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.skillConsoleFile,
    async (_event, payload: SkillConsoleFileRequest): Promise<SkillFileContent & { error?: string }> => {
      try {
        return readSkillFile(payload.skillsDir, payload.dirName, payload.path)
      } catch (error) {
        appendLog('error', `skillConsoleFile failed: ${String(error)}`)
        return {
          path: payload.path,
          size: 0,
          content: null,
          binary: false,
          oversized: false,
          error: error instanceof Error ? error.message : String(error),
        }
      }
    }
  )
}
