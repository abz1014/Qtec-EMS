#Requires -Version 5.1
<#
.SYNOPSIS
  Cross-builds the collector (windows/amd64, linux/amd64, linux/arm64) and the
  emssim simulator (windows/amd64) into dist/.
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
    @{ cmd = 'collector'; os = 'windows'; arch = 'amd64'; ext = '.exe' },
    @{ cmd = 'collector'; os = 'linux';   arch = 'amd64'; ext = '' },
    @{ cmd = 'collector'; os = 'linux';   arch = 'arm64'; ext = '' },
    @{ cmd = 'emssim';    os = 'windows'; arch = 'amd64'; ext = '.exe' },
    @{ cmd = 'apihost';   os = 'windows'; arch = 'amd64'; ext = '.exe' }
)

New-Item -ItemType Directory -Force -Path (Join-Path $root 'dist') | Out-Null
$env:CGO_ENABLED = '0'
foreach ($t in $targets) {
    if (-not (Test-Path (Join-Path $root "cmd/$($t.cmd)"))) { continue }
    $env:GOOS = $t.os
    $env:GOARCH = $t.arch
    $out = "dist/$($t.cmd)-$($t.os)-$($t.arch)$($t.ext)"
    Write-Host "build: $out (version $version)"
    & go build -trimpath -ldflags $ldflags -o $out "./cmd/$($t.cmd)"
    if ($LASTEXITCODE -ne 0) {
        Remove-Item Env:GOOS, Env:GOARCH -ErrorAction SilentlyContinue
        Write-Error "build failed for $($t.cmd) $($t.os)/$($t.arch)"
        exit 1
    }
}
Remove-Item Env:GOOS, Env:GOARCH -ErrorAction SilentlyContinue
Write-Host 'build: done.'
exit 0
