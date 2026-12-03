param(
  [string]$Repo = "dismasted-826/agy-projects-plugin-manager",
  [string]$Branch = "main",
  [string]$PluginsDir = ""
)

$ErrorActionPreference = "Stop"

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  throw "Node.js >= 20 is required. Please install Node.js first."
}

$geminiDir = if ($env:AGY_GEMINI_DIR) { $env:AGY_GEMINI_DIR } else { Join-Path $HOME ".gemini" }
$targetRoot = if ($PluginsDir) { $PluginsDir } elseif ($env:AGY_PLUGINS_DIR) { $env:AGY_PLUGINS_DIR } else { Join-Path $geminiDir "config\plugins" }
$dest = Join-Path $targetRoot "agy-projects-plugin-manager"

$tmpDir = Join-Path ([System.IO.Path]::GetTempPath()) ("agy-pm-install-" + [System.Guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Force -Path $tmpDir | Out-Null

try {
  $zipUrl = "https://github.com/$Repo/archive/refs/heads/$Branch.zip"
  $zipPath = Join-Path $tmpDir "repo.zip"
  Write-Host "Downloading $zipUrl ..."
  Invoke-WebRequest -Uri $zipUrl -OutFile $zipPath -UseBasicParsing
  Expand-Archive -Path $zipPath -DestinationPath $tmpDir -Force

  $extracted = Get-ChildItem -Directory $tmpDir | Select-Object -First 1
  if (-not $extracted) { throw "Failed to extract archive." }

  if (-not (Test-Path (Join-Path $extracted.FullName "dist\server.mjs")) -or -not (Test-Path (Join-Path $extracted.FullName "dist\app.html"))) {
    Write-Host "Building plugin bundle..."
    Push-Location $extracted.FullName
    npm install
    npm run build
    Pop-Location
  }

  foreach ($req in @("plugin.json", "mcp_config.json", "dist\server.mjs", "dist\app.html")) {
    if (-not (Test-Path (Join-Path $extracted.FullName $req))) {
      throw "Incomplete plugin bundle: missing required file '$req'. Existing installation was NOT modified."
    }
  }

  New-Item -ItemType Directory -Force -Path $dest | Out-Null
  foreach ($item in @("plugin.json", "mcp_config.json", "README.md", "LICENSE", "assets", "dist")) {
    $src = Join-Path $extracted.FullName $item
    $target = Join-Path $dest $item
    if (Test-Path $src) {
      if (Test-Path $target) {
        Remove-Item -Path $target -Recurse -Force
      }
      Copy-Item -Path $src -Destination $target -Recurse -Force
    }
  }

  Write-Host "Successfully installed AGY Projects Plugin Manager to: $dest"
  Write-Host "Open the side pane '+' menu or left sidebar in Antigravity to launch 'Plugin Manager'."
} finally {
  Remove-Item -Recurse -Force $tmpDir -ErrorAction SilentlyContinue
}
