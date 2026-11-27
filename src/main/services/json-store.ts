/**
 * services/json-store.ts — JSON 状态文件读写（原子写 + 损坏降级）。
 * AGENTS.md 第 7 节：tmp + rename，文件损坏时降级为空并继续，不让状态文件拖垮工具。
 */

import { existsSync, readFileSync, renameSync, writeFileSync } from 'fs'
import { dirname } from 'path'
import { mkdirSync } from 'fs'

export function readJson<T>(file: string, fallback: T): T {
  try {
    if (!existsSync(file)) return fallback
    const parsed: unknown = JSON.parse(readFileSync(file, 'utf-8'))
    return parsed as T
  } catch {
    return fallback
  }
}

export function writeJsonAtomic(file: string, value: unknown): void {
  mkdirSync(dirname(file), { recursive: true })
  const tmp = `${file}.tmp`
  writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf-8')
  renameSync(tmp, file)
}
