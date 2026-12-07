# 便携 zip 打包脚本（对标 SSM tools/release-portable.ps1）：
# 签名校验通过的主 exe + README-portable.md → zip。
# 用法：pwsh tools/release-portable.ps1 [-Exe <path>] [-Readme <path>] [-OutZip <path>]
# 前置：主 exe 必须已签名且通过 verify /pa（portable-wrapper.cmd 的复签流程负责）。
param(
  [string]$Exe = "src-tauri\target\release\sharoDevTools.exe",
  [string]$Readme = "tools\portable\README-portable.md",
  [string]$OutZip = ""
)
$ErrorActionPreference = "Stop"

$root = Split-Path -Parent $PSScriptRoot
$Exe = Join-Path $root $Exe
$Readme = Join-Path $root $Readme
if (-not $OutZip) {
  # 版本取自 tauri.conf.json，产物名与 SSM 同构：sharoDevTools-portable-<ver>.zip
  $conf = Get-Content (Join-Path $root "src-tauri\tauri.conf.json") -Raw | ConvertFrom-Json
  $OutZip = Join-Path $root ("src-tauri\target\release\bundle\portable\sharoDevTools-portable-" + $conf.version + ".zip")
}

foreach ($f in @($Exe, $Readme)) {
  if (-not (Test-Path $f)) { throw "缺少文件: $f" }
}

# 便携 zip 必须带已签名 exe（本机安全软件对未签名二进制的子树权限拦截已被实测证实）
$st = "C:\Users\Administrator\AppData\Local\electron-builder\Cache\winCodeSign-2.6.0\winCodeSign-2.6.0-5puky\windows-10\x64\signtool.exe"
if (-not (Test-Path $st)) { throw "signtool 不存在: $st" }
& $st verify /pa /q $Exe
if ($LASTEXITCODE -ne 0) { throw "主 exe 未通过签名校验（verify /pa 失败），请先经 scripts/portable-wrapper.cmd 复签。" }

$stage = Join-Path ([System.IO.Path]::GetTempPath()) ("sharo-portable-" + [guid]::NewGuid().ToString("N").Substring(0, 8))
New-Item -ItemType Directory -Path $stage | Out-Null
try {
  Copy-Item $Exe (Join-Path $stage "sharoDevTools.exe")
  Copy-Item $Readme (Join-Path $stage "README-portable.md")
  New-Item -ItemType Directory -Force -Path (Split-Path -Parent $OutZip) | Out-Null
  if (Test-Path $OutZip) { Remove-Item $OutZip -Force }
  Compress-Archive -Path (Join-Path $stage "*") -DestinationPath $OutZip -CompressionLevel Optimal
  Write-Output "PORTABLE_ZIP=$OutZip"
  Get-Item $OutZip | Select-Object FullName, Length, LastWriteTime | Format-List
} finally {
  Remove-Item $stage -Recurse -Force -ErrorAction SilentlyContinue
}
