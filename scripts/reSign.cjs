/**
 * Post-build signature guard: verify installers and re-sign if Authenticode
 * hash is broken (electron-builder can race with its own post-processing).
 * Usage: node scripts/reSign.cjs <releaseDir>
 */
const { execFileSync } = require('child_process')
const { join, basename } = require('path')
const { existsSync, readdirSync } = require('fs')

const releaseDir = process.argv[2] || 'release'
const localApp = process.env.LOCALAPPDATA || join(process.env.USERPROFILE, 'AppData/Local')
const st = join(localApp, 'electron-builder/Cache/winCodeSign-2.6.0/winCodeSign-2.6.0-5puky/windows-10/x64/signtool.exe')
const thumb = 'AAB01A6BBB5B4CDED4B5EFA33CF6C5D03FDE5AD3'

function psVerify(file) {
  try {
    const out = execFileSync('powershell', ['-NoProfile', '-Command',
      `(Get-AuthenticodeSignature '${file.replace(/'/g, "''")}').Status`], { encoding: 'utf8' })
    return out.trim()
  } catch { return 'Unknown' }
}

function reSign(file) {
  console.log(`[reSign] re-signing ${basename(file)}`)
  // No /tr: timestamp servers are flaky on this host and a failed timestamp
  // aborts signing. The dev cert is self-signed, so a timestamp adds no trust.
  execFileSync(st, ['sign', '/sha1', thumb,
    '/s', 'My', '/fd', 'sha256', '/d', 'sharoDevTools', file],
    { stdio: 'ignore' })
}

if (!existsSync(st)) { console.log('[reSign] signtool not found, skip'); process.exit(0) }
for (const f of readdirSync(releaseDir).filter(x => x.endsWith('.exe'))) {
  const full = join(releaseDir, f)
  const status = psVerify(full)
  console.log(`[reSign] ${f}: ${status}`)
  if (status === 'HashMismatch' || status === 'NotSigned') reSign(full)
}
