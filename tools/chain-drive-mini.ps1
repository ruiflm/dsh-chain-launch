<#
.SYNOPSIS  chain-drive-mini.ps1 —— 链式启动最小驱动（零路径依赖，仅适配 DSH headless）
.DESCRIPTION
  只做三件事：列会话 / 驱动一轮 / 判结果。所有外部路径都来自参数，脚本内无硬编码。
  适配：任何满足"摘要走 stdin、stdout 末行 JSON、退出码非 0 表示未成功"的 AI CLI。
  退出码：0 成功；1 参数错；2 会话不存在/探测失败；3 执行失败；5 超时；6 预算耗尽（有产出，可续跑）
#>
param(
  [Parameter(Mandatory=$true)][string]$ProjectDir,
  [string]$SessionId,
  [string]$Task,
  [switch]$New,
  [string]$SummaryFile,
  [switch]$List,
  [string]$Cli = '',
  [ValidateSet('read-only','workspace-write','danger-full-access')][string]$PermissionMode = 'workspace-write',
  [int]$MaxSteps = 40,
  [int]$TimeoutSec = 600,
  [string]$OutDir,
  [switch]$DryRun
)
$ErrorActionPreference = 'Stop'
if (-not $Cli) { $Cli = if ($env:CHAIN_LAUNCH_CLI) { $env:CHAIN_LAUNCH_CLI } else { Join-Path $PSScriptRoot 'dsh-chain-adapter.ps1' } }
if (-not $OutDir) { $OutDir = Join-Path $ProjectDir '_dispatch\chain-runs' }
$stamp = (Get-Date -Format 'yyyyMMdd-HHmmss') + '-' + (Get-Random -Minimum 1000 -Maximum 9999)
$logPath = Join-Path $OutDir ('run-' + $stamp + '.json')

function Invoke-Cli([string[]]$Argv, [string]$StdIn, [int]$Timeout) {
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $argLine = (($Argv | ForEach-Object { '"' + ($_ -replace '"','\"') + '"' }) -join ' ')
  if ($Cli -match '\.ps1$') {
    $psi.FileName = 'powershell.exe'
    $psi.Arguments = '-NoProfile -ExecutionPolicy Bypass -File "' + $Cli + '" ' + $argLine
  } elseif ($Cli -match '\.cmd$|\.bat$') {
    $psi.FileName = 'cmd.exe'
    $psi.Arguments = '/d /c ""' + $Cli + '" ' + $argLine + '"'
  } else {
    $psi.FileName = $Cli
    $psi.Arguments = $argLine
  }
  $psi.UseShellExecute = $false
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $true
  $psi.RedirectStandardInput = [bool]$StdIn
  $psi.WorkingDirectory = $ProjectDir
  $psi.StandardOutputEncoding = [Text.Encoding]::UTF8
  $psi.StandardErrorEncoding = [Text.Encoding]::UTF8
  $p = New-Object System.Diagnostics.Process
  $p.StartInfo = $psi
  [void]$p.Start()
  if ($StdIn) {
    $b = [Text.Encoding]::UTF8.GetBytes($StdIn)
    $p.StandardInput.BaseStream.Write($b, 0, $b.Length)
    $p.StandardInput.BaseStream.Flush(); $p.StandardInput.Close()
  }
  $outTask = $p.StandardOutput.ReadToEndAsync()
  $errTask = $p.StandardError.ReadToEndAsync()
  $exited = $p.WaitForExit([int]($Timeout * 1000))
  if (-not $exited) { try { $p.Kill() } catch {}; [void]$p.WaitForExit(3000) }
  $out = ''; $err = ''
  try { if ($outTask.Wait(3000)) { $out = $outTask.Result } } catch {}
  try { if ($errTask.Wait(3000)) { $err = $errTask.Result } } catch {}
  return [pscustomobject]@{ TimedOut = (-not $exited); ExitCode = $(if ($exited) { $p.ExitCode } else { -1 }); StdOut = $out; StdErr = $err }
}

if ($List) {
  $r = Invoke-Cli @('session','list','--json','--dir',$ProjectDir) $null 60
  if ($r.ExitCode -ne 0) { Write-Host '[ERR] session list 失败（不支持会话列表时可跳过 -List，直接用 -New）'; exit 2 }
  Write-Host $r.StdOut
  exit 0
}

