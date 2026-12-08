$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

if (-not $IsWindows -or $env:GITHUB_ACTIONS -ne 'true' -or
    $env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or $env:RUNNER_OS -ne 'Windows') {
    throw 'Network core build requires a GitHub-hosted Windows runner.'
}

$upstreamCommit = '8428a89d2dabc94c97d370ec607c6ca142473626'
$patchSha256 = '93a5dcffe1840d21a296f855e1af05d9ddd7dfcf97d21e04b404b1aadb584e7d'
$rustTunCommit = '12378839e7985283df0e4fb536b7137230356db5'
$rustTunPatchSha256 = 'dcf50176220d55351967e340012fb096b91390b4d831214d904b7d0b06ac04f9'
$protocSha256 = 'd7a207fb6eec0e4b1b6613be3b7d11905375b6fd1147a071116eb8e9f24ac53b'
$wintunSha256 = 'e5da8447dc2c320edc0fc52fa01885c103de8c118481f683643cacc3220dafce'
$repoPath = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$sourcePath = Join-Path $repoPath 'local/upstream-easytier-v2.6.4'
$patchPath = Join-Path $repoPath 'engines/network/easytier-windows.patch'
$rustTunPath = Join-Path $repoPath 'local/upstream-rust-tun'
$rustTunPatchPath = Join-Path $repoPath 'engines/network/rust-tun-owned.patch'
$outputPath = Join-Path $repoPath 'local/network-core'

