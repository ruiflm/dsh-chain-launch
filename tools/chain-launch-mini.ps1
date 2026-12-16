<#
.SYNOPSIS  chain-launch-mini.ps1 —— 链式启动最小台账（零路径依赖）
.DESCRIPTION
  只做两件事：登记一跳 / 汇总状态。台账为 Markdown 表格，追加式。
  用法：
    chain-launch-mini.ps1 -Ledger <台账.md> -Append -Chain C-01 -Jump 1 -Doc "<派发件>" -Owner <承接方> -State 待回流 -Note "<判据>"
    chain-launch-mini.ps1 -Ledger <台账.md> -Status
#>
param(
  [Parameter(Mandatory=$true)][string]$Ledger,
  [switch]$Append,
  [switch]$Status,
  [string]$Chain = 'C-01',
  [string]$Jump = '1',
  [string]$Doc = '',
  [string]$Owner = '',
  [ValidateSet('待回流','已回流','已通报','已升级','已闭环','不纳入','冻结')][string]$State = '待回流',
  [string]$Note = '',
  [string]$CheckPoint = '',
  [string]$Driver = '-'
)
$ErrorActionPreference = 'Stop'
$enc = New-Object System.Text.UTF8Encoding($false)
$header = @(
  '# 链式启动台账',
  '',
  '> 追加式、零删除；状态变化就地注记（保留原值）。',
  '',
  '| 链 | 跳 | 派发件 | 承接方 | 状态 | 判据／证据 | 复检点 | 驱动方式 |',
  '|---|---|---|---|---|---|---|---|'
)
function Ensure-Ledger {
  if (-not (Test-Path -LiteralPath $Ledger)) {
    $dir = Split-Path $Ledger -Parent
    if ($dir -and -not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }
    [IO.File]::WriteAllText($Ledger, ($header -join "`r`n") + "`r`n", $enc)
  }
}
if ($Append) {
  if (-not $Doc) { Write-Host '[ERR] -Append 需 -Doc'; exit 1 }
  if (-not $Owner) { Write-Host '[ERR] -Append 需 -Owner'; exit 1 }
  $mutexName = 'Local\DSH-ChainLaunch-Ledger-Write'
  $mutex = New-Object System.Threading.Mutex($false, $mutexName)
  $ownsMutex = $false
  $exitCode = 0
  try {
    try { $ownsMutex = $mutex.WaitOne(15000) } catch [System.Threading.AbandonedMutexException] { $ownsMutex = $true }
    if (-not $ownsMutex) { throw 'timed out waiting for ledger write mutex' }
    Ensure-Ledger
    $esc = { param($v) (([string]$v) -replace "`r?`n", ' ' -replace '\|', '/').Trim() }
    $row = '| ' + (& $esc $Chain) + ' | ' + (& $esc $Jump) + ' | ' + (& $esc $Doc) + ' | ' + (& $esc $Owner) + ' | ' + (& $esc $State) + ' | ' + (& $esc $Note) + ' | ' + (& $esc $CheckPoint) + ' | ' + (& $esc $Driver) + ' |'
    $existing = [IO.File]::ReadAllText($Ledger, $enc)
    if (@($existing -split "`r?`n" | Where-Object { $_ -ceq $row }).Count -gt 0) {
      Write-Host ('[OK] 幂等跳过（已存在）: ' + $row)
    } else {
      $bytes = $enc.GetBytes($row + "`r`n")
      if ($bytes.Length -le 2 -or $bytes.Length -gt 100000) { throw ('invalid UTF-8 row length: ' + $bytes.Length) }
      $written = $false
      for ($attempt = 0; $attempt -lt 10; $attempt++) {
        try {
          $fs = [IO.File]::Open($Ledger, [IO.FileMode]::Append, [IO.FileAccess]::Write, [IO.FileShare]::Read)
          try { $fs.Write($bytes, 0, $bytes.Length); $fs.Flush($true) } finally { $fs.Dispose() }
          $written = $true
          break
        } catch {
          Start-Sleep -Milliseconds (100 * ($attempt + 1))
        }
      }
      if (-not $written) { throw 'ledger is locked after retries' }
      Write-Host ('[OK] 已登记: ' + $row)
    }
  } catch {
    Write-Host ('[ERR] 台账写入失败（未写入不完整行）: ' + $_.Exception.Message)
    $exitCode = 1
  } finally {
    if ($ownsMutex) { try { $mutex.ReleaseMutex() } catch {} }
    $mutex.Dispose()
  }
  exit $exitCode
}
if ($Status) {
  if (-not (Test-Path -LiteralPath $Ledger)) { Write-Host '[ERR] 台账不存在: ' + $Ledger; exit 1 }
  $rows = Get-Content -LiteralPath $Ledger -Encoding UTF8 | Where-Object { $_ -match '^\|\s*C-' }
  $stat = @{}
  foreach ($r in $rows) {
    $cells = $r.Trim('|').Split('|') | ForEach-Object { $_.Trim() }
    $st = $cells[4]
    if ($st) { $stat[$st] = 1 + $stat[$st] }
  }
  Write-Host ('台账: ' + $Ledger + '   行数=' + @($rows).Count)
  $stat.GetEnumerator() | Sort-Object Name | ForEach-Object { Write-Host ('  ' + $_.Key + ' = ' + $_.Value) }
  $open = 0
  foreach ($k in @('待回流','已升级')) { if ($stat.ContainsKey($k)) { $open += $stat[$k] } }
  Write-Host ('  开放（待回流/已升级）= ' + $open)
  exit 0
}
Write-Host '[ERR] 需 -Append 或 -Status'; exit 1
