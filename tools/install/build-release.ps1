#Requires -Version 5.1
<#
.SYNOPSIS
  Builds an installable release folder: collector.exe, apihost.exe, the API with its production node_modules,
  the built web app, meter templates, database scripts and migrations, and the install scripts. Plan item D-1.
.DESCRIPTION
  Run on a build PC (needs git, Go, Node.js 22, pnpm). The result is a folder you copy to the site PC and run
  install.ps1 or upgrade.ps1 from. It has VERSION.json and SHA256SUMS, which the installer checks.
  Nothing is installed or changed on this PC except the output folder (and build output folders of the repo).
.PARAMETER OutDir
  Where to write the release folder. Must not exist or must be empty.
.PARAMETER SkipBuild
  Use the build output that already exists (apps\api\dist, apps\web\dist) instead of building it again.
.EXAMPLE
  .\build-release.ps1 -OutDir D:\Releases\ems-2026-12-16
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][string]$OutDir,
    [switch]$SkipBuild
)
$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$out = [IO.Path]::GetFullPath($OutDir)
if ((Test-Path $out) -and @(Get-ChildItem -LiteralPath $out -Force).Count -gt 0) { throw "output folder is not empty: $out" }
$null = New-Item -ItemType Directory -Force -Path $out
$out = (Get-Item -LiteralPath $out).FullName   # long form, so relative names in SHA256SUMS are right

function Invoke-Checked([string]$What, [scriptblock]$Do) {
    Write-Host "build: $What"
    # Windows PowerShell 5.1 turns native stderr text (warnings) into errors under 'Stop'; only the exit code counts.
    $prev = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
    try { & $Do 2>&1 | ForEach-Object { "$_" } | Select-Object -Last 3 } finally { $ErrorActionPreference = $prev }
    if ($LASTEXITCODE -ne 0) { throw "$What failed (exit $LASTEXITCODE)" }
}

Push-Location $repo
try {
    $commit = (& git rev-parse --short HEAD).Trim()
    $dirty = if ((& git status --porcelain -- . ':!demo-run' ':!.claude') ) { '-dirty' } else { '' }
    $version = ((& git describe --tags --always --dirty 2>$null) -join '').Trim()
    if (-not $version) { $version = "$commit$dirty" }

    if (-not $SkipBuild) {
        Invoke-Checked 'pnpm install' { pnpm install --frozen-lockfile }
        Invoke-Checked 'contracts' { pnpm --filter '@qtech-ems/contracts' build }
        Invoke-Checked 'api' { pnpm --filter '@qtech-ems/api' build }
        Invoke-Checked 'web' { pnpm --filter '@qtech-ems/web' build }
    }
    foreach ($f in 'apps\api\dist\main.js', 'apps\web\dist\index.html') { if (-not (Test-Path (Join-Path $repo $f))) { throw "missing build output: $f" } }

    # Go programs (windows/amd64, same flags as edge/collector/scripts/build.ps1)
    $null = New-Item -ItemType Directory -Force -Path (Join-Path $out 'bin')
    $env:CGO_ENABLED = '0'; $env:GOOS = 'windows'; $env:GOARCH = 'amd64'
    try {
        Push-Location (Join-Path $repo 'edge\collector')
        foreach ($c in 'collector', 'apihost') {
            Invoke-Checked "go build $c" { go build -trimpath -ldflags "-s -w -X main.version=$version" -o (Join-Path $out "bin\$c.exe") "./cmd/$c" }
        }
        Pop-Location
    } finally { Remove-Item Env:GOOS, Env:GOARCH, Env:CGO_ENABLED -ErrorAction SilentlyContinue }

    # API with production dependencies only (pnpm deploy). "hoisted" gives a plain node_modules folder with real
    # files: pnpm's default layout uses junctions with absolute targets, which break when the folder is copied.
    $api = Join-Path $out 'api'
    $env:npm_config_node_linker = 'hoisted'
    try { Invoke-Checked 'pnpm deploy (api, production dependencies)' { pnpm --filter '@qtech-ems/api' deploy --prod --legacy $api } }
    finally { Remove-Item Env:npm_config_node_linker -ErrorAction SilentlyContinue }
    # keep only what runs
    foreach ($x in Get-ChildItem -LiteralPath $api -Force) {
        if ($x.Name -notin 'dist', 'node_modules', 'package.json', 'openapi.yaml') { Remove-Item -LiteralPath $x.FullName -Recurse -Force }
    }
    if (@(Get-ChildItem -LiteralPath $api -Recurse -Force | Where-Object { $_.LinkType -in 'Junction', 'SymbolicLink' }).Count -gt 0) { throw 'the API folder contains junctions or symbolic links; it would not survive a copy' }

    Copy-Item -LiteralPath (Join-Path $repo 'apps\web\dist') -Destination (Join-Path $out 'web') -Recurse
    Copy-Item -LiteralPath (Join-Path $repo 'edge\collector\templates') -Destination (Join-Path $out 'templates') -Recurse
    $null = New-Item -ItemType Directory -Force -Path (Join-Path $out 'db')
    Copy-Item -LiteralPath (Join-Path $repo 'db\migrations') -Destination (Join-Path $out 'db\migrations') -Recurse
    Copy-Item -LiteralPath (Join-Path $repo 'db\scripts') -Destination (Join-Path $out 'db\scripts') -Recurse
    $null = New-Item -ItemType Directory -Force -Path (Join-Path $out 'config')
    Copy-Item -Path (Join-Path $repo 'edge\collector\config\site*.example.yaml') -Destination (Join-Path $out 'config')
    $null = New-Item -ItemType Directory -Force -Path (Join-Path $out 'install')
    foreach ($f in 'install.ps1', 'upgrade.ps1', 'uninstall.ps1', 'lib.ps1', 'ems-cli.ps1') {
        Copy-Item -LiteralPath (Join-Path $PSScriptRoot $f) -Destination (Join-Path $out "install\$f")
    }
    Copy-Item -LiteralPath (Join-Path $repo 'docs\ops\install.md') -Destination (Join-Path $out 'INSTALL.md')

    $info = [ordered]@{ version = $version; commit = "$commit$dirty"; built = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ'); node = '>=22' }
    [IO.File]::WriteAllText((Join-Path $out 'VERSION.json'), (($info | ConvertTo-Json) + "`n"), (New-Object Text.UTF8Encoding($false)))

    Write-Host 'build: SHA256SUMS'
    $lines = foreach ($f in Get-ChildItem -LiteralPath $out -Recurse -File | Sort-Object FullName) {
        $rel = $f.FullName.Substring($out.Length).TrimStart('\')
        if ($rel -eq 'SHA256SUMS') { continue }
        '{0}  {1}' -f (Get-FileHash -LiteralPath $f.FullName -Algorithm SHA256).Hash, $rel
    }
    [IO.File]::WriteAllText((Join-Path $out 'SHA256SUMS'), (($lines -join "`n") + "`n"), (New-Object Text.UTF8Encoding($false)))
    Write-Host "build: done. Release $version in $out"
} finally { Pop-Location }