if ((Get-FileHash -LiteralPath $patchPath -Algorithm SHA256).Hash.ToLowerInvariant() -cne $patchSha256 -or
    (Get-FileHash -LiteralPath $rustTunPatchPath -Algorithm SHA256).Hash.ToLowerInvariant() -cne $rustTunPatchSha256) {
    throw 'Network source patch digest differs from the reviewed fixed patches.'
}
$headCommit = & git -C $sourcePath rev-parse HEAD
if ($LASTEXITCODE -ne 0 -or $headCommit -cne $upstreamCommit) {
    throw 'EasyTier source commit does not match the pinned upstream commit.'
}
$sourceStatus = & git -C $sourcePath status --porcelain --untracked-files=all
if ($LASTEXITCODE -ne 0 -or $sourceStatus) {
    throw 'EasyTier source checkout must be clean.'
}
$patchStat = @(& git -C $sourcePath apply --numstat -- $patchPath)
if ($LASTEXITCODE -ne 0) { throw 'Could not inspect the network core patch.' }
$expectedPaths = @('Cargo.lock', 'easytier/Cargo.toml', 'easytier/locales/app.yml', 'easytier/src/common/ifcfg/mod.rs', 'easytier/src/common/ifcfg/win/luid.rs', 'easytier/src/common/ifcfg/windows.rs', 'easytier/src/common/mod.rs', 'easytier/src/common/network.rs', 'easytier/src/common/owned_network.rs', 'easytier/src/core.rs', 'easytier/src/easytier-core.rs', 'easytier/src/instance/instance.rs', 'easytier/src/instance/virtual_nic.rs', 'easytier/src/tunnel/fake_tcp/netfilter/mod.rs')
$patchPaths = @($patchStat | ForEach-Object {
    if ($_ -cnotmatch '^[0-9]+\t[0-9]+\t(.+)$') { throw 'Network core patch must only contain source text changes.' }
    $Matches[1]
} | Sort-Object)
if ($patchPaths.Count -ne $expectedPaths.Count -or ($patchPaths -join "`n") -cne ($expectedPaths -join "`n")) {
    throw 'Network core patch must only change the reviewed source and lock files.'
}
& git -C $sourcePath apply --check -- $patchPath
if ($LASTEXITCODE -ne 0) { throw 'Network core patch does not apply to the pinned source.' }
$rustTunHead = & git -C $rustTunPath rev-parse HEAD
if ($LASTEXITCODE -ne 0 -or $rustTunHead -cne $rustTunCommit) { throw 'rust-tun commit differs from the pinned source.' }
$rustTunStatus = & git -C $rustTunPath status --porcelain --untracked-files=all
if ($LASTEXITCODE -ne 0 -or $rustTunStatus) { throw 'rust-tun source checkout must be clean.' }
$rustTunStat = @(& git -C $rustTunPath apply --numstat -- $rustTunPatchPath)
if ($LASTEXITCODE -ne 0) { throw 'Could not inspect the rust-tun patch.' }
$rustTunPatchPaths = @($rustTunStat | ForEach-Object {
    if ($_ -cnotmatch '^[0-9]+\t[0-9]+\t(.+)$') { throw 'rust-tun patch must contain source text changes.' }
    $Matches[1]
} | Sort-Object)
if (($rustTunPatchPaths -join "`n") -cne "src/platform/windows/device.rs`nsrc/platform/windows/mod.rs`nsrc/platform/windows/select_adapter.rs") {
    throw 'rust-tun patch must only change the reviewed Windows device, configuration and selection files.'
}
& git -C $rustTunPath apply --check -- $rustTunPatchPath
if ($LASTEXITCODE -ne 0) { throw 'rust-tun patch does not apply to the pinned source.' }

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
& git -C $sourcePath add --intent-to-add -- easytier/src/common/owned_network.rs
if ($LASTEXITCODE -ne 0) { throw 'Could not record the reviewed new core source file.' }
& git -C $rustTunPath apply -- $rustTunPatchPath
if ($LASTEXITCODE -ne 0) { throw 'rust-tun patch application failed.' }
& git -C $rustTunPath add --intent-to-add -- src/platform/windows/select_adapter.rs
if ($LASTEXITCODE -ne 0) { throw 'Could not record the reviewed adapter selection source file.' }
$adapterTests = Join-Path $protocPath 'owned-adapter-tests.exe'
& rustc +1.95.0 --edition 2021 --test --target x86_64-pc-windows-msvc (Join-Path $rustTunPath 'src/platform/windows/select_adapter.rs') -o $adapterTests
if ($LASTEXITCODE -ne 0) { throw 'The actual std-only adapter selection module did not compile for tests.' }
$adapterOutput = @(& $adapterTests owned_tests:: 2>&1)
$adapterExitCode = $LASTEXITCODE
$adapterOutput | ForEach-Object { Write-Host $_ }
if ($adapterExitCode -ne 0 -or ($adapterOutput -join "`n") -notmatch '(?m)^test result: ok\. 2 passed; 0 failed; 0 ignored;') {
    throw 'Both actual adapter selection tests must run with no failures or skips.'
}
Push-Location -LiteralPath $sourcePath
try {
    & cargo +1.95.0 build --release --locked --target x86_64-pc-windows-msvc --package easytier --bin easytier-core --bin easytier-cli --features mimalloc
    if ($LASTEXITCODE -ne 0) { throw 'Pinned EasyTier core and CLI build failed.' }
    $testOutput = @(& cargo +1.95.0 test --release --locked --target x86_64-pc-windows-msvc --package easytier --lib --features mimalloc core::tests::test_disable_rpc_flag -- --exact 2>&1)
    $testExitCode = $LASTEXITCODE
    $testOutput | ForEach-Object { Write-Host $_ }
    if ($testExitCode -ne 0 -or ($testOutput -join "`n") -notmatch '(?m)^test result: ok\. 1 passed; 0 failed;') {
        throw 'The exact RPC flag parser test must run once and pass.'
    }
    foreach ($test in @(
        @{ package = 'easytier'; filter = 'common::owned_network::tests::'; count = 2 },
        @{ package = 'easytier'; filter = 'common::ifcfg::windows::owned_tests::'; count = 1 }
    )) {
        $testOutput = @(& cargo +1.95.0 test --release --locked --target x86_64-pc-windows-msvc --package $test.package --lib --features mimalloc $test.filter 2>&1)
        $testExitCode = $LASTEXITCODE
        $testOutput | ForEach-Object { Write-Host $_ }
        if ($testExitCode -ne 0 -or ($testOutput -join "`n") -notmatch "(?m)^test result: ok\. $($test.count) passed; 0 failed; 0 ignored;") {
            throw 'The owned identity and projection tests must run with no failures or skips.'
        }
    }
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
    patchSha256 = $patchSha256
    rustTunCommit = $rustTunCommit
    rustTunPatchSha256 = $rustTunPatchSha256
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
    $binaryPath = Join-Path $outputPath $fileName
    $imports = & $dumpbin /IMPORTS $binaryPath
    if ($LASTEXITCODE -ne 0) { throw 'Could not inspect the built PE imports.' }
    if (($imports -join "`n") -match '(?im)^\s*(?:packet|wpcap)\.dll\s*$') {
        throw 'Built network binaries must not import Packet.dll or wpcap.dll.'
    }
    Write-Host "$fileName has no Packet.dll or wpcap.dll in its normal or delay-loaded imports."
    & $dumpbin /DEPENDENTS $binaryPath
    if ($LASTEXITCODE -ne 0) { throw 'Could not inspect the built PE dependencies.' }
}
