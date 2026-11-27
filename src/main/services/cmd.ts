/**
 * services/cmd.ts — 子进程运行封装。
 * Windows 命令行工具（netstat/tasklist/tasklist CSV）输出可能是 OEM 代码页（gbk），
 * 统一在这里做「utf-8 优先、gbk 兜底」的自适应解码（对标 devtools run_cmd）。
 */

import { spawn } from 'child_process'

export interface CmdResult {
  out: string
  code: number
}

export async function runCmd(cmd: readonly string[], timeoutMs = 30_000, encoding: 'auto' | 'utf8' = 'auto'): Promise<CmdResult> {
  return new Promise<CmdResult>((resolve) => {
    let settled = false
    let stdoutBuf: Buffer = Buffer.alloc(0)
    let child
    try {
      child = spawn(cmd[0], cmd.slice(1), { windowsHide: true })
    } catch (error) {
      resolve({ out: `<error: ${String(error)}>`, code: -1 })
      return
    }

    const finish = (result: CmdResult): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(result)
    }

    const timer = setTimeout(() => {
      try {
        child.kill()
      } catch {
        // 进程可能已退出
      }
      finish({ out: '<error: timeout>', code: -1 })
    }, timeoutMs)

    child.stdout?.on('data', (chunk: Buffer) => {
      stdoutBuf = Buffer.concat([stdoutBuf, chunk])
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      // netstat 等工具的错误信息也进 stdout 通道，便于诊断
      stdoutBuf = Buffer.concat([stdoutBuf, chunk])
    })
    child.on('error', (error) => {
      finish({ out: `<error: ${String(error)}>`, code: -1 })
    })
    child.on('close', (code) => {
      finish({ out: decodeBuffer(stdoutBuf, encoding), code: code ?? -1 })
    })
  })
}

function decodeBuffer(buf: Buffer, encoding: 'auto' | 'utf8'): string {
  if (encoding === 'utf8') return buf.toString('utf8')
  // 自适应：utf-8 优先，出现替换符则回退 gbk（中文 Windows 控制台 OEM 代码页）
  const utf8 = buf.toString('utf8')
  if (!utf8.includes('\uFFFD')) return utf8
  try {
    const gbk = new TextDecoder('gbk').decode(buf)
    return gbk
  } catch {
    return utf8
  }
}
