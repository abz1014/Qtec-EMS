#Requires -Version 5.1
<#
.SYNOPSIS
  Cross-builds the collector for windows/amd64, linux/amd64 and linux/arm64 into dist/.
#>
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

if (-not (Test-Path (Join-Path $root 'cmd/collector'))) {
    Write-Host 'build: no cmd/collector yet - nothing to build.'
    exit 0
}

$version = 'dev'
try {
    $v = (& git describe --tags --always --dirty 2>$null)
    if ($LASTEXITCODE -eq 0 -and $v) { $version = $v.Trim() }
} catch { }
$ldflags = "-s -w -X main.version=$version"

$targets = @(
    @{ os = 'windows'; arch = 'amd64'; ext = '.exe' },
    @{ os = 'linux';   arch = 'amd64'; ext = '' },
    @{ os = 'linux';   arch = 'arm64'; ext = '' }
)

New-Item -ItemType Directory -Force -Path (Join-Path $root 'dist') | Out-Null
$env:CGO_ENABLED = '0'
foreach ($t in $targets) {
    $env:GOOS = $t.os
    $env:GOARCH = $t.arch
    $out = "dist/collector-$($t.os)-$($t.arch)$($t.ext)"
    Write-Host "build: $out (version $version)"
    & go build -trimpath -ldflags $ldflags -o $out ./cmd/collector
    if ($LASTEXITCODE -ne 0) { Write-Error "build failed for $($t.os)/$($t.arch)"; exit 1 }
}
Remove-Item Env:GOOS, Env:GOARCH -ErrorAction SilentlyContinue
Write-Host 'build: done.'
exit 0
