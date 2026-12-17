[CmdletBinding()]
param(
    [switch]$ForLaunch,
    [switch]$SkipTests,
    [switch]$NoZip
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$project = Join-Path $root 'desktop\PotatoAgent.WebView\PotatoAgent.WebView.csproj'
$distDir = Join-Path $root 'dist'
$outDir = Join-Path $distDir 'PotatoAgent'
$exePath = Join-Path $outDir 'PotatoAgent.exe'
$stampPath = Join-Path $outDir '.build-stamp'
$buildDir = Join-Path $root 'build\desktop'
$publishDir = Join-Path $buildDir 'publish'

function Write-Step([string]$text) {
    Write-Host ""
    Write-Host "==> $text" -ForegroundColor Cyan
}

function Get-LatestWriteTimeUtc([string[]]$paths) {
    $latest = [datetime]::MinValue
    foreach ($p in $paths) {
        if (Test-Path -LiteralPath $p -PathType Container) {
            $items = Get-ChildItem -LiteralPath $p -File -Recurse -ErrorAction SilentlyContinue
        } else {
            $items = @(Get-Item -LiteralPath $p -ErrorAction SilentlyContinue)
        }
        foreach ($item in $items) {
            if ($null -ne $item -and $item.LastWriteTimeUtc -gt $latest) {
                $latest = $item.LastWriteTimeUtc
            }
        }
    }
    return $latest
}

$nodeCmd = Get-Command node -ErrorAction Stop
$nodeExe = $nodeCmd.Source
if (-not (Test-Path -LiteralPath $nodeExe)) {
    throw "node.exe was not found. Install Node.js 22 or newer first."
}
$dotnetCmd = Get-Command dotnet -ErrorAction Stop
$dotnetExe = $dotnetCmd.Source

$inputPaths = @(
    (Join-Path $root 'server.mjs'),
    (Join-Path $root 'package.json'),
    (Join-Path $root 'src'),
    (Join-Path $root 'public'),
    (Join-Path $root 'workspace'),
    (Join-Path $root 'desktop\PotatoAgent.WebView\Program.cs'),
    (Join-Path $root 'desktop\PotatoAgent.WebView\PotatoAgent.WebView.csproj'),
    (Join-Path $root 'desktop\PotatoAgent.WebView\app.manifest'),
    (Join-Path $root 'desktop\PotatoAgent.WebView\Assets\app.ico'),
    (Join-Path $root 'desktop\PACKAGE-README.txt')
)

if ($ForLaunch) {
    $fresh = $false
    if ((Test-Path -LiteralPath $exePath) -and (Test-Path -LiteralPath $stampPath) -and
        (Test-Path -LiteralPath (Join-Path $outDir 'app\server.mjs')) -and
        (Test-Path -LiteralPath (Join-Path $outDir 'node\node.exe'))) {
        $latestInput = Get-LatestWriteTimeUtc $inputPaths
        $stampTime = (Get-Item -LiteralPath $stampPath).LastWriteTimeUtc
        if ($latestInput -le $stampTime.AddSeconds(1)) { $fresh = $true }
    }
    if ($fresh) {
        Write-Host "Desktop build is already up to date: $exePath"
        exit 0
    }
}

$running = Get-Process -Name 'PotatoAgent' -ErrorAction SilentlyContinue
if ($running) {
    throw "PotatoAgent.exe is running. Close the desktop app before building."
}

if (-not $ForLaunch -and -not $SkipTests) {
    Write-Step 'Running unit and integration tests'
    Push-Location $root
    try {
        & $nodeExe --test test/unit
        $testCode = $LASTEXITCODE
    } finally {
        Pop-Location
    }
    if ($testCode -ne 0) { throw "Tests failed (exit code $testCode). Build aborted." }
}

Write-Step 'Publishing the self-contained WebView2 desktop host (win-x64)'
if (-not (Test-Path -LiteralPath $buildDir)) { New-Item -ItemType Directory -Force -Path $buildDir | Out-Null }
if (Test-Path -LiteralPath $publishDir) { Remove-Item -LiteralPath $publishDir -Recurse -Force }
New-Item -ItemType Directory -Force -Path $publishDir | Out-Null

& $dotnetExe publish $project -c Release -r win-x64 --self-contained true `
    -p:PublishSingleFile=true -p:IncludeNativeLibrariesForSelfExtract=true `
    -p:EnableCompressionInSingleFile=true -p:PublishReadyToRun=false `
    -p:DebugType=None -p:DebugSymbols=false -o $publishDir --nologo
if ($LASTEXITCODE -ne 0) { throw "dotnet publish failed (exit code $LASTEXITCODE)." }

$publishedExe = Join-Path $publishDir 'PotatoAgent.exe'
if (-not (Test-Path -LiteralPath $publishedExe)) { throw "Published executable was not found: $publishedExe" }

Write-Step 'Assembling dist\PotatoAgent'
if (-not (Test-Path -LiteralPath $distDir)) { New-Item -ItemType Directory -Force -Path $distDir | Out-Null }
if (Test-Path -LiteralPath $outDir) { Remove-Item -LiteralPath $outDir -Recurse -Force }
New-Item -ItemType Directory -Force -Path $outDir | Out-Null

Copy-Item -LiteralPath $publishedExe -Destination $exePath
$appDir = Join-Path $outDir 'app'
New-Item -ItemType Directory -Force -Path $appDir | Out-Null
foreach ($file in @('server.mjs', 'package.json')) {
    Copy-Item -LiteralPath (Join-Path $root $file) -Destination (Join-Path $appDir $file)
}
foreach ($dir in @('src', 'public')) {
    Copy-Item -LiteralPath (Join-Path $root $dir) -Destination (Join-Path $appDir $dir) -Recurse
}
Copy-Item -LiteralPath (Join-Path $root 'workspace') -Destination (Join-Path $appDir 'seed-workspace') -Recurse

$nodeOutDir = Join-Path $outDir 'node'
New-Item -ItemType Directory -Force -Path $nodeOutDir | Out-Null
Copy-Item -LiteralPath $nodeExe -Destination (Join-Path $nodeOutDir 'node.exe')
$nodeBaseDir = Split-Path -Parent $nodeExe
foreach ($license in @('LICENSE', 'LICENSE.txt', 'LICENSE.md')) {
    $licensePath = Join-Path $nodeBaseDir $license
    if (Test-Path -LiteralPath $licensePath) {
        Copy-Item -LiteralPath $licensePath -Destination (Join-Path $nodeOutDir 'NODE-LICENSE.txt')
        break
    }
}

Copy-Item -LiteralPath (Join-Path $root 'desktop\PACKAGE-README.txt') -Destination (Join-Path $outDir 'README.txt')

Set-Content -LiteralPath $stampPath -Value ((Get-Date).ToUniversalTime().ToString('o')) -Encoding ASCII

$nodeVersion = (& $nodeExe --version).Trim()
$exeSize = [math]::Round(((Get-Item -LiteralPath $exePath).Length / 1MB), 1)
$infoLines = @(
    'Potato Agent - WebView2 desktop build',
    ('Built at (UTC): ' + (Get-Date).ToUniversalTime().ToString('yyyy-MM-dd HH:mm:ss')),
    ('App version:    1.1.0'),
    ('Node.js:        ' + $nodeVersion + ' (bundled win-x64)'),
    ('Host:           .NET 8 self-contained win-x64 + Microsoft.Web.WebView2'),
    ('Host exe size:  ' + $exeSize + ' MB'),
    'Paths are relative to this package folder. User data is stored under %LOCALAPPDATA%\PotatoAgent.'
)
Set-Content -LiteralPath (Join-Path $distDir 'BUILD-INFO.txt') -Value $infoLines -Encoding UTF8

if (-not $ForLaunch -and -not $NoZip) {
    Write-Step 'Creating the redistributable zip package'
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $zipPath = Join-Path $distDir 'PotatoAgent-win-x64.zip'
    if (Test-Path -LiteralPath $zipPath) { Remove-Item -LiteralPath $zipPath -Force }
    [System.IO.Compression.ZipFile]::CreateFromDirectory(
        $outDir, $zipPath, [System.IO.Compression.CompressionLevel]::Optimal, $true)
    $hash = (Get-FileHash -LiteralPath $zipPath -Algorithm SHA256).Hash.ToLowerInvariant()
    Set-Content -LiteralPath (Join-Path $distDir 'PotatoAgent-win-x64.sha256') -Value ($hash + '  PotatoAgent-win-x64.zip') -Encoding ASCII
    Write-Host ("ZIP: " + $zipPath)
    Write-Host ("SHA256: " + $hash)
}

Write-Host ""
Write-Host 'BUILD OK' -ForegroundColor Green
Write-Host ("Desktop app: " + $exePath)
if (Test-Path -LiteralPath (Join-Path $distDir 'PotatoAgent-win-x64.zip')) {
    Write-Host ("Package:     " + (Join-Path $distDir 'PotatoAgent-win-x64.zip'))
}
