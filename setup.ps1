# If Windows blocks this script, run: powershell -ExecutionPolicy Bypass -File .\setup.ps1
# Checks Node and git, offers to install a missing Node, then runs `npm run setup`. -CheckOnly: report only.
[CmdletBinding()]
param([switch]$CheckOnly)

$rerun = 'powershell -ExecutionPolicy Bypass -File .\setup.ps1'
$nodeLink = 'https://nodejs.org/en/download'
$ready = $true
# npm.cmd, not npm.ps1: the execution policy can block the .ps1 shim
$suffix = if ($env:OS -eq 'Windows_NT') { '.cmd' } else { '' }

function Test-Tool($name) { [bool](Get-Command $name -ErrorAction SilentlyContinue) }

# only a typed y is a yes (-ceq: -eq ignores case); without a console the answer is no
function Confirm-Run($command) {
  if ($CheckOnly -or [Console]::IsInputRedirected) { return $false }
  try { $answer = Read-Host "Run '$command' now? [y/N]" } catch { return $false }
  return $answer -ceq 'y'
}

if (-not (Test-Tool 'node')) {
  Write-Host 'missing: node (26 or newer)'
  if (Test-Tool 'winget') {
    Write-Host '  Install it with: winget install OpenJS.NodeJS.LTS'
    if (Confirm-Run 'winget install OpenJS.NodeJS.LTS') { winget install OpenJS.NodeJS.LTS } else { Write-Host '  Nothing was installed.' }
  } else {
    Write-Host "  Install it from $nodeLink"
  }
}
# a fresh install is not on this window's PATH yet: the rerun message covers it
if (Test-Tool 'node') {
  $version = ''
  # a node.exe that cannot start throws instead of setting an exit code
  try { $version = "$(node --version)" } catch { Write-Host "$_" }
  if (-not $version -or $LASTEXITCODE -ne 0) {
    Write-Host "broken: node is installed but does not run. See why with 'node --version', or reinstall it from $nodeLink"
    $ready = $false
  } elseif ($version -match '^v(\d+)\.' -and [int]$Matches[1] -ge 26) {
    Write-Host "ok: node $version"
  } else {
    Write-Host "too old: node $version, 26 or newer is needed. Upgrade it the way you installed it, or from $nodeLink"
    $ready = $false
  }
} else {
  $ready = $false
}

if (Test-Tool 'git') {
  Write-Host 'ok: git'
} else {
  Write-Host 'missing: git. Install it with: winget install Git.Git (or from https://git-scm.com/downloads)'
  $ready = $false
}

foreach ($tool in 'npm', 'npx') {
  if (-not (Test-Tool "$tool$suffix")) {
    Write-Host "missing: $tool. It comes with Node: $nodeLink"
    $ready = $false
  }
}

if (-not $ready) {
  Write-Host "Fix the items above (open a new terminal after installing), then run: $rerun"
  exit 1
}
if ($CheckOnly) {
  Write-Host 'Checks passed. Nothing was installed or started.'
  exit 0
}
Push-Location -LiteralPath $PSScriptRoot -ErrorAction Stop
try { & "npm$suffix" run setup } finally { Pop-Location }
exit $LASTEXITCODE