if (-not $SessionId -and -not $New) { Write-Host '[ERR] 需给 -List / -New / -SessionId'; exit 1 }

if ($New) {
  $summary = if ($SummaryFile) {
    if (-not (Test-Path -LiteralPath $SummaryFile)) { Write-Host ('[ERR] 摘要文件不存在: ' + $SummaryFile); exit 1 }
    [IO.File]::ReadAllText($SummaryFile, [Text.Encoding]::UTF8)
  } else { $Task }
  if (-not $summary) { Write-Host '[ERR] -New 需 -SummaryFile 或 -Task'; exit 1 }
  $bytes = [Text.Encoding]::UTF8.GetByteCount($summary)
  if ($bytes -gt 5120) { Write-Host ('[ERR] 摘要 ' + $bytes + ' B 超 5120 B'); exit 1 }
  $argv = @('run','--dir',$ProjectDir,'--permission-mode',$PermissionMode,'--max-steps',("" + $MaxSteps),'-p','--output-format','json')
  Write-Host ('=== 驱动（新建）摘要 ' + $bytes + ' B ===')
  Write-Host ('  ' + $Cli + ' ' + ($argv -join ' ') + '   <摘要经 stdin>')
  if ($DryRun) { Write-Host '  [DryRun] 未执行'; exit 0 }
  $t0 = Get-Date
  $r = Invoke-Cli $argv $summary $TimeoutSec
  $sec = [int]((Get-Date) - $t0).TotalSeconds
  $subtype = $null; $resultLen = 0
  if ($r.StdOut) {
    try {
      $oj = ($r.StdOut -split "`n" | Where-Object { $_.Trim().StartsWith('{') } | Select-Object -Last 1) | ConvertFrom-Json
      if ($oj.PSObject.Properties.Name -contains 'subtype') { $subtype = $oj.subtype }
      if ($oj.PSObject.Properties.Name -contains 'result') { $resultLen = ([string]$oj.result).Length }
    } catch {}
  }
  $phase = if ($r.TimedOut) { 'timeout' } elseif ($r.ExitCode -ne 0 -and $resultLen -gt 0) { 'partial' } elseif ($r.ExitCode -ne 0) { 'failed' } else { 'done' }
  New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
  [IO.File]::WriteAllText($logPath, (@{ phase=$phase; exit=$r.ExitCode; seconds=$sec; timeout=$r.TimedOut; summary_bytes=$bytes; subtype=$subtype; result_len=$resultLen } | ConvertTo-Json -Depth 4), (New-Object System.Text.UTF8Encoding($false)))
  Write-Host ('  phase=' + $phase + '  exit=' + $r.ExitCode + '  用时=' + $sec + 's')
  if ($r.StdOut) { $r.StdOut -split "`n" | Where-Object { $_.Trim() } | Select-Object -Last 5 | ForEach-Object { Write-Host ('  out: ' + $_.Trim()) } }
  if ($r.StdErr) { $r.StdErr -split "`n" | Where-Object { $_.Trim() } | Select-Object -Last 5 | ForEach-Object { Write-Host ('  err: ' + $_.Trim()) } }
  Write-Host ('  日志: ' + $logPath)
  if ($r.TimedOut) { exit 5 }
  if ($phase -eq 'partial') { exit 6 }
  if ($r.ExitCode -ne 0) { exit 3 }
  exit 0
}

$argv2 = @('run','--dir',$ProjectDir,'--resume',$SessionId,'--permission-mode',$PermissionMode,'--max-steps',("" + $MaxSteps),'-p','--output-format','json',$Task)
Write-Host ('=== 驱动（resume ' + $SessionId + '）===')
Write-Host ('  ' + $Cli + ' ' + ($argv2 -join ' '))
if ($DryRun) { Write-Host '  [DryRun] 未执行'; exit 0 }
$r2 = Invoke-Cli $argv2 $null $TimeoutSec
$r2.StdOut -split "`n" | Where-Object { $_.Trim() } | ForEach-Object { Write-Host ('  ' + $_.Trim()) }
Write-Host ('  exit=' + $r2.ExitCode + '  超时=' + $r2.TimedOut)
if ($r2.TimedOut) { exit 5 }
if ($r2.ExitCode -ne 0) { exit 3 }
exit 0
