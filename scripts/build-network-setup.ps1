$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

if (-not $IsWindows -or $env:GITHUB_ACTIONS -ne 'true' -or
    $env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or $env:RUNNER_OS -ne 'Windows') {
    throw 'Network setup build requires a GitHub-hosted Windows runner.'
}
if ($args.Count -ne 0) { throw 'Network setup build does not accept arguments.' }

$upstreamCommit = '8428a89d2dabc94c97d370ec607c6ca142473626'
$patchSha256 = '93a5dcffe1840d21a296f855e1af05d9ddd7dfcf97d21e04b404b1aadb584e7d'
$rustTunCommit = '12378839e7985283df0e4fb536b7137230356db5'
$rustTunPatchSha256 = 'dcf50176220d55351967e340012fb096b91390b4d831214d904b7d0b06ac04f9'
$protocSha256 = 'd7a207fb6eec0e4b1b6613be3b7d11905375b6fd1147a071116eb8e9f24ac53b'
$wintunSha256 = 'e5da8447dc2c320edc0fc52fa01885c103de8c118481f683643cacc3220dafce'
$rustCommit = '59807616e1fa2540724bfbac14d7976d7e4a3860'
$target = 'x86_64-pc-windows-msvc'

function Get-ByteHash([byte[]]$Data) {
    [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($Data)).ToLowerInvariant()
}

function Read-JsonObject([Text.Json.JsonElement]$Element, [string[]]$Names) {
    if ($Element.ValueKind -ne [Text.Json.JsonValueKind]::Object) { throw 'Expected a JSON object.' }
    $fields = [Collections.Generic.Dictionary[string, Text.Json.JsonElement]]::new([StringComparer]::Ordinal)
    foreach ($property in $Element.EnumerateObject()) {
        if ($Names -cnotcontains $property.Name -or $fields.ContainsKey($property.Name)) {
            throw 'Unknown or duplicate build manifest field.'
        }
        $fields.Add($property.Name, $property.Value)
    }
    if ($fields.Count -ne $Names.Count) { throw 'Missing build manifest field.' }
    return ,$fields
}

function Read-BuildManifest([byte[]]$Data) {
    if ($Data.Length -gt 16384) { throw 'Network build manifest exceeds 16 KiB.' }
    $text = [Text.UTF8Encoding]::new($false, $true).GetString($Data)
    $document = [Text.Json.JsonDocument]::Parse($text)
    try {
        $fields = Read-JsonObject $document.RootElement @('upstreamCommit', 'patchSha256', 'rustTunCommit', 'rustTunPatchSha256', 'protocSha256', 'files')
        foreach ($entry in @{ upstreamCommit = $upstreamCommit; patchSha256 = $patchSha256; rustTunCommit = $rustTunCommit; rustTunPatchSha256 = $rustTunPatchSha256; protocSha256 = $protocSha256 }.GetEnumerator()) {
            if ($fields[$entry.Key].ValueKind -ne [Text.Json.JsonValueKind]::String -or $fields[$entry.Key].GetString() -cne $entry.Value) {
                throw "Network build manifest has an unexpected $($entry.Key)."
            }
        }
        $files = Read-JsonObject $fields['files'] @('easytier-core.exe', 'easytier-cli.exe', 'wintun.dll')
        $hashes = [Collections.Generic.Dictionary[string, string]]::new([StringComparer]::Ordinal)
        foreach ($entry in $files.GetEnumerator()) {
            if ($entry.Value.ValueKind -ne [Text.Json.JsonValueKind]::String -or $entry.Value.GetString() -cnotmatch '^[0-9a-f]{64}$') {
                throw 'Network build manifest has an invalid file SHA256.'
            }
            $hashes.Add($entry.Key, $entry.Value.GetString())
        }
        if ($hashes['wintun.dll'] -cne $wintunSha256) { throw 'Network build manifest has an unexpected Wintun SHA256.' }
        return ,$hashes
    } finally { $document.Dispose() }
}

function Assert-PackagePath([string]$Root, [string]$Path) {
    $prefix = [IO.Path]::GetFullPath($Root).TrimEnd('\', '/') + [IO.Path]::DirectorySeparatorChar
    if (-not [IO.Path]::GetFullPath($Path).StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)) {
        throw "License path escapes its package: $Path"
    }
}

function Assert-AppliedPatch([string]$Root, [string[]]$ExpectedChanges, [string]$PatchPath, [byte[]]$PatchBytes) {
    $changes = @(& git -C $Root status --porcelain --untracked-files=all)
    if ($LASTEXITCODE -ne 0 -or (($changes | Sort-Object) -join "`n") -cne (($ExpectedChanges | Sort-Object) -join "`n")) {
        throw 'Source checkout must contain only the reviewed applied patch.'
    }
    $diff = @(& git -C $Root diff --no-ext-diff --binary)
    if ($LASTEXITCODE -ne 0 -or (($diff -join "`n") + "`n") -cne [Text.UTF8Encoding]::new($false, $true).GetString($PatchBytes).Replace("`r`n", "`n")) {
        throw 'Current source diff differs from the reviewed patch bytes.'
    }
    & git -C $Root apply --reverse --check -- $PatchPath
    if ($LASTEXITCODE -ne 0) { throw 'The reviewed source patch is not applied.' }
}

