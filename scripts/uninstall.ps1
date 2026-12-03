param(
  [string]$Repo = "dismasted-826/agy-projects-plugin-manager",
  [string]$Branch = "main",
  [switch]$DryRun
)

$ErrorActionPreference = "Stop"

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  throw "Node.js >= 20 is required."
}

$geminiDir = if ($env:AGY_GEMINI_DIR) { $env:AGY_GEMINI_DIR } else { Join-Path $HOME ".gemini" }
$pluginsDir = if ($env:AGY_PLUGINS_DIR) { $env:AGY_PLUGINS_DIR } else { Join-Path $geminiDir "config\plugins" }
$localRunner = Join-Path $pluginsDir "agy-projects-plugin-manager\dist\uninstall.mjs"

$nodeArgs = @()
if ($DryRun) { $nodeArgs += "--dry-run" }

$tmpScript = $null
try {
  if (Test-Path $localRunner) {
    # Copy to temp first so deleting the plugin directory never hits a self-file lock on Windows
    $tmpScript = Join-Path ([System.IO.Path]::GetTempPath()) ("agy-pm-uninstall-" + [System.Guid]::NewGuid().ToString("N") + ".mjs")
    Copy-Item -Path $localRunner -Destination $tmpScript -Force
  } else {
    $url = "https://raw.githubusercontent.com/$Repo/$Branch/dist/uninstall.mjs"
    $tmpScript = Join-Path ([System.IO.Path]::GetTempPath()) ("agy-pm-uninstall-" + [System.Guid]::NewGuid().ToString("N") + ".mjs")
    Write-Host "Fetching uninstaller from $url ..."
    Invoke-WebRequest -Uri $url -OutFile $tmpScript -UseBasicParsing
  }

  & node $tmpScript @nodeArgs
} finally {
  if ($tmpScript -and (Test-Path $tmpScript)) {
    Remove-Item -Force $tmpScript -ErrorAction SilentlyContinue
  }
}
