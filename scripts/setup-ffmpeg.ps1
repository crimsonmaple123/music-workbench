[CmdletBinding()]
param(
    [string]$FfmpegPath = "",
    [switch]$Force,
    [switch]$Quiet
)

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"

# Pinned official Gyan.dev FFmpeg 9.1 full build.
$FfmpegVersion = "9.1-full_build"
$DownloadUrl = "https://www.gyan.dev/ffmpeg/builds/packages/ffmpeg-9.1-full_build.7z"
$ExpectedSha256 = "1a86f2c8b51b4990ae9a0b0f8bd4f345f5c79389d293ac3fda128a58ec507b16"

$RepoRoot = Split-Path -Parent $PSScriptRoot
$LibDir = Join-Path $RepoRoot "ALAC-Encoder\libs"
$LocalFfmpeg = Join-Path $LibDir "ffmpeg.exe"
$LocalFfprobe = Join-Path $LibDir "ffprobe.exe"

function Write-Info([string]$Message) {
    if (-not $Quiet) { Write-Host $Message }
}

function Get-CandidateFromValue([string]$Value, [string]$BaseName) {
    if ([string]::IsNullOrWhiteSpace($Value)) { return $null }
    $clean = $Value.Trim().Trim('"')
    if ([string]::IsNullOrWhiteSpace($clean)) { return $null }
    if (Test-Path -LiteralPath $clean -PathType Leaf) {
        return (Resolve-Path -LiteralPath $clean).Path
    }
    if (Test-Path -LiteralPath $clean -PathType Container) {
        foreach ($relative in @("bin\$BaseName.exe", "$BaseName.exe")) {
            $p = Join-Path $clean $relative
            if (Test-Path -LiteralPath $p -PathType Leaf) { return (Resolve-Path -LiteralPath $p).Path }
        }
    }
    return $null
}

function Get-PathExecutable([string]$Name) {
    $cmd = Get-Command $Name -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($cmd -and $cmd.Source -and (Test-Path -LiteralPath $cmd.Source -PathType Leaf)) {
        return (Resolve-Path -LiteralPath $cmd.Source).Path
    }
    return $null
}

function Get-ValidTool([string]$Exe, [string]$Kind) {
    if (-not $Exe -or -not (Test-Path -LiteralPath $Exe -PathType Leaf)) {
        return @{ Ok = $false; Reason = "not found" }
    }
    try {
        $lines = & $Exe -hide_banner -version 2>&1
        if ($LASTEXITCODE -ne 0) { return @{ Ok = $false; Reason = "exit code $LASTEXITCODE" } }
        $text = ($lines | Out-String)
        if ($text -notmatch "$Kind version") { return @{ Ok = $false; Reason = "unexpected -version output" } }
        $first = (($lines | Where-Object { $_ -match "$Kind version" } | Select-Object -First 1) -as [string]).Trim()
        return @{ Ok = $true; Version = $first }
    } catch {
        return @{ Ok = $false; Reason = $_.Exception.Message }
    }
}

function Get-ValidFfmpeg([string]$Exe) {
    $basic = Get-ValidTool $Exe "ffmpeg"
    if (-not $basic.Ok) { return $basic }
    try {
        $encoders = (& $Exe -hide_banner -encoders 2>&1 | Out-String)
        if ($LASTEXITCODE -ne 0) { return @{ Ok = $false; Reason = "cannot list encoders" } }
        if ($encoders -notmatch "(?m)^\s*\S+\s+alac\s") { return @{ Ok = $false; Reason = "missing ALAC encoder" } }
        if ($encoders -notmatch "(?m)^\s*\S+\s+mjpeg\s") { return @{ Ok = $false; Reason = "missing MJPEG encoder" } }
    } catch {
        return @{ Ok = $false; Reason = $_.Exception.Message }
    }
    return $basic
}

function Find-FfprobeFor([string]$FfmpegExe) {
    $sibling = Join-Path (Split-Path -Parent $FfmpegExe) "ffprobe.exe"
    if (Test-Path -LiteralPath $sibling -PathType Leaf) { return (Resolve-Path -LiteralPath $sibling).Path }
    foreach ($name in @("MW_FFPROBE", "MUSIC_WORKBENCH_FFPROBE", "FFPROBE_PATH")) {
        $p = Get-CandidateFromValue ([Environment]::GetEnvironmentVariable($name)) "ffprobe"
        if ($p) { return $p }
    }
    return Get-PathExecutable "ffprobe.exe"
}

function Test-Pair([string]$Label, [string]$FfmpegExe) {
    if (-not $FfmpegExe) { return $null }
    $ff = Get-ValidFfmpeg $FfmpegExe
    if (-not $ff.Ok) {
        Write-Info ("  skip {0}: {1} ({2})" -f $Label, $FfmpegExe, $ff.Reason)
        return $null
    }
    $probeExe = Find-FfprobeFor $FfmpegExe
    $fp = Get-ValidTool $probeExe "ffprobe"
    if (-not $fp.Ok) {
        Write-Info ("  skip {0}: ffprobe unavailable next to {1} ({2})" -f $Label, $FfmpegExe, $fp.Reason)
        return $null
    }
    return @{ Label = $Label; Ffmpeg = $FfmpegExe; Ffprobe = $probeExe; Version = $ff.Version; ProbeVersion = $fp.Version }
}

