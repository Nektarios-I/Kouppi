# Use Node 20 for this PowerShell window. Newer versions break the database package.
#
# Usage (from the root of the repository):
#   . .\scripts\use-node20.ps1
#   pnpm install
#   pnpm dev
#
# The first time, it downloads Node from nodejs.org into .tools and checks the file.

$ErrorActionPreference = "Stop"
$name = "node-v20.20.2-win-x64"
$sha256 = "dc3700fdd57a63eedb8fd7e3c7baaa32e6a740a1b904167ff4204bc68ed8bf77"
$folder = Join-Path (Split-Path -Parent $PSScriptRoot) ".tools"
$node = Join-Path $folder $name

if (-not (Test-Path (Join-Path $node "node.exe"))) {
  New-Item -ItemType Directory -Force $folder | Out-Null
  $zip = Join-Path $folder "$name.zip"
  Invoke-WebRequest "https://nodejs.org/dist/v20.20.2/$name.zip" -OutFile $zip -UseBasicParsing
  if ((Get-FileHash $zip -Algorithm SHA256).Hash -ne $sha256) {
    Remove-Item $zip
    throw "The downloaded file is not the official Node 20. Nothing was installed."
  }
  Expand-Archive $zip -DestinationPath $folder -Force
  Remove-Item $zip
}

$env:Path = "$node;$env:Path"
if (-not (Test-Path (Join-Path $node "pnpm.cmd"))) { npm install -g pnpm@10.12.4 --prefix $node | Out-Null }
Write-Host "node $(node -v), pnpm $(pnpm -v)"
