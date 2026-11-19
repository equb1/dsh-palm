param(
  [string]$DshHome = $(if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $env:USERPROFILE '.dsh' }),
  [int]$Port = 8787
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$pluginDest = Join-Path $DshHome 'plugins\dsh-plugin-palm'
$profileDir = Join-Path $DshHome 'profiles\web'
$patchFile = Join-Path $profileDir 'cordis.patch.yml'

New-Item -ItemType Directory -Force -Path $pluginDest | Out-Null
New-Item -ItemType Directory -Force -Path $profileDir | Out-Null

foreach ($file in @('package.json', 'index.cjs')) {
  $src = Join-Path $PSScriptRoot $file
  if (-not (Test-Path $src)) { throw "缺少插件文件: $src" }
  Copy-Item -Force $src (Join-Path $pluginDest $file)
}

$bridgeSrc = @(
  (Join-Path $PSScriptRoot 'dsh-palm-bridge.cjs'),
  (Join-Path (Split-Path -Parent (Split-Path -Parent $PSScriptRoot)) 'dist\dsh-palm-bridge.cjs')
) | Where-Object { Test-Path $_ } | Select-Object -First 1

if ($bridgeSrc) {
  Copy-Item -Force $bridgeSrc (Join-Path $pluginDest 'dsh-palm-bridge.cjs')
}

$relOrAbs = $pluginDest.Replace('\', '/')
if (Test-Path $patchFile) {
  $raw = Get-Content -Raw -Path $patchFile -Encoding UTF8
  if ($raw -notmatch 'dsh-plugin-palm') {
    $entry = "`n- $($relOrAbs):`n    port: $Port`n"
    Add-Content -Path $patchFile -Value $entry -Encoding UTF8
  }
} else {
  Set-Content -Path $patchFile -Value "- $($relOrAbs):`n    port: $Port`n" -Encoding UTF8
}

Write-Host "✅ 已安装 Crabstack (dsh-plugin-palm) 到: $pluginDest" -ForegroundColor Green
Write-Host "   已注册到桌面版配置: $patchFile"
Write-Host "   下次打开桌面版 DeepSeek 时将自动开启手机配对与局域网发现，无需手动运行终端脚本。"