if (-not $Force) {
    $candidates = New-Object System.Collections.ArrayList
    if ($FfmpegPath) { [void]$candidates.Add(@{ Label = "-FfmpegPath"; Exe = (Get-CandidateFromValue $FfmpegPath "ffmpeg") }) }
    foreach ($name in @("MW_FFMPEG", "MUSIC_WORKBENCH_FFMPEG", "FFMPEG_PATH", "FFMPEG_HOME")) {
        $value = [Environment]::GetEnvironmentVariable($name)
        if ($value) { [void]$candidates.Add(@{ Label = "env:$name"; Exe = (Get-CandidateFromValue $value "ffmpeg") }) }
    }
    $pathFfmpeg = Get-PathExecutable "ffmpeg.exe"
    if ($pathFfmpeg) { [void]$candidates.Add(@{ Label = "PATH"; Exe = $pathFfmpeg }) }
    if (Test-Path -LiteralPath $LocalFfmpeg -PathType Leaf) {
        [void]$candidates.Add(@{ Label = "project libs"; Exe = $LocalFfmpeg })
    }

    foreach ($candidate in $candidates) {
        $found = Test-Pair $candidate.Label $candidate.Exe
        if ($found) {
            Write-Host "FFmpeg is ready - reusing existing installation (no download)."
            Write-Host ("  source : {0}" -f $found.Label)
            Write-Host ("  ffmpeg : {0}" -f $found.Ffmpeg)
            Write-Host ("  ffprobe: {0}" -f $found.Ffprobe)
            Write-Host ("  version: {0}" -f $found.Version)
            exit 0
        }
    }
}

Write-Host "No compatible system FFmpeg/FFprobe pair was found. Downloading pinned FFmpeg $FfmpegVersion ..."
$tempRoot = Join-Path $LibDir (".ffmpeg-download-" + [Guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $tempRoot -Force | Out-Null
try {
    $archive = Join-Path $tempRoot "ffmpeg-9.1-full_build.7z"
    $extractDir = Join-Path $tempRoot "extract"
    New-Item -ItemType Directory -Path $extractDir -Force | Out-Null
    Write-Host ("  URL   : {0}" -f $DownloadUrl)
    Write-Host "  Downloading about 75 MB ..."
    Invoke-WebRequest -Uri $DownloadUrl -OutFile $archive -UseBasicParsing

    $actualHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $archive).Hash.ToLowerInvariant()
    if ($actualHash -ne $ExpectedSha256) {
        throw "SHA-256 mismatch. expected=$ExpectedSha256 actual=$actualHash"
    }
    Write-Host "  SHA-256 verified."

    $tar = Join-Path $env:SystemRoot "System32\tar.exe"
    if (-not (Test-Path -LiteralPath $tar)) { throw "Windows tar.exe is required to extract the .7z archive." }
    & $tar -xf $archive -C $extractDir
    if ($LASTEXITCODE -ne 0) { throw "Archive extraction failed with exit code $LASTEXITCODE" }

    $newFfmpeg = Get-ChildItem -LiteralPath $extractDir -Recurse -Filter "ffmpeg.exe" -File |
        Where-Object { $_.Directory.Name -eq "bin" } | Select-Object -First 1
    if (-not $newFfmpeg) { throw "ffmpeg.exe not found in downloaded archive." }
    $newFfprobe = Join-Path $newFfmpeg.Directory.FullName "ffprobe.exe"
    if (-not (Test-Path -LiteralPath $newFfprobe -PathType Leaf)) { throw "ffprobe.exe not found in downloaded archive." }

    New-Item -ItemType Directory -Path $LibDir -Force | Out-Null
    Copy-Item -LiteralPath $newFfmpeg.FullName -Destination $LocalFfmpeg -Force
    Copy-Item -LiteralPath $newFfprobe -Destination $LocalFfprobe -Force

    $license = Get-ChildItem -LiteralPath $extractDir -Recurse -File -Filter "LICENSE" | Select-Object -First 1
    if ($license) { Copy-Item -LiteralPath $license.FullName -Destination (Join-Path $LibDir "FFMPEG_LICENSE.txt") -Force }

    $ff = Get-ValidFfmpeg $LocalFfmpeg
    $fp = Get-ValidTool $LocalFfprobe "ffprobe"
    if (-not $ff.Ok -or -not $fp.Ok) { throw "Downloaded binaries failed validation: $($ff.Reason) $($fp.Reason)" }
    Write-Host "FFmpeg installed successfully."
    Write-Host ("  ffmpeg : {0}" -f $LocalFfmpeg)
    Write-Host ("  ffprobe: {0}" -f $LocalFfprobe)
    Write-Host ("  version: {0}" -f $ff.Version)
    exit 0
} finally {
    if (Test-Path -LiteralPath $tempRoot) {
        try { [System.IO.Directory]::Delete($tempRoot, $true) } catch { }
    }
}