function Read-ArtifactOrigin([string]$Id, [string]$ManifestPath, [object]$Package) {
    if (-not [IO.Path]::IsPathFullyQualified($Package.manifest_path) -or
        -not [IO.Path]::GetFullPath($Package.manifest_path).Equals($ManifestPath, [StringComparison]::OrdinalIgnoreCase)) {
        throw 'Cargo metadata and artifact manifest paths differ.'
    }
    $separator = $Id.LastIndexOf('#')
    if ($separator -lt 1) { throw 'Cargo artifact package ID has no source fragment.' }
    $origin = $Id.Substring(0, $separator)
    $fragment = $Id.Substring($separator + 1)
    # Exact origins and commits from Cargo.lock at the reviewed EasyTier commit 8428a89d2dabc94c97d370ec607c6ca142473626.
    $gitCommit = switch -CaseSensitive -Exact ($origin) {
        'git+https://github.com/EasyTier/http_req.git' { 'b10aa9fc0db3067cc3d2174683a87250b80a1ea9' }
        'git+https://github.com/EasyTier/kcp-sys?rev=94964794caaed5d388463137da59b97499619e5f' { '94964794caaed5d388463137da59b97499619e5f' }
        'git+https://github.com/EasyTier/service-manager-rs.git?branch=main' { '5eb28f7a686858eea4f4933534ed989d3b71dc2a' }
        'git+https://github.com/smoltcp-rs/smoltcp.git?rev=0a926767a68bc88d5512afefa7529c5ecdade4ea' { '0a926767a68bc88d5512afefa7529c5ecdade4ea' }
        'git+https://github.com/easytier/thunk.git' { 'cbbeec75a66b7b3cf0824ae890d9d06bcfb9d1f3' }
        'git+https://github.com/EasyTier/rust-tun' { '12378839e7985283df0e4fb536b7137230356db5' }
        'git+https://github.com/EasyTier/windivert-rust.git?rev=adcc56d1550f7b5377ec2b3429f413ee24a77375' { 'adcc56d1550f7b5377ec2b3429f413ee24a77375' }
    }
    if ($origin -cne 'registry+https://github.com/rust-lang/crates.io-index' -and
        -not $origin.StartsWith('path+file:///', [StringComparison]::Ordinal) -and $null -eq $gitCommit) {
        throw "Unsupported Cargo artifact source or Git ref: $origin"
    }
    $url = [uri]$origin.Substring($origin.IndexOf('+') + 1)
    if (-not $url.IsAbsoluteUri -or ($fragment -cne "$($Package.name)@$($Package.version)" -and
        ($fragment -cne $Package.version -or [uri]::UnescapeDataString($url.AbsolutePath.Split('/')[-1]) -cne $Package.name))) {
        throw 'Cargo metadata and artifact package names or versions differ.'
    }
    return @{ Origin = $origin; GitCommit = $gitCommit }
}

function Read-RequiredFile([string]$Path) {
    $item = Get-Item -LiteralPath $Path -Force
    if ($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $item.Length -eq 0) {
        throw "Required nonempty regular file is unavailable: $Path"
    }
    return ,([IO.File]::ReadAllBytes($item.FullName))
}

function Read-ZipEntry([byte[]]$Data, [string]$Name) {
    $archive = [IO.Compression.ZipArchive]::new([IO.MemoryStream]::new($Data), [IO.Compression.ZipArchiveMode]::Read)
    try {
        $entries = @($archive.Entries | Where-Object FullName -CEQ $Name)
        if ($entries.Count -ne 1 -or $entries[0].Length -eq 0) { throw "Missing or duplicate ZIP entry: $Name" }
        $inputStream = $entries[0].Open()
        $buffer = [IO.MemoryStream]::new()
        try {
            $inputStream.CopyTo($buffer)
            return ,$buffer.ToArray()
        } finally { $inputStream.Dispose(); $buffer.Dispose() }
    } finally { $archive.Dispose() }
}

function Read-VerifiedUrl([string]$Url, [string]$Sha256) {
    $client = [Net.Http.HttpClient]::new()
    try { $data = $client.GetByteArrayAsync($Url).GetAwaiter().GetResult() } finally { $client.Dispose() }
    if ((Get-ByteHash $data) -cne $Sha256) { throw "Downloaded SHA256 does not match: $Url" }
    return ,$data
}

function Add-NoticeBytes([string]$Label, [byte[]]$Data, [string]$Origin) {
    $text = [Text.UTF8Encoding]::new($false, $true).GetString($Data)
    if ([string]::IsNullOrWhiteSpace($text)) { throw "Empty notice: $Origin" }
    if ($text.Trim() -match '^\S+$|^(?:\.{1,2}[\\/]|[A-Za-z]:[\\/]|/)[^\r\n]+$') {
        throw "Unresolved notice link: $Origin"
    }
    $noticeSections.Add($Label, $Data)
    $noticeRecords.Add("$Label | $Origin | SHA256 $(Get-ByteHash $Data)")
}

