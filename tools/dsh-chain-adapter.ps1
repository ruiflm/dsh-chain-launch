<#
.SYNOPSIS  dsh-chain-adapter.ps1 —— 把 chain-drive 的通用 CLI 契约翻译到 DSH headless profile
.DESCRIPTION
  chain-drive 以：
    run --dir <目录> --permission-mode <模式> --max-steps <N> -p --output-format json [--resume <会话>] <任务>
  调用本脚本；本脚本调用独立 DSH CLI 的 --profile headless，并把最终回复包装为末行 JSON。
  摘要（新建）经 stdin 传入；API Key 从 DSH 凭证库读取，不回显。
#>
$ErrorActionPreference = 'Stop'
$argsList = @($args)
if ($argsList.Count -gt 0 -and $argsList[0] -eq 'session' -and $argsList.Count -gt 1 -and $argsList[1] -eq 'list') {
  [Console]::Error.WriteLine('DSH headless 不提供 session list；请直接用 -New 或 -SessionId')
  exit 2
}
if ($argsList.Count -eq 0 -or $argsList[0] -ne 'run') {
  [Console]::Error.WriteLine('adapter: expected run ...')
  exit 1
}
$dir = $null; $mode = 'workspace-write'; $resume = $null; $taskParts = @()
for ($i = 1; $i -lt $argsList.Count; $i++) {
  $a = $argsList[$i]
  switch ($a) {
    '--dir' { $i++; $dir = $argsList[$i]; continue }
    '--permission-mode' { $i++; $mode = $argsList[$i]; continue }
    '--resume' { $i++; $resume = $argsList[$i]; continue }
    '--max-steps' { $i++; continue }
    '-p' { continue }
    '--print' { continue }
    '--output-format' { $i++; continue }
    'json' { continue }
    default { $taskParts += $a }
  }
}
if (-not $dir) { $dir = (Get-Location).Path }
$task = if ($resume) { $taskParts -join ' ' } else {
  $reader = New-Object IO.StreamReader([Console]::OpenStandardInput(), [Text.Encoding]::UTF8)
  $reader.ReadToEnd()
}
if (-not $task -or $task.Trim().Length -eq 0) {
  [Console]::Error.WriteLine('adapter: empty task')
  exit 1
}

$credPath = Join-Path $env:USERPROFILE '.dsh\.credentials.yaml'
if (-not $env:DEEPSEEK_API_KEY -and (Test-Path -LiteralPath $credPath)) {
  $cred = [IO.File]::ReadAllText($credPath)
  $m = [regex]::Match($cred, '(?m)^\s*DEEPSEEK_API_KEY:\s*(\S+)\s*$')
  if ($m.Success) { $env:DEEPSEEK_API_KEY = $m.Groups[1].Value }
}
if (-not $env:DEEPSEEK_API_KEY) {
  [Console]::Error.WriteLine('adapter: DEEPSEEK_API_KEY not found in credential store')
  exit 3
}
$env:DSH_HOME = if ($env:CHAIN_LAUNCH_DSH_HOME) { $env:CHAIN_LAUNCH_DSH_HOME } else { Join-Path (Split-Path $PSScriptRoot -Parent) 'dsh-home' }

$node = if ($env:CHAIN_LAUNCH_NODE) { $env:CHAIN_LAUNCH_NODE } else { (Get-Command node -ErrorAction SilentlyContinue).Source }
$bin = $env:CHAIN_LAUNCH_DSH_BIN
if (-not $node -or -not $bin -or -not (Test-Path -LiteralPath $bin)) {
  [Console]::Error.WriteLine('adapter: DSH CLI runtime not found')
  exit 3
}

$dshArgs = @('--profile', 'headless', '--permission-mode', $mode)
if ($resume) { $dshArgs += @('--session-id', $resume, $task) }
else { $dshArgs += @('-') }

$psi = New-Object System.Diagnostics.ProcessStartInfo
$psi.FileName = $node
$psi.Arguments = '"' + $bin + '" ' + ((($dshArgs | ForEach-Object { '"' + ($_ -replace '"','\"') + '"' }) -join ' '))
$psi.UseShellExecute = $false
$psi.RedirectStandardOutput = $true
$psi.RedirectStandardError = $true
$psi.RedirectStandardInput = (-not $resume)
$psi.WorkingDirectory = $dir
$psi.StandardOutputEncoding = [Text.Encoding]::UTF8
$psi.StandardErrorEncoding = [Text.Encoding]::UTF8
$p = New-Object System.Diagnostics.Process
$p.StartInfo = $psi
[void]$p.Start()
if (-not $resume) {
  $b = [Text.Encoding]::UTF8.GetBytes($task)
  $p.StandardInput.BaseStream.Write($b, 0, $b.Length)
  $p.StandardInput.BaseStream.Flush(); $p.StandardInput.Close()
}
$outTask = $p.StandardOutput.ReadToEndAsync()
$errTask = $p.StandardError.ReadToEndAsync()
$p.WaitForExit()
$stdout = ''; $stderr = ''
try { $stdout = $outTask.Result } catch {}
try { $stderr = $errTask.Result } catch {}
if ($stderr) { [Console]::Error.Write($stderr) }
$code = $p.ExitCode
$obj = @{
  type = 'result'
  subtype = $(if ($code -eq 0) { 'success' } else { 'error' })
  is_error = ($code -ne 0)
  result = $stdout.Trim()
  exit = $code
}
$obj | ConvertTo-Json -Compress -Depth 4
exit $code
