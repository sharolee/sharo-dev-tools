/**
 * ipc/index.ts — 主进程 IPC 接线。
 * 所有系统操作只在这里暴露给渲染进程；通道名一律取自 shared/ipc.ts。
 */

import { app, ipcMain } from 'electron'
import { IPC_CHANNELS } from '@shared/ipc'
import type { CreateTunnelRequest, OpResult, SaveLauncherRequest } from '@shared/types'
import { dataDir } from '../config'
import { appendLog } from '../logger'
import * as cloudflared from '../services/cloudflared'
import * as launchers from '../services/launcher-store'
import { getWindowsProcInfo, killProcess, scanListeners } from '../services/process-scan'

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
}