function Test-EasyTierLicenseLinkTarget([string]$Target) {
    return $Target.Replace('\', '/') -ceq '../LICENSE'
}

function Add-NoticeFile([string]$Path, [string]$Label) {
    $fullPath = [IO.Path]::GetFullPath($Path)
    if (-not $seenNotices.Add($fullPath)) { return }
    if ($gitLinkPaths.Contains($fullPath) -and -not $easyTierLinks.Contains($fullPath)) {
        throw "Unreviewed Git notice symlink: $fullPath"
    }
    $origin = $fullPath
    if ($easyTierLinks.Contains($fullPath)) {
        $item = Get-Item -LiteralPath $fullPath -Force
        if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
            if (-not (Test-EasyTierLicenseLinkTarget $item.LinkTarget)) { throw 'Unexpected EasyTier license symlink.' }
        } elseif ([Text.Encoding]::UTF8.GetString((Read-RequiredFile $fullPath)).Trim() -cne '../LICENSE') {
            throw 'Unexpected EasyTier license link text.'
        }
        $fullPath = Join-Path $sourcePath 'LICENSE'
        $origin += " -> $fullPath"
    }
    Add-NoticeBytes $Label (Read-RequiredFile $fullPath) $origin
}

function Assert-GitWorkspace([string]$Root, [string]$Commit) {
    if ($gitWorkspaces.ContainsKey($Root)) {
        if ($gitWorkspaces[$Root] -cne $Commit) { throw 'Conflicting Cargo Git workspace commits.' }
        return
    }
    $actualCommit = & git -C $Root rev-parse HEAD
    if ($LASTEXITCODE -ne 0 -or $actualCommit -cne $Commit) { throw 'Cargo Git workspace commit does not match.' }
    $indexLines = @(& git -C $Root -c core.quotepath=false ls-files --stage)
    if ($LASTEXITCODE -ne 0) { throw 'Could not inspect Git notice symlinks.' }
    foreach ($line in $indexLines) {
        if ($line.StartsWith('120000 ', [StringComparison]::Ordinal)) {
            if ($line -cnotmatch '^120000 [0-9a-f]{40} 0\t([^"\r\n]+)$') { throw 'Unsupported Git symlink index entry.' }
            $null = $gitLinkPaths.Add([IO.Path]::GetFullPath((Join-Path $Root $Matches[1])))
        }
    }
    $gitWorkspaces.Add($Root, $Commit)
}

