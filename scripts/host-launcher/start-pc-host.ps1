param(
  [int]$Port = 8787,
  [switch]$NoPair,
  [switch]$InstallStartup,
  [switch]$UninstallStartup,
  [string]$BridgeUrl = $env:DSH_PALM_BRIDGE_URL
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$DefaultBridgeUrl = 'https://github.com/equb1/dsh-palm/releases/latest/download/dsh-palm-bridge.cjs'
if ([string]::IsNullOrWhiteSpace($BridgeUrl)) {
  $BridgeUrl = $DefaultBridgeUrl
}

$DataDir = Join-Path $env:USERPROFILE '.dsh-palm'
$CachedBridge = Join-Path $DataDir 'dsh-palm-bridge.cjs'
$StartupDir = [Environment]::GetFolderPath('Startup')
$StartupCmd = Join-Path $StartupDir 'dsh-palm-pc-host.cmd'

function Find-NodeExecutable {
  $cmd = Get-Command node -ErrorAction SilentlyContinue
  if ($cmd -and (Test-Path $cmd.Source)) {
    return $cmd.Source
  }

  $dshRuntimeRoot = Join-Path $env:USERPROFILE '.dsh\dsh-runtimes'
  if (Test-Path $dshRuntimeRoot) {
    $found = Get-ChildItem -Path $dshRuntimeRoot -Filter 'node.exe' -Recurse -ErrorAction SilentlyContinue |
      Where-Object { $_.FullName -match 'dependencies\\node' } |
      Select-Object -First 1
    if ($found) { return $found.FullName }
  }

  $candidates = @(
    (Join-Path $env:ProgramFiles 'nodejs\node.exe'),
    (Join-Path ${env:ProgramFiles(x86)} 'nodejs\node.exe'),
    (Join-Path $env:LOCALAPPDATA 'Programs\nodejs\node.exe')
  )
  foreach ($candidate in $candidates) {
    if ($candidate -and (Test-Path $candidate)) { return $candidate }
  }
  return $null
}

function Resolve-BridgeScript {
  $repoCandidate = Join-Path (Split-Path -Parent (Split-Path -Parent $PSScriptRoot)) 'dist\dsh-palm-bridge.cjs'
  $localCandidates = @(
    (Join-Path $PSScriptRoot 'dsh-palm-bridge.cjs'),
    $repoCandidate,
    $CachedBridge
  )
  foreach ($candidate in $localCandidates) {
    if ($candidate -and (Test-Path $candidate)) {
      return $candidate
    }
  }

  Write-Host "未找到本地 dsh-palm-bridge.cjs，正在下载到 $CachedBridge ..." -ForegroundColor Yellow
  New-Item -ItemType Directory -Force -Path $DataDir | Out-Null
  try {
    Invoke-WebRequest -Uri $BridgeUrl -OutFile $CachedBridge -UseBasicParsing
    return $CachedBridge
  } catch {
    Write-Host ""
    Write-Host "❌ 自动下载 dsh-palm-bridge.cjs 失败：$($_.Exception.Message)" -ForegroundColor Red
    Write-Host "请从项目 Release 下载 dsh-palm-bridge.cjs 并放在以下任一位置：" -ForegroundColor Yellow
    Write-Host "  1) 与本脚本同目录：$PSScriptRoot\dsh-palm-bridge.cjs"
    Write-Host "  2) 用户缓存目录：$CachedBridge"
    return $null
  }
}

if ($UninstallStartup) {
  if (Test-Path $StartupCmd) {
    Remove-Item -Force $StartupCmd
    Write-Host "✅ 已移除开机自启动：$StartupCmd" -ForegroundColor Green
  } else {
    Write-Host "ℹ️ 当前未设置开机自启动。" -ForegroundColor Cyan
  }
  exit 0
}

$scriptPath = $MyInvocation.MyCommand.Path
if ($InstallStartup) {
  New-Item -ItemType Directory -Force -Path $DataDir | Out-Null
  $targetPs1 = Join-Path $DataDir 'start-pc-host.ps1'
  if ($scriptPath -and ($scriptPath -ne $targetPs1)) {
    Copy-Item -Force $scriptPath $targetPs1
  }
  $extraArg = if ($NoPair) { ' -NoPair' } else { '' }
  $cmdBody = "@echo off`r`nstart `"dsh-palm PC Host`" /min powershell.exe -NoProfile -ExecutionPolicy Bypass -File `"$targetPs1`" -Port $Port$extraArg`r`n"
  Set-Content -Path $StartupCmd -Value $cmdBody -Encoding Ascii
  Write-Host "✅ 已安装开机自启动（登录后将最小化打开宿主终端，方便扫码）：" -ForegroundColor Green
  Write-Host "   $StartupCmd"
  exit 0
}

Write-Host ""
Write-Host "==================================================" -ForegroundColor Cyan
Write-Host "  dsh-palm 电脑宿主一键启动器 (Windows)" -ForegroundColor Cyan
Write-Host "==================================================" -ForegroundColor Cyan

$nodeExe = Find-NodeExecutable
if (-not $nodeExe) {
  Write-Host "❌ 未找到 Node.js，且未检测到 DeepSeek 客户端内置运行环境 (~/.dsh/dsh-runtimes)。" -ForegroundColor Red
  Write-Host "👉 请先安装并打开一次电脑版 DeepSeek，或安装 Node.js 20+ 后重试。" -ForegroundColor Yellow
  exit 1
}
Write-Host "使用运行时: $nodeExe" -ForegroundColor DarkGray

$bridgeFile = Resolve-BridgeScript
if (-not $bridgeFile) {
  exit 1
}

Write-Host "提示：若 Windows 弹出防火墙提示，请勾选【专用网络】并点击【允许访问】（需放行 TCP $Port 与 UDP 48788）。" -ForegroundColor DarkGray

$nodeArgs = @($bridgeFile, '--port', "$Port")
if ($NoPair) {
  $nodeArgs += '--no-pair'
}

& $nodeExe @nodeArgs
exit $LASTEXITCODE
