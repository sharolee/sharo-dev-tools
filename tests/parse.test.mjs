/**
 * 纯解析函数的轻量单测（不依赖 vitest/esbuild，避免本机 Node spawn 受限）。
 * 运行：npm test
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import {
  classify,
  extractTrycloudflareUrl,
  hintFromWindowsCmdline,
  isKillable,
  normHost,
  parseCfTarget,
  parseNetstatLine,
  parseTasklistCsv,
  splitHostPort,
  validateTunnelTarget
} from '../src/main/services/parse.ts'

test('splitHostPort / normHost', () => {
  assert.deepEqual(splitHostPort('127.0.0.1:8899'), { host: '127.0.0.1', port: 8899 })
  assert.deepEqual(splitHostPort('[::]:3000'), { host: '[::]', port: 3000 })
  assert.deepEqual(splitHostPort('*:8080'), { host: '*', port: 8080 })
  assert.equal(normHost('0.0.0.0'), '127.0.0.1')
  assert.equal(normHost('::'), '127.0.0.1')
  assert.equal(normHost('192.168.1.5'), '192.168.1.5')
})

test('parseNetstatLine 只接受监听行', () => {
  assert.deepEqual(
    parseNetstatLine('  TCP    0.0.0.0:8080    0.0.0.0:0    LISTENING    1234'),
    { proto: 'tcp', address: '0.0.0.0', port: 8080, pid: 1234, state: 'LISTENING' }
  )
  assert.deepEqual(
    parseNetstatLine('  UDP    0.0.0.0:5355    *:*                    910'),
    { proto: 'udp', address: '0.0.0.0', port: 5355, pid: 910, state: '' }
  )
  assert.equal(parseNetstatLine('  TCP    127.0.0.1:80    1.2.3.4:5555    ESTABLISHED    42'), null)
  assert.equal(parseNetstatLine('garbage'), null)
})

test('parseTasklistCsv 处理引号与逗号', () => {
  const table = parseTasklistCsv('"Image Name","PID","Mem"\r\n"python.exe","1234","10 K"\r\n"node, tool.exe","5678","20 K"\r\n')
  assert.equal(table.get(1234), 'python.exe')
  assert.equal(table.get(5678), 'node, tool.exe')
})

test('classify / isKillable 安全口径', () => {
  assert.equal(classify('python.exe', '').type, 'python')
  assert.equal(classify('node.exe', '').type, 'node')
  assert.equal(classify('cloudflared.exe', '').type, 'cloudflared')
  assert.equal(classify('System', '').type, 'other')
  assert.equal(isKillable(1234, 'python.exe', classify('python.exe', '')), true)
  assert.equal(isKillable(1234, 'svchost.exe', classify('svchost.exe', '')), false)
  assert.equal(isKillable(0, 'python.exe', classify('python.exe', '')), false)
})

test('cloudflared 目标解析与 URL 提取', () => {
  assert.equal(parseCfTarget('cloudflared tunnel --url http://127.0.0.1:8080 --no-autoupdate'), 'http://127.0.0.1:8080')
  assert.equal(parseCfTarget('cloudflared tunnel --url=http://127.0.0.1:3000'), 'http://127.0.0.1:3000')
  assert.equal(extractTrycloudflareUrl('INF https://abc-123.trycloudflare.com'), 'https://abc-123.trycloudflare.com')
  assert.equal(validateTunnelTarget('http://127.0.0.1:8080').ok, true)
  assert.equal(validateTunnelTarget('http://127.0.0.1').ok, false)
  assert.equal(validateTunnelTarget('ftp://127.0.0.1:21').ok, false)
})

test('hintFromWindowsCmdline 跳过 exe 路径与选项', () => {
  assert.equal(hintFromWindowsCmdline('"C:\\Python312\\python.exe" app.py --port 8000'), 'app.py')
  assert.equal(hintFromWindowsCmdline('"C:\\Python312\\python.exe" -m http.server 8000'), 'http.server')
})
