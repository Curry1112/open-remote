$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

if (-not $IsWindows -or $env:GITHUB_ACTIONS -ne 'true' -or
    $env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or $env:RUNNER_OS -ne 'Windows') {
    throw 'Network core build requires a GitHub-hosted Windows runner.'
}

$upstreamCommit = '8428a89d2dabc94c97d370ec607c6ca142473626'
$protocSha256 = 'd7a207fb6eec0e4b1b6613be3b7d11905375b6fd1147a071116eb8e9f24ac53b'
$wintunSha256 = 'e5da8447dc2c320edc0fc52fa01885c103de8c118481f683643cacc3220dafce'
$repoPath = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$sourcePath = Join-Path $repoPath 'local/upstream-easytier-v2.6.4'
$patchPath = Join-Path $repoPath 'engines/network/easytier-windows.patch'
$outputPath = Join-Path $repoPath 'local/network-core'

$headCommit = & git -C $sourcePath rev-parse HEAD
if ($LASTEXITCODE -ne 0 -or $headCommit -cne $upstreamCommit) {
    throw 'EasyTier source commit does not match the pinned upstream commit.'
}
$sourceStatus = & git -C $sourcePath status --porcelain --untracked-files=all
if ($LASTEXITCODE -ne 0 -or $sourceStatus) {
    throw 'EasyTier source checkout must be clean.'
}
$patchStat = @(& git -C $sourcePath apply --numstat -- $patchPath)
if ($LASTEXITCODE -ne 0 -or $patchStat.Count -ne 1 -or
    $patchStat[0] -cnotmatch '^0\t[0-9]+\teasytier/src/instance/virtual_nic\.rs$') {
    throw 'Network core patch must only remove code from virtual_nic.rs.'
}
& git -C $sourcePath apply --check -- $patchPath
if ($LASTEXITCODE -ne 0) { throw 'Network core patch does not apply to the pinned source.' }

$wintunPath = Join-Path $sourcePath 'easytier/third_party/x86_64/wintun.dll'
if ((Get-FileHash -LiteralPath $wintunPath -Algorithm SHA256).Hash.ToLowerInvariant() -cne $wintunSha256) {
    throw 'Pinned Wintun SHA256 does not match.'
}
$signature = Get-AuthenticodeSignature -LiteralPath $wintunPath
if ($signature.Status -ne 'Valid' -or $null -eq $signature.SignerCertificate -or
    $signature.SignerCertificate.Subject -notmatch '(?:^|,\s*)CN=WireGuard LLC(?:,|$)') {
    throw 'Pinned Wintun must have a valid WireGuard LLC signature.'
}
if (Test-Path -LiteralPath $outputPath) {
    throw 'Network core output directory must not already exist.'
}
if ([string]::IsNullOrWhiteSpace($env:RUNNER_TEMP)) {
    throw 'GitHub runner temporary directory is required.'
}
$protocPath = Join-Path $env:RUNNER_TEMP 'open-remote-protoc-33.1'
if (Test-Path -LiteralPath $protocPath) {
    throw 'Network core protoc directory must not already exist.'
}

New-Item -ItemType Directory -Path $protocPath | Out-Null
$protocArchive = Join-Path $protocPath 'protoc-33.1-win64.zip'
Invoke-WebRequest -Uri 'https://github.com/protocolbuffers/protobuf/releases/download/v33.1/protoc-33.1-win64.zip' -OutFile $protocArchive
if ((Get-FileHash -LiteralPath $protocArchive -Algorithm SHA256).Hash.ToLowerInvariant() -cne $protocSha256) {
    throw 'Pinned protoc archive SHA256 does not match.'
}
Expand-Archive -LiteralPath $protocArchive -DestinationPath $protocPath
$env:PROTOC = Join-Path $protocPath 'bin/protoc.exe'
if (-not (Test-Path -LiteralPath $env:PROTOC -PathType Leaf)) {
    throw 'Verified protoc archive does not contain the compiler.'
}

& git -C $sourcePath apply -- $patchPath
if ($LASTEXITCODE -ne 0) { throw 'Network core patch application failed.' }
Push-Location -LiteralPath $sourcePath
try {
    & cargo +1.95.0 build --release --locked --target x86_64-pc-windows-msvc --package easytier --bin easytier-core --bin easytier-cli --features mimalloc
    if ($LASTEXITCODE -ne 0) { throw 'Pinned EasyTier core and CLI build failed.' }
} finally {
    Pop-Location
}

New-Item -ItemType Directory -Path $outputPath | Out-Null
foreach ($fileName in @('easytier-core.exe', 'easytier-cli.exe')) {
    Copy-Item -LiteralPath (Join-Path $sourcePath "target/x86_64-pc-windows-msvc/release/$fileName") -Destination (Join-Path $outputPath $fileName)
}
Copy-Item -LiteralPath $wintunPath -Destination (Join-Path $outputPath 'wintun.dll')
$fileHashes = [ordered]@{}
foreach ($fileName in @('easytier-core.exe', 'easytier-cli.exe', 'wintun.dll')) {
    $fileHashes[$fileName] = (Get-FileHash -LiteralPath (Join-Path $outputPath $fileName) -Algorithm SHA256).Hash.ToLowerInvariant()
}
if ($fileHashes['wintun.dll'] -cne $wintunSha256) {
    throw 'Copied Wintun SHA256 does not match.'
}
$manifest = [ordered]@{
    upstreamCommit = $upstreamCommit
    patchSha256 = (Get-FileHash -LiteralPath $patchPath -Algorithm SHA256).Hash.ToLowerInvariant()
    protocSha256 = $protocSha256
    files = $fileHashes
}
$manifest | ConvertTo-Json -Depth 3 | Set-Content -LiteralPath (Join-Path $outputPath 'build.json') -Encoding utf8NoBOM
Write-Host 'Built pinned EasyTier core and CLI with verified Wintun for the isolated runner smoke test.'
$vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio/Installer/vswhere.exe'
$visualStudio = & $vswhere -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
if ($LASTEXITCODE -ne 0 -or [string]::IsNullOrWhiteSpace($visualStudio)) { throw 'MSVC installation was not found for PE dependency diagnostics.' }
$msvc = Get-ChildItem -LiteralPath (Join-Path $visualStudio 'VC/Tools/MSVC') -Directory | Sort-Object { [version]$_.Name } -Descending | Select-Object -First 1
$dumpbin = Join-Path $msvc.FullName 'bin/Hostx64/x64/dumpbin.exe'
foreach ($fileName in @('easytier-core.exe', 'easytier-cli.exe')) {
    & $dumpbin /DEPENDENTS (Join-Path $outputPath $fileName)
    if ($LASTEXITCODE -ne 0) { throw 'Could not inspect the built PE dependencies.' }
}