function Get-NoticeFiles([string]$Root, [bool]$Recurse) {
    $files = [Collections.Generic.List[string]]::new()
    $pending = [Collections.Generic.Stack[string]]::new()
    $pending.Push($Root)
    while ($pending.Count -gt 0) {
        $directory = Get-Item -LiteralPath $pending.Pop() -Force
        if (-not $directory.PSIsContainer -or ($directory.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw "Notice directory must not be a reparse point: $($directory.FullName)"
        }
        foreach ($item in Get-ChildItem -LiteralPath $directory.FullName -Force) {
            if ($gitLinkPaths.Contains($item.FullName) -and $item.FullName -ceq (Join-Path $sourcePath 'easytier/assets')) {
                $linkTarget = if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
                    if ($item.LinkType -cne 'SymbolicLink') { throw 'Unexpected EasyTier assets symlink.' }
                    $item.LinkTarget
                } else { [Text.Encoding]::UTF8.GetString((Read-RequiredFile $item.FullName)) }
                if ($linkTarget.Replace('\', '/') -cne '../assets') { throw 'Unexpected EasyTier assets symlink.' }
                $sourceDirectory = Get-Item -LiteralPath $sourcePath -Force
                if (-not $sourceDirectory.PSIsContainer -or ($sourceDirectory.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
                    throw "Notice directory must not be a reparse point: $sourcePath"
                }
                # Resolve only the fixed tracked link; the target retains all normal directory checks.
                if ($Recurse) { $pending.Push((Join-Path $sourcePath 'assets')) }
                continue
            }
            $isNotice = $item.Name -match '^(?:LICEN[CS]E|COPYING|NOTICE|COPYRIGHT)(?:$|[._-])' -or
                $item.FullName -match '[\\/]licenses?[\\/]'
            if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
                if ($item.PSIsContainer -or ($isNotice -and -not $easyTierLinks.Contains($item.FullName))) {
                    throw "Unreviewed notice reparse point: $($item.FullName)"
                }
            }
            if ($item.PSIsContainer) {
                if ($Recurse) { $pending.Push($item.FullName) }
            } elseif ($isNotice) { $files.Add($item.FullName) }
        }
    }
    return ,$files
}

function Add-RegistryNotices([string]$Id, [string]$Root, [Collections.Generic.List[string]]$Files) {
    if ($registrySupplements.Keys -cnotcontains $Id) { return 0 }
    $supplement = $registrySupplements[$Id]
    foreach ($entry in $supplement.checks.GetEnumerator()) {
        $path = [IO.Path]::GetFullPath([IO.Path]::Combine($Root, $entry.Key))
        Assert-PackagePath $Root $path
        if ((Get-ByteHash (Read-RequiredFile $path)) -cne $entry.Value) {
            throw "Pinned registry notice source differs: $Id / $($entry.Key)"
        }
        $noticeRecords.Add("Cargo $Id supplement source / $($entry.Key) | $path | SHA256 $($entry.Value)")
    }
    foreach ($relative in $supplement.embedded) {
        if ($supplement.checks.Keys -cnotcontains $relative) { throw 'Embedded notice has no fixed source hash.' }
        $Files.Add([IO.Path]::GetFullPath([IO.Path]::Combine($Root, $relative)))
    }
    foreach ($relative in $supplement.pointers) {
        if ($supplement.checks.Keys -cnotcontains $relative) { throw 'Notice pointer has no fixed source hash.' }
        $path = [IO.Path]::GetFullPath([IO.Path]::Combine($Root, $relative))
        while ($Files.Remove($path)) { }
        $noticeRecords.Add("Cargo $Id resolved pointer / $relative | $path | SHA256 $($supplement.checks[$relative]) | fixed supplemental full text below")
    }
    foreach ($notice in $supplement.notices) {
        Add-NoticeBytes "Cargo $Id supplemental / $($notice.label)" (Read-VerifiedUrl $notice.url $notice.sha256) $notice.url
    }
    return $supplement.notices.Count
}

$repoPath = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$networkPath = Join-Path $repoPath 'engines/network'
$registrySupplementBytes = Read-RequiredFile (Join-Path $networkPath 'notice-supplements.json')
$registrySupplements = ConvertFrom-Json -InputObject ([Text.UTF8Encoding]::new($false, $true).GetString($registrySupplementBytes)) -AsHashtable
$sourcePath = Join-Path $repoPath 'local/upstream-easytier-v2.6.4'
$rustTunPath = Join-Path $repoPath 'local/upstream-rust-tun'
$corePath = Join-Path $repoPath 'local/network-core'
$payloadPath = Join-Path $networkPath 'setup-payload'
$outputPath = Join-Path $repoPath 'local/network-setup.exe'
$helperPath = Join-Path $repoPath 'local/network-helper.exe'
$patchPath = Join-Path $networkPath 'easytier-windows.patch'
$rustTunPatchPath = Join-Path $networkPath 'rust-tun-owned.patch'
foreach ($path in @($payloadPath, $outputPath, $helperPath)) {
    if (Test-Path -LiteralPath $path) { throw "Setup build output must not already exist: $path" }
}
& git -C $repoPath check-ignore --quiet -- engines/network/setup-payload/inventory.json
if ($LASTEXITCODE -ne 0) { throw 'The generated setup-payload directory must be ignored.' }
$buildPath = Join-Path $corePath 'build.json'
if ((Get-Item -LiteralPath $buildPath).Length -gt 16384) { throw 'Network build manifest exceeds 16 KiB.' }
$buildBytes = Read-RequiredFile $buildPath
$coreHashes = Read-BuildManifest $buildBytes
$payloadBytes = [ordered]@{}
foreach ($name in @('easytier-core.exe', 'easytier-cli.exe', 'wintun.dll')) {
    $data = Read-RequiredFile (Join-Path $corePath $name)
    if ((Get-ByteHash $data) -cne $coreHashes[$name]) { throw "Current network payload SHA256 does not match: $name" }
    $payloadBytes[$name] = $data
}
$patchBytes = Read-RequiredFile $patchPath
if ((Get-ByteHash $patchBytes) -cne $patchSha256) { throw 'Unexpected network patch SHA256.' }
$rustTunPatchBytes = Read-RequiredFile $rustTunPatchPath
if ((Get-ByteHash $rustTunPatchBytes) -cne $rustTunPatchSha256) { throw 'Unexpected rust-tun patch SHA256.' }
$sourceCommit = & git -C $sourcePath rev-parse HEAD
if ($LASTEXITCODE -ne 0 -or $sourceCommit -cne $upstreamCommit) { throw 'Unexpected EasyTier source commit.' }
$expectedChanges = @(' M Cargo.lock', ' M easytier/Cargo.toml', ' M easytier/locales/app.yml', ' M easytier/src/common/ifcfg/mod.rs', ' M easytier/src/common/ifcfg/win/luid.rs', ' M easytier/src/common/ifcfg/windows.rs', ' M easytier/src/common/mod.rs', ' M easytier/src/common/network.rs', ' A easytier/src/common/owned_network.rs', ' M easytier/src/core.rs', ' M easytier/src/easytier-core.rs', ' M easytier/src/instance/instance.rs', ' M easytier/src/instance/virtual_nic.rs', ' M easytier/src/tunnel/fake_tcp/netfilter/mod.rs')
Assert-AppliedPatch $sourcePath $expectedChanges $patchPath $patchBytes
$rustTunHead = & git -C $rustTunPath rev-parse HEAD
if ($LASTEXITCODE -ne 0 -or $rustTunHead -cne $rustTunCommit) { throw 'Unexpected rust-tun source commit.' }
Assert-AppliedPatch $rustTunPath @(' M src/platform/windows/device.rs', ' M src/platform/windows/mod.rs', ' A src/platform/windows/select_adapter.rs') $rustTunPatchPath $rustTunPatchBytes
if ([string]::IsNullOrWhiteSpace($env:RUNNER_TEMP) -or -not [IO.Path]::IsPathFullyQualified($env:RUNNER_TEMP)) {
    throw 'An absolute GitHub runner temporary directory is required.'
}
$protocRoot = Join-Path $env:RUNNER_TEMP 'open-remote-protoc-33.1'
$protocArchive = Read-RequiredFile (Join-Path $protocRoot 'protoc-33.1-win64.zip')
if ((Get-ByteHash $protocArchive) -cne $protocSha256) { throw 'Pinned protoc archive SHA256 does not match.' }
$env:PROTOC = Join-Path $protocRoot 'bin/protoc.exe'
$protocExeHash = Get-ByteHash (Read-RequiredFile $env:PROTOC)
if ($protocExeHash -cne (Get-ByteHash (Read-ZipEntry $protocArchive 'bin/protoc.exe'))) {
    throw 'Extracted protoc differs from the verified archive entry.'
}

$artifacts = [Collections.Generic.Dictionary[string, object]]::new([StringComparer]::OrdinalIgnoreCase)
$binaries = @{}
$finished = 0
Push-Location -LiteralPath $sourcePath
try {
    $messages = @(& cargo +1.95.0 build --release --locked --target x86_64-pc-windows-msvc --package easytier --bin easytier-core --bin easytier-cli --features mimalloc --message-format=json)
    if ($LASTEXITCODE -ne 0) { throw 'Cached release build for setup notices failed.' }
    foreach ($line in $messages) {
        $message = ConvertFrom-Json -InputObject $line -AsHashtable
        if ($message.reason -ceq 'build-finished') {
            if ($message.success -ne $true) { throw 'Cargo did not finish successfully.' }
            $finished++
        } elseif ($message.reason -ceq 'compiler-artifact') {
            if (-not [IO.Path]::IsPathFullyQualified($message.manifest_path)) { throw 'Cargo emitted a relative manifest path.' }
            $manifestPath = [IO.Path]::GetFullPath($message.manifest_path)
            if ($artifacts.ContainsKey($manifestPath) -and $artifacts[$manifestPath].package_id -cne $message.package_id) {
                throw 'Cargo artifact package identity changed.'
            }
            $artifacts[$manifestPath] = $message
            if ($message.target.kind -ccontains 'bin' -and $message.target.name -cin @('easytier-core', 'easytier-cli')) {
                $name = $message.target.name + '.exe'
                if ($binaries.ContainsKey($name)) { throw "Cargo emitted a duplicate binary artifact: $name" }
                if ($manifestPath -cne (Join-Path $sourcePath 'easytier/Cargo.toml')) {
                    throw "Cargo binary artifact has an unexpected manifest path: $name | $manifestPath"
                }
                if ([string]::IsNullOrWhiteSpace($message.executable) -or -not [IO.Path]::IsPathFullyQualified($message.executable)) {
                    throw "Cargo binary artifact has no absolute executable path: $name | $($message.executable)"
                }
                $expectedExecutablePath = [IO.Path]::GetFullPath((Join-Path $sourcePath "target/$target/release/$name"))
                if (-not [IO.Path]::GetFullPath($message.executable).Equals($expectedExecutablePath, [StringComparison]::OrdinalIgnoreCase)) {
                    throw "Cargo binary artifact has an unexpected target output path: $name | expected $expectedExecutablePath actual $($message.executable)"
                }
                $null = Read-RequiredFile $message.executable
                $binaries[$name] = $message.executable
            }
        }
    }
    if ($finished -ne 1 -or $artifacts.Count -eq 0 -or $binaries.Count -ne 2) { throw 'Incomplete Cargo artifact evidence.' }

    $noticeSections = [Collections.Generic.SortedDictionary[string, byte[]]]::new([StringComparer]::Ordinal)
    $noticeRecords = [Collections.Generic.List[string]]::new()
    $seenNotices = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    $easyTierLinks = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    foreach ($path in @('easytier/LICENSE', 'easytier-rpc-build/LICENSE')) { $null = $easyTierLinks.Add((Join-Path $sourcePath $path)) }
    $metadataCache = [Collections.Generic.Dictionary[string, object]]::new([StringComparer]::OrdinalIgnoreCase)
    $gitWorkspaces = [Collections.Generic.Dictionary[string, string]]::new([StringComparer]::OrdinalIgnoreCase)
    $gitLinkPaths = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    Assert-GitWorkspace $sourcePath $upstreamCommit
    foreach ($manifestPath in ($artifacts.Keys | Sort-Object)) {
        if (-not $metadataCache.ContainsKey($manifestPath)) {
            $metadataOutput = @(& cargo +1.95.0 metadata --format-version 1 --no-deps --locked --offline --manifest-path $manifestPath)
            if ($LASTEXITCODE -ne 0) { throw "Cargo notice metadata failed: $manifestPath" }
            $metadata = ConvertFrom-Json -InputObject ($metadataOutput -join "`n") -AsHashtable
            foreach ($package in $metadata.packages) {
                $metadataCache[[IO.Path]::GetFullPath($package.manifest_path)] = @{ Package = $package; Workspace = $metadata.workspace_root }
            }
        }
        if (-not $metadataCache.ContainsKey($manifestPath)) { throw "Cargo metadata omitted its artifact package: $manifestPath" }
        $record = $metadataCache[$manifestPath]
        $package = $record.Package
        # Standalone metadata reclassifies registry and Git packages as paths; compiler IDs preserve their original source.
        $packageId = $artifacts[$manifestPath].package_id
        $origin = Read-ArtifactOrigin $packageId $manifestPath $package
        $isGit = $null -ne $origin.GitCommit
        if ($isGit) {
            Assert-PackagePath $record.Workspace $manifestPath
            Assert-GitWorkspace $record.Workspace $origin.GitCommit
        }
        $packageRoot = Split-Path -Parent $manifestPath
        $files = Get-NoticeFiles $packageRoot $true
        if ($null -ne $package.license_file) {
            $licensePath = [IO.Path]::GetFullPath([IO.Path]::Combine($packageRoot, $package.license_file))
            Assert-PackagePath $packageRoot $licensePath
            $files.Add($licensePath)
        }
        $noticeId = $packageId
        if ($package.name -ceq 'tun-easytier') {
            $pathOrigin = [uri]$origin.Origin.Substring($origin.Origin.IndexOf('+') + 1)
            if ($package.version -cne '1.1.1' -or -not $origin.Origin.StartsWith('path+file:///', [StringComparison]::Ordinal) -or
                -not $packageRoot.Equals($rustTunPath, [StringComparison]::OrdinalIgnoreCase) -or
                -not [IO.Path]::GetFullPath($pathOrigin.LocalPath).Equals($rustTunPath, [StringComparison]::OrdinalIgnoreCase) -or
                $pathOrigin.Query -cne '' -or $pathOrigin.Fragment -cne '') {
                throw 'Compiled rust-tun must come from the fixed patched source checkout.'
            }
            Assert-GitWorkspace $rustTunPath $rustTunCommit
            $noticeId = 'open-remote-patched-rust-tun#tun-easytier@1.1.1'
        }
        $supplementCount = Add-RegistryNotices $noticeId $packageRoot $files
        foreach ($path in $files) {
            Add-NoticeFile $path ("Cargo $packageId / " + [IO.Path]::GetRelativePath($packageRoot, $path).Replace('\', '/'))
        }
        if ($isGit) {
            $workspaceFiles = Get-NoticeFiles $record.Workspace $false
            foreach ($path in $workspaceFiles) { Add-NoticeFile $path "Cargo $packageId workspace / $([IO.Path]::GetFileName($path))" }
            if ($files.Count -eq 0 -and $workspaceFiles.Count -eq 0) { throw "No full notice material for compiled package: $packageId" }
        } elseif ($files.Count -eq 0 -and $supplementCount -eq 0) { throw "No full notice material for compiled package: $packageId" }
    }
} finally { Pop-Location }
foreach ($path in @('src/common/tracing_rolling_appender/LICENSE', 'src/gateway/fast_socks5/LICENSE', 'src/tunnel/fake_tcp/LICENSE')) {
    $fullPath = Join-Path $sourcePath "easytier/$path"
    if (-not $seenNotices.Contains($fullPath)) { throw "Required embedded EasyTier notice was not collected: $path" }
}

$rustVersion = @(& rustc +1.95.0 -vV)
if ($LASTEXITCODE -ne 0 -or $rustVersion -cnotcontains 'release: 1.95.0' -or
    $rustVersion -cnotcontains "commit-hash: $rustCommit" -or $rustVersion -cnotcontains "host: $target") {
    throw 'Rust version, commit or host differs from the pinned toolchain.'
}
$sysroot = & rustc +1.95.0 --print sysroot
if ($LASTEXITCODE -ne 0 -or [string]::IsNullOrWhiteSpace($sysroot) -or -not [IO.Path]::IsPathFullyQualified($sysroot)) {
    throw 'The pinned Rust sysroot is unavailable.'
}
$rustDocs = Join-Path $sysroot 'share/doc/rust'
foreach ($name in @('COPYRIGHT.html', 'COPYRIGHT-library.html')) { Add-NoticeFile (Join-Path $rustDocs $name) "Rust 1.95.0 installed / $name" }
$rustLicenseNames = @('Apache-2.0.txt', 'BSD-2-Clause.txt', 'CC-BY-SA-4.0.txt', 'GCC-exception-3.1.txt', 'GPL-2.0-only.txt', 'GPL-3.0-or-later.txt', 'ISC.txt', 'LLVM-exception.txt', 'MIT.txt', 'NCSA.txt', 'OFL-1.1.txt', 'Unicode-3.0.txt')
$installedLicenses = @(Get-ChildItem -LiteralPath (Join-Path $rustDocs 'licenses') -Force)
if ($installedLicenses.Count -ne $rustLicenseNames.Count -or (($installedLicenses.Name | Sort-Object) -join "`n") -cne ($rustLicenseNames -join "`n")) {
    throw 'The pinned Rust sysroot license set is incomplete or unexpected.'
}
foreach ($name in $rustLicenseNames) { Add-NoticeFile (Join-Path $rustDocs "licenses/$name") "Rust 1.95.0 installed / licenses/$name" }
$rustSourceNotices = [ordered]@{
    'LICENSE-MIT' = 'b71bd43a069ca0641a9ecfe585ca7b3c53b5cc1608f8b68321168698e28b5ea1'
    'LICENSE-APACHE' = '62c7a1e35f56406896d7aa7ca52d0cc0d272ac022b5d2796e7d6905db8a3636a'
    'library/compiler-builtins/LICENSE.txt' = 'ab6eec6caf0fa5775e411c7a8bc6a45c4ef2956b0980b157ab74fc5cd62a928b'
    'library/compiler-builtins/libm/LICENSE.txt' = '3823dda7cf046602f4b4e77ec8e227863dc4736037cc85bb33d9f19febe16bb7'
}
foreach ($entry in $rustSourceNotices.GetEnumerator()) {
    $url = "https://raw.githubusercontent.com/rust-lang/rust/$rustCommit/$($entry.Key)"
    Add-NoticeBytes "Rust 1.95.0 supplemental full text / $($entry.Key)" (Read-VerifiedUrl $url $entry.Value) $url
}

$env:GOTOOLCHAIN = 'local'
$goEnvOutput = @(& go -C $networkPath env -json GOVERSION GOROOT GOOS GOARCH)
if ($LASTEXITCODE -ne 0) { throw 'Could not inspect the actual Go toolchain.' }
$goEnv = ConvertFrom-Json -InputObject ($goEnvOutput -join "`n") -AsHashtable
if ($goEnv.GOVERSION -cne 'go1.27.4' -or $goEnv.GOOS -cne 'windows' -or $goEnv.GOARCH -cne 'amd64') {
    throw 'Setup requires the pinned Windows amd64 Go 1.27.4 toolchain.'
}
if (Test-Path -LiteralPath $helperPath) { throw 'Network helper build output must not already exist.' }
& go -C $networkPath build -mod=readonly -trimpath -o $helperPath ./cmd/network-helper
if ($LASTEXITCODE -ne 0) { throw 'Network helper build failed.' }
$helperBytes = Read-RequiredFile $helperPath
$helperHash = Get-ByteHash $helperBytes
$payloadBytes['network-helper.exe'] = $helperBytes
Add-NoticeFile (Join-Path $goEnv.GOROOT 'LICENSE') "Go $($goEnv.GOVERSION) / LICENSE"
$moduleOutput = @(& go -C $networkPath list -m -mod=readonly -json golang.org/x/sys)
if ($LASTEXITCODE -ne 0) { throw 'Could not inspect the actual x/sys module.' }
$module = ConvertFrom-Json -InputObject ($moduleOutput -join "`n") -AsHashtable
if ($module.Path -cne 'golang.org/x/sys' -or $module.Version -cne 'v0.50.0' -or $module.ContainsKey('Replace') -or
    [string]::IsNullOrWhiteSpace($module.Dir) -or -not [IO.Path]::IsPathFullyQualified($module.Dir)) {
    throw 'Unexpected x/sys source or version.'
}
foreach ($name in @('LICENSE', 'PATENTS')) { Add-NoticeFile (Join-Path $module.Dir $name) "golang.org/x/sys v0.50.0 / $name" }

$wintunUrl = 'https://www.wintun.net/builds/wintun-0.14.1.zip'
$wintunArchiveHash = '07c256185d6ee3652e09fa55c0b673e2624b565e02c4b9091c79ca7d2f24ef51'
$wintunArchive = Read-VerifiedUrl $wintunUrl $wintunArchiveHash
if ((Get-ByteHash (Read-ZipEntry $wintunArchive 'wintun/bin/amd64/wintun.dll')) -cne $wintunSha256) {
    throw 'Official Wintun archive DLL differs from the current payload.'
}
$wintunLicense = Read-ZipEntry $wintunArchive 'wintun/LICENSE.txt'
if ((Get-ByteHash $wintunLicense) -cne '183adac21e7d96c508c8fd34d394b7b6708bc81564ad1bad61ab66143a008cd2') {
    throw 'Official Wintun archive license SHA256 differs.'
}
$projectCommit = & git -C $repoPath rev-parse HEAD
if ($LASTEXITCODE -ne 0 -or $projectCommit -cnotmatch '^[0-9a-f]{40}$') { throw 'Could not identify the current project commit.' }
$builderHash = Get-ByteHash (Read-RequiredFile $PSCommandPath)
$sourceLines = [Collections.Generic.List[string]]::new()
foreach ($line in @(
    'Open Remote network setup build inputs; this is not a final distribution legal audit.',
    "Project commit: $projectCommit", "Project source: https://github.com/Curry1112/open-remote/tree/$projectCommit",
    'Build entry: scripts/build-network-core.ps1 and scripts/build-network-setup.ps1', "Setup builder SHA256: $builderHash",
    "Network helper source: https://github.com/Curry1112/open-remote/tree/$projectCommit/engines/network",
    'Network helper build: go -C engines/network build -mod=readonly -trimpath -o ../../local/network-helper.exe ./cmd/network-helper',
    "Network helper SHA256: $helperHash",
    "Fixed registry notice supplement map SHA256: $(Get-ByteHash $registrySupplementBytes)",
    "EasyTier source: https://github.com/EasyTier/EasyTier/tree/$upstreamCommit", "Patch SHA256: $patchSha256",
    "rust-tun source: https://github.com/EasyTier/rust-tun/tree/$rustTunCommit", "rust-tun Windows owned patch SHA256: $rustTunPatchSha256",
    "protoc archive: https://github.com/protocolbuffers/protobuf/releases/download/v33.1/protoc-33.1-win64.zip | SHA256 $protocSha256",
    "protoc executable: $env:PROTOC | SHA256 $protocExeHash", "Cargo target: $target",
    'Cargo release replay: build --release --locked --target x86_64-pc-windows-msvc --package easytier --bin easytier-core --bin easytier-cli --features mimalloc --message-format=json',
    "Rust source: https://github.com/rust-lang/rust/tree/$rustCommit", "Rust sysroot: $sysroot", ($rustVersion -join "`n"),
    'Installed Rust HTML reports conservatively cover source/dependencies, not the exact linked closure of a Windows PE.',
    "Go toolchain: $($goEnv.GOVERSION) windows/amd64 | $($goEnv.GOROOT) | https://go.googlesource.com/go/+/refs/tags/go1.27.4/",
    "Go module: golang.org/x/sys v0.50.0 | $($module.Dir) | https://go.googlesource.com/sys/+/refs/tags/v0.50.0/",
    "Wintun SDK: $wintunUrl | archive SHA256 $wintunArchiveHash",
    "Wintun DLL SHA256: $wintunSha256", "Wintun license SHA256: $(Get-ByteHash $wintunLicense)",
    'EasyTier embedded fake_tcp retains its original dual-license notice; complete MIT and Apache texts are included in THIRD_PARTY_LICENSES.txt.',
    'Both source patches are included. No byte-for-byte reproducibility or final redistribution clearance is asserted.', '', 'Collected complete notice files:'
)) { $sourceLines.Add($line) }
$sortedRecords = $noticeRecords.ToArray()
[Array]::Sort($sortedRecords, [StringComparer]::Ordinal)
$sourceLines.AddRange($sortedRecords)
foreach ($name in @('easytier-core.exe', 'easytier-cli.exe', 'wintun.dll')) { $sourceLines.Add("Payload $name SHA256: $($coreHashes[$name])") }
$aggregate = [IO.MemoryStream]::new()
try {
    foreach ($entry in $noticeSections.GetEnumerator()) {
        $header = [Text.Encoding]::UTF8.GetBytes("===== $($entry.Key) | SHA256 $(Get-ByteHash $entry.Value) =====`n")
        $aggregate.Write($header, 0, $header.Length)
        $aggregate.Write($entry.Value, 0, $entry.Value.Length)
        $aggregate.Write([byte[]]@(10, 10), 0, 2)
    }
    $thirdPartyBytes = $aggregate.ToArray()
} finally { $aggregate.Dispose() }
$payloadBytes['LICENSE.open-remote.txt'] = Read-RequiredFile (Join-Path $repoPath 'LICENSE')
$payloadBytes['LICENSE.easytier.txt'] = Read-RequiredFile (Join-Path $sourcePath 'LICENSE')
$payloadBytes['LICENSE.wintun.txt'] = $wintunLicense
$payloadBytes['THIRD_PARTY_LICENSES.txt'] = $thirdPartyBytes
$payloadBytes['SOURCE.txt'] = [Text.Encoding]::UTF8.GetBytes(($sourceLines -join "`n") + "`n")
$payloadBytes['easytier-windows.patch'] = $patchBytes
$payloadBytes['rust-tun-owned.patch'] = $rustTunPatchBytes
$payloadBytes['build.json'] = $buildBytes
foreach ($path in @($payloadPath, $outputPath)) {
    if (Test-Path -LiteralPath $path) { throw "Setup build output must not already exist: $path" }
}
if ((Get-ByteHash (Read-RequiredFile $helperPath)) -cne $helperHash) { throw 'The current helper changed before embedding.' }
New-Item -ItemType Directory -Path $payloadPath | Out-Null
$inventory = [ordered]@{ files = [ordered]@{} }
foreach ($name in $payloadBytes.Keys) {
    $file = [IO.File]::Open((Join-Path $payloadPath $name), [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
    try { $file.Write($payloadBytes[$name], 0, $payloadBytes[$name].Length) } finally { $file.Dispose() }
    $inventory.files[$name] = Get-ByteHash $payloadBytes[$name]
}
if ((Get-ByteHash (Read-RequiredFile (Join-Path $payloadPath 'network-helper.exe'))) -cne $helperHash -or
    (Get-ByteHash (Read-RequiredFile $helperPath)) -cne $helperHash) {
    throw 'The embedded helper differs from the current helper build.'
}
$inventory | ConvertTo-Json -Depth 3 | Set-Content -LiteralPath (Join-Path $payloadPath 'inventory.json') -Encoding utf8NoBOM
& go -C $networkPath build -mod=readonly -trimpath -tags network_setup -o $outputPath ./cmd/network-setup
if ($LASTEXITCODE -ne 0) { throw 'Embedded network setup build failed.' }
Write-Host "Built isolated network setup SHA256: $((Get-FileHash -LiteralPath $outputPath -Algorithm SHA256).Hash.ToLowerInvariant())"
