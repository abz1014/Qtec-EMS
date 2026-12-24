#Requires -Version 5.1
<#
.SYNOPSIS
  Builds an installable release folder: collector.exe, apihost.exe, the API with its production node_modules,
  the built web app, meter templates, database scripts and migrations, and the install scripts. Plan item D-1.
.DESCRIPTION
  Run on a build PC (needs git, Go, Node.js 22, pnpm). The result is a folder you copy to the site PC and run
  install.ps1 or upgrade.ps1 from. It has VERSION.json and SHA256SUMS, which the installer checks.
  Nothing is installed or changed on this PC except the output folder (and build output folders of the repo).

  Node.js is bundled (F-14, answer 156): node.exe of this PC (or -NodeExe) is copied to node\node.exe, so the site PC needs no
  Node.js of its own. Its major version must be the one in .nvmrc, and the exact version is written to VERSION.json
  ("bundledNode"). The exact Node.js version is pinned in
  tools\install\node-version.txt (answer H3). The version of the release is the git tag of HEAD (git describe --tags
  --exact-match) and is also written into the deployed api\package.json, so the API health check reports it (answer 193).
  A commit without a tag, or with local changes, is refused (answer H5).
.PARAMETER OutDir
  Where to write the release folder. Must not exist or must be empty.
.PARAMETER NodeExe
  The node.exe to bundle. Default: the node.exe on PATH. It must be a stand-alone Node.js (the nodejs.org zip or an install
  of it), and exactly the version in tools\install\node-version.txt.
.PARAMETER SkipBuild
  Refused: build output that is already there could be older than the tag.
.EXAMPLE
  .\build-release.ps1 -OutDir D:\Releases\ems-2026-12-16
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][string]$OutDir,
    [switch]$SkipBuild,
    [string]$NodeExe
)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'lib.ps1')   # shared helpers (version text, Node.js check)
Set-StrictMode -Off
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

# the Node.js to bundle: checked before anything is built
if (-not $NodeExe) { $nc = Get-Command node -ErrorAction SilentlyContinue; if ($nc) { $NodeExe = $nc.Source } }
if (-not $NodeExe -or -not (Test-Path -LiteralPath $NodeExe)) { throw 'node.exe to bundle not found: pass -NodeExe' }
$NodeExe = (Resolve-Path -LiteralPath $NodeExe).Path
$nodeVersion = (& $NodeExe --version).Trim()
$nodeProblem = Get-NodeVersionProblem $nodeVersion
if ($nodeProblem) { throw $nodeProblem }
$nvmrc = Join-Path $repo '.nvmrc'
if (Test-Path -LiteralPath $nvmrc) {
    $want = ((Get-Content -LiteralPath $nvmrc -TotalCount 1) -replace '^v', '').Trim().Split('.')[0]
    if ($nodeVersion -notmatch ('^v' + [regex]::Escape($want) + '\.')) { throw "bundled Node.js must be version $want.x (.nvmrc), but $NodeExe is $nodeVersion" }
}
$pinProblem = Get-NodePinProblem $nodeVersion (Get-Content -LiteralPath (Join-Path $PSScriptRoot 'node-version.txt') -TotalCount 1)
if ($pinProblem) { throw $pinProblem }

Push-Location $repo
try {
    $commit = (& git rev-parse --short HEAD).Trim()
    $dirty = if ((& git status --porcelain -- . ':!demo-run' ':!.claude') ) { '-dirty' } else { '' }
    # answer H5: untagged (or changed) source is not released; "no tag" makes git print an error and nothing else
    $prevEap = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
    try { $version = ((& git describe --tags --exact-match HEAD 2>$null) -join '').Trim() } finally { $ErrorActionPreference = $prevEap }
    $tagProblem = Get-ReleaseTagProblem $version ([bool]$dirty)
    if ($tagProblem) { throw $tagProblem }
    # build output of another commit would be released under this tag
    if ($SkipBuild) { throw '-SkipBuild is refused: a release is always built from the tagged source, never from output that is already there' }

    Invoke-Checked 'pnpm install' { pnpm install --frozen-lockfile }
    Invoke-Checked 'contracts' { pnpm --filter '@qtech-ems/contracts' build }
    Invoke-Checked 'api' { pnpm --filter '@qtech-ems/api' build }
    Invoke-Checked 'web' { pnpm --filter '@qtech-ems/web' build }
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

    # the version the API reports (answer 193): the release version, from the git tag
    $pkgFile = Join-Path $api 'package.json'
    [IO.File]::WriteAllText($pkgFile, (Set-PackageJsonVersion ([IO.File]::ReadAllText($pkgFile)) $version), (New-Object Text.UTF8Encoding($false)))

    # bundled Node.js (answer 156)
    $nodeOut = Join-Path $out 'node'
    $null = New-Item -ItemType Directory -Force -Path $nodeOut
    Copy-Item -LiteralPath $NodeExe -Destination (Join-Path $nodeOut 'node.exe')
    $nodeLicense = Join-Path (Split-Path -Parent $NodeExe) 'LICENSE'
    if (Test-Path -LiteralPath $nodeLicense) { Copy-Item -LiteralPath $nodeLicense -Destination (Join-Path $nodeOut 'LICENSE') }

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
    Copy-ReleaseDocs $repo $out
    $broken = @(Get-BrokenDocLinks $out)
    if ($broken.Count -gt 0) { throw ("documents of the release point to files that are not in it:`n    " + ($broken -join "`n    ")) }

    $info = [ordered]@{ version = $version; commit = "$commit$dirty"; built = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ'); node = '>=22'; bundledNode = $nodeVersion }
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
