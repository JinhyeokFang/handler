$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true') { Write-Host 'This installs Handler for the current user. It only runs on GitHub Actions.'; exit 1 }
$env:HANDLER_CONFIG_DIR = Join-Path $env:RUNNER_TEMP 'handler config'
if ($env:RELEASE) { node scripts/package-desktop.mjs } else { node scripts/package-desktop.mjs --fast }
if ($LASTEXITCODE -ne 0) { exit 1 }
Get-ChildItem dist/*.exe, dist/*.zip | Format-Table Name, Length
$failed = 0
$base = Join-Path $env:LOCALAPPDATA 'Programs\Handler'
$installer = (Get-ChildItem dist/*.exe)[0].FullName
$run = Start-Process $installer -ArgumentList '/S' -Wait -PassThru
Write-Host "installer exit $($run.ExitCode)"
if ($run.ExitCode -ne 0) { $failed = 1 }
$userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
Write-Host "user PATH: $userPath"
$env:Path = "$userPath;$env:Path"
foreach ($shell in @({ powershell.exe -NoProfile -Command 'handler --version' }, { cmd.exe /d /c 'handler --version' }, { handler --version })) {
  $said = & $shell
  Write-Host "$shell -> $said"
  if ("$said" -notmatch '^handler \d') { $failed = 1 }
}
if (-not (Test-Path (Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\Handler.lnk'))) { Write-Host 'FAILED  no Start menu shortcut'; $failed = 1 }
if (Get-ChildItem ($userPath -split ';' | Where-Object { $_ -like '*Programs\Handler*' }) | Where-Object { $_.BaseName -ne 'handler' }) { Write-Host 'FAILED  PATH has more than the handler command'; $failed = 1 }
$standIn = Join-Path $env:RUNNER_TEMP 'stand-in claude'
New-Item -ItemType Directory -Force $standIn | Out-Null
Set-Content (Join-Path $standIn 'claude.cmd') "@echo off`r`necho stand-in claude %*" -Encoding ascii
$pathBefore = $env:Path
$system = "$env:SystemRoot\System32;$env:SystemRoot"
foreach ($case in @(@{ name = 'no Claude'; path = "$base\current\resources\bin;$system"; code = 127; says = '' }, @{ name = 'Claude after Handler'; path = "$base\current\resources\bin;$standIn;$system"; code = 0; says = 'stand-in claude --version' })) {
  $env:Path = $case.path
  $out = Join-Path $env:RUNNER_TEMP 'claude.txt'
  $asked = Start-Process "$base\current\resources\bin\claude.cmd" -ArgumentList '--version' -PassThru -NoNewWindow -RedirectStandardOutput $out
  $null = $asked.Handle
  $ended = $asked.WaitForExit(30000)
  $env:Path = $pathBefore
  $said = "$(Get-Content $out -Raw)".Trim()
  if ($ended -and $asked.ExitCode -eq $case.code -and $said -eq $case.says) { Write-Host "ok  claude, $($case.name): exit $($asked.ExitCode) $said" }
  else {
    if (-not $ended) { taskkill.exe /T /F /PID $asked.Id | Out-Null }
    Write-Host "FAILED  claude, $($case.name): ended $ended, exit $($asked.ExitCode), said $said"
    $failed = 1
  }
}
node .github/checks/check-installed.mjs --name windows --app "$base\current\Handler.exe" --cli "$base\current\resources\bin\handler.exe"
if ($LASTEXITCODE -ne 0) { $failed = 1 }
& "$base\current\resources\bin\handler.cmd" server stop
node .github/checks/check-update.mjs --name windows --current "$base\current"
if ($LASTEXITCODE -ne 0) { $failed = 1 }
Get-Content "$env:HANDLER_CONFIG_DIR\daemon.log" -Tail 40 -ErrorAction SilentlyContinue
$gone = Start-Process "$base\Uninstall Handler.exe" -ArgumentList '/S', "_?=$base" -Wait -PassThru
Write-Host "uninstaller exit $($gone.ExitCode)"
Get-ChildItem $base -Recurse -Depth 1 -ErrorAction SilentlyContinue | Select-Object FullName
if (Test-Path "$base\versions") { Write-Host 'FAILED  uninstalling left the app behind'; $failed = 1 }
if ([Environment]::GetEnvironmentVariable('Path', 'User') -like '*Programs\Handler*') { Write-Host 'FAILED  uninstalling left PATH'; $failed = 1 }
exit $failed
