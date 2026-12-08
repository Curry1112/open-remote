param([string]$BuilderPath = (Join-Path $PSScriptRoot 'build-network-setup.ps1'))

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$tokens = $null
$parseErrors = $null
$ast = [Management.Automation.Language.Parser]::ParseFile($BuilderPath, [ref]$tokens, [ref]$parseErrors)
if ($parseErrors.Count -ne 0) { throw 'Setup builder AST failed.' }
foreach ($name in @('Get-ByteHash', 'Assert-PackagePath', 'Read-ArtifactOrigin', 'Read-RequiredFile', 'Add-NoticeBytes', 'Test-EasyTierLicenseLinkTarget', 'Add-NoticeFile', 'Get-NoticeFiles', 'Add-RegistryNotices')) {
    $definition = @($ast.FindAll({ param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -ceq $name }, $true))
    if ($name -ceq 'Add-RegistryNotices' -and $definition.Count -eq 0) { continue }
    if ($definition.Count -ne 1) { throw "Expected exactly one notice helper: $name" }
    . ([scriptblock]::Create($definition[0].Extent.Text))
}
$packageLoop = @($ast.FindAll({ param($node) $node -is [Management.Automation.Language.ForEachStatementAst] -and $node.Variable.VariablePath.UserPath -ceq 'manifestPath' }, $true))
if ($packageLoop.Count -ne 1) { throw 'Expected one Cargo package notice loop.' }
$collect = $false
$statements = @($packageLoop[0].Body.Statements | Where-Object {
    if ($_.Extent.Text.StartsWith('$packageId = $artifacts[$manifestPath].package_id', [StringComparison]::Ordinal)) { $collect = $true }
    $collect
})
$noticeBlock = [scriptblock]::Create(($statements.Extent.Text -join "`n"))
$artifactLoop = @($ast.FindAll({
    param($node)
    $node -is [Management.Automation.Language.ForEachStatementAst] -and
        $node.Variable.VariablePath.UserPath -ceq 'line' -and
        $node.Extent.Text.StartsWith('foreach ($line in $messages)', [StringComparison]::Ordinal)
}, $true))
if ($artifactLoop.Count -ne 1) { throw 'Expected one Cargo artifact collection loop.' }
$artifactStatements = @($artifactLoop[0].Parent.Statements)
$artifactIndex = [Array]::IndexOf($artifactStatements, $artifactLoop[0])
if ($artifactIndex -lt 0 -or $artifactIndex + 1 -ge $artifactStatements.Count -or
    -not $artifactStatements[$artifactIndex + 1].Extent.Text.StartsWith('if ($finished -ne 1', [StringComparison]::Ordinal)) {
    throw 'Cargo artifact completeness check must follow collection.'
}
$artifactBlock = [scriptblock]::Create(($artifactStatements[$artifactIndex..($artifactIndex + 1)].Extent.Text -join "`n"))
function Read-VerifiedUrl([string]$Url, [string]$Sha256) {
    if ($Url -cne 'https://example.invalid/fixed/LICENSE' -or (Get-ByteHash $fullText) -cne $Sha256) { throw 'Supplement download SHA256 differs.' }
    $script:downloads++
    return ,$fullText
}
function Assert-GitWorkspace([string]$Root, [string]$Commit) {
    $expectedCommit = if ($case -clike 'patched-tun*') { '12378839e7985283df0e4fb536b7137230356db5' } else { '5eb28f7a686858eea4f4933534ed989d3b71dc2a' }
    if ($Root -cne $fixture -or $Commit -cne $expectedCommit -or $case -ceq 'git-workspace-mismatch') {
        throw 'Fixed Git workspace differs.'
    }
    $script:gitChecks++
}
$fixture = Join-Path ([IO.Path]::GetTempPath()) ('open-remote-notices-' + [Guid]::NewGuid().ToString('N'))
$null = [IO.Directory]::CreateDirectory($fixture)
$manifestPath = Join-Path $fixture 'Cargo.toml'
$sourceFile = Join-Path $fixture 'source.rs'
$pointerFile = Join-Path $fixture 'LICENSE'
$copyingFile = Join-Path $fixture 'COPYING'
$sourceBytes = [Text.Encoding]::UTF8.GetBytes("// Original attribution.`n// Original license declaration.`n")
$fullText = [Text.Encoding]::UTF8.GetBytes("Full notice fixture.`nPermission and conditions retained.`n")
$pointerBytes = [Text.Encoding]::UTF8.GetBytes('../LICENSE')
$knownId = 'registry+https://github.com/rust-lang/crates.io-index#fixture@1.0.0'
$passed = [Collections.Generic.List[string]]::new()
$linkTargets = @(
    @{ value = '../LICENSE'; accepted = $true },
    @{ value = '..\LICENSE'; accepted = $true },
    @{ value = '../../LICENSE'; accepted = $false },
    @{ value = '../license'; accepted = $false },
    @{ value = '../LICENSE/extra'; accepted = $false },
    @{ value = 'C:\LICENSE'; accepted = $false }
)
foreach ($target in $linkTargets) {
    if ((Test-EasyTierLicenseLinkTarget $target.value) -ne $target.accepted) {
        throw "Wrong EasyTier license symlink target decision: $($target.value)"
    }
}
$passed.Add("EasyTier license symlink target preserves exact path across separators ($($linkTargets.Count) inputs)")
try {
    $sourcePath = Join-Path $fixture 'upstream'
    $fixtureManifestPath = Join-Path $sourcePath 'easytier/Cargo.toml'
    $target = 'x86_64-pc-windows-msvc'
    $null = [IO.Directory]::CreateDirectory((Join-Path $sourcePath 'easytier'))
    $releasePath = Join-Path $sourcePath "target/$target/release"
    $null = [IO.Directory]::CreateDirectory($releasePath)
    foreach ($case in @('different-payload-hash', 'wrong-target-path', 'wrong-manifest-path', 'relative-executable', 'empty-executable', 'directory-executable', 'duplicate-bin', 'package-id-mismatch', 'missing-bin')) {
        $manifestPath = $fixtureManifestPath
        $messages = [Collections.Generic.List[string]]::new()
        $artifacts = [Collections.Generic.Dictionary[string, object]]::new([StringComparer]::OrdinalIgnoreCase)
        $binaries = @{}
        $finished = 0
        $coreHashes = @{}
        foreach ($name in @('easytier-core', 'easytier-cli')) {
            $fileName = "$name.exe"
            $payloadBytes = [Text.Encoding]::UTF8.GetBytes("payload $fileName")
            $replayBytes = [Text.Encoding]::UTF8.GetBytes("replayed $fileName")
            $coreHashes[$fileName] = Get-ByteHash $payloadBytes
            $executablePath = Join-Path $releasePath $fileName
            if ($case -ceq 'wrong-target-path' -and $name -ceq 'easytier-core') {
                $executablePath = Join-Path $sourcePath "target/other/release/$fileName"
            } elseif ($case -ceq 'relative-executable' -and $name -ceq 'easytier-core') {
                $executablePath = "target/$target/release/$fileName"
            }
            if (-not [IO.Path]::IsPathFullyQualified($executablePath)) { $actualExecutablePath = Join-Path $releasePath $fileName } else { $actualExecutablePath = $executablePath }
            if (Test-Path -LiteralPath $actualExecutablePath -PathType Container) {
                [IO.Directory]::Delete($actualExecutablePath, $false)
            } elseif (Test-Path -LiteralPath $actualExecutablePath) { [IO.File]::Delete($actualExecutablePath) }
            $actualDirectory = Split-Path -Parent $actualExecutablePath
            $null = [IO.Directory]::CreateDirectory($actualDirectory)
            if ($case -ceq 'empty-executable' -and $name -ceq 'easytier-core') {
                [IO.File]::WriteAllBytes($actualExecutablePath, [byte[]]@())
            } elseif ($case -ceq 'directory-executable' -and $name -ceq 'easytier-core') {
                $null = [IO.Directory]::CreateDirectory($actualExecutablePath)
            } else { [IO.File]::WriteAllBytes($actualExecutablePath, $replayBytes) }
            $artifactManifest = if ($case -ceq 'wrong-manifest-path' -and $name -ceq 'easytier-core') {
                Join-Path $sourcePath 'other/Cargo.toml'
            } else { $manifestPath }
            $packageId = 'path+file:///fixture#easytier@2.6.4'
            if ($case -ceq 'package-id-mismatch' -and $name -ceq 'easytier-cli') {
                $packageId = 'path+file:///fixture#other@2.6.4'
            }
            if ($case -ne 'missing-bin' -or $name -ceq 'easytier-core') {
                $messages.Add((ConvertTo-Json -InputObject @{
                    reason = 'compiler-artifact'; package_id = $packageId; manifest_path = $artifactManifest
                    target = @{ kind = @('bin'); name = $name }; executable = $executablePath
                } -Compress -Depth 4))
            }
        }
        if ($case -ceq 'duplicate-bin') {
            $messages.Add((ConvertTo-Json -InputObject @{
                reason = 'compiler-artifact'; package_id = 'path+file:///fixture#easytier@2.6.4'; manifest_path = $manifestPath
                target = @{ kind = @('bin'); name = 'easytier-core' }; executable = (Join-Path $releasePath 'easytier-core.exe')
            } -Compress -Depth 4))
        }
        $messages.Add('{"reason":"build-finished","success":true}')
        $caught = ''
        try { . $artifactBlock } catch { $caught = $_.Exception.Message }
        if ($case -ceq 'different-payload-hash') {
            if ($caught -ne '' -or $artifacts.Count -ne 1 -or $binaries.Count -ne 2) {
                throw "Cargo replay should accept different bytes at the fixed target paths: error=$caught artifacts=$($artifacts.Count) binaries=$($binaries.Count) messages=$($messages.Count)"
            }
        } else {
            $expectedRefusal = switch ($case) {
                'wrong-target-path' { 'Cargo binary artifact has an unexpected target output path:*' }
                'wrong-manifest-path' { 'Cargo binary artifact has an unexpected manifest path:*' }
                'relative-executable' { 'Cargo binary artifact has no absolute executable path:*' }
                { $_ -in @('empty-executable', 'directory-executable') } { 'Required nonempty regular file is unavailable:*' }
                'duplicate-bin' { 'Cargo emitted a duplicate binary artifact:*' }
                'package-id-mismatch' { 'Cargo artifact package identity changed.' }
                'missing-bin' { 'Incomplete Cargo artifact evidence.' }
            }
            if ($caught -cnotlike $expectedRefusal) { throw "Wrong Cargo artifact refusal for ${case}: $caught" }
        }
        $passed.Add("Cargo artifact collection / $case")
    }
    $sourcePath = $fixture
    $manifestPath = Join-Path $fixture 'Cargo.toml'

    foreach ($case in @('fixed-source', 'changed-source', 'missing-source', 'unknown-package', 'unknown-version', 'metadata-mismatch', 'wrong-origin', 'known-pointer', 'changed-pointer', 'unknown-pointer', 'bad-download', 'known-git', 'wrong-git-ref', 'git-workspace-mismatch', 'patched-tun', 'patched-tun-wrong-path', 'patched-tun-wrong-version', 'patched-tun-wrong-origin', 'patched-tun-changed-source')) {
        [IO.File]::WriteAllBytes($sourceFile, $sourceBytes)
        if ($case -in @('changed-source', 'patched-tun-changed-source')) { [IO.File]::AppendAllText($sourceFile, 'changed') }
        if ($case -eq 'missing-source') { Remove-Item -LiteralPath $sourceFile }
        if ($case -match 'pointer') { [IO.File]::WriteAllBytes($pointerFile, $pointerBytes) }
        if ($case -eq 'changed-pointer') { [IO.File]::AppendAllText($pointerFile, 'changed') }
        if ($case -match 'git') { [IO.File]::WriteAllBytes($copyingFile, $fullText) }
        $checks = @{ 'source.rs' = Get-ByteHash $sourceBytes }
        $pointers = @()
        if ($case -in @('known-pointer', 'changed-pointer')) {
            $checks['LICENSE'] = Get-ByteHash $pointerBytes
            $pointers = @('LICENSE')
        }
        $registrySupplements = @{
            $knownId = @{ checks = $checks; embedded = @('source.rs'); pointers = $pointers; notices = @(
                @{ label = 'fixed full text'; url = 'https://example.invalid/fixed/LICENSE'; sha256 = $(if ($case -eq 'bad-download') { '0' * 64 } else { Get-ByteHash $fullText }) }
            ) }
        }
        $artifactId = switch ($case) {
            'unknown-package' { $knownId.Replace('fixture@', 'unknown@') }
            'unknown-version' { $knownId.Replace('@1.0.0', '@2.0.0') }
            'metadata-mismatch' { $knownId.Replace('fixture@', 'mismatch@') }
            'wrong-origin' { $knownId.Replace('crates.io-index', 'other-index') }
            'known-git' { 'git+https://github.com/EasyTier/service-manager-rs.git?branch=main#fixture@1.0.0' }
            'git-workspace-mismatch' { 'git+https://github.com/EasyTier/service-manager-rs.git?branch=main#fixture@1.0.0' }
            'wrong-git-ref' { 'git+https://github.com/EasyTier/service-manager-rs.git?branch=unreviewed#fixture@1.0.0' }
            default { $knownId }
        }
        $package = @{ name = 'fixture'; version = '1.0.0'; manifest_path = $manifestPath; license_file = $null }
        if ($case -clike 'patched-tun*') {
            $rustTunPath = if ($case -ceq 'patched-tun-wrong-path') { Join-Path $fixture 'unreviewed' } else { $fixture }
            $rustTunCommit = '12378839e7985283df0e4fb536b7137230356db5'
            $package.name = 'tun-easytier'
            $package.version = if ($case -ceq 'patched-tun-wrong-version') { '1.1.2' } else { '1.1.1' }
            $artifactId = 'path+' + ([uri]::new($fixture + [IO.Path]::DirectorySeparatorChar)).AbsoluteUri.TrimEnd('/') + "#tun-easytier@$($package.version)"
            if ($case -ceq 'patched-tun-wrong-origin') { $artifactId = 'registry+https://github.com/rust-lang/crates.io-index#tun-easytier@1.1.1' }
            $registrySupplements = @{
                'open-remote-patched-rust-tun#tun-easytier@1.1.1' = @{ checks = $checks; embedded = @('source.rs'); pointers = @(); notices = @() }
            }
        }
        if ($case -ceq 'unknown-package') { $package.name = 'unknown' }
        if ($case -ceq 'unknown-version') { $package.version = '2.0.0' }
        $artifacts = @{ $manifestPath = @{ package_id = $artifactId } }
        $record = @{ Workspace = $fixture }
        $noticeSections = [Collections.Generic.SortedDictionary[string, byte[]]]::new([StringComparer]::Ordinal)
        $noticeRecords = [Collections.Generic.List[string]]::new()
        $seenNotices = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
        $easyTierLinks = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
        $gitLinkPaths = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
        $script:downloads = 0
        $script:gitChecks = 0
        $caught = ''
        try { & $noticeBlock } catch { $caught = $_.Exception.Message }
        if ($case -in @('fixed-source', 'known-pointer')) {
            if ($caught -ne '' -or $noticeSections.Count -ne 2 -or $downloads -ne 1 -or
                (Get-ByteHash $noticeSections["Cargo $knownId / source.rs"]) -cne (Get-ByteHash $sourceBytes) -or
                (Get-ByteHash $noticeSections["Cargo $knownId supplemental / fixed full text"]) -cne (Get-ByteHash $fullText)) {
                throw "Original source or full supplemental bytes were not retained for ${case}: $caught"
            }
        } elseif ($case -ceq 'known-git') {
            if ($caught -ne '' -or $gitChecks -ne 1 -or $downloads -ne 0 -or $noticeSections.Count -ne 1) {
                throw "Fixed Git artifact did not pass its workspace verifier: $caught"
            }
        } elseif ($case -ceq 'patched-tun') {
            if ($caught -ne '' -or $gitChecks -ne 1 -or $downloads -ne 0 -or $noticeSections.Count -ne 1 -or
                (Get-ByteHash $noticeSections["Cargo $artifactId / source.rs"]) -cne (Get-ByteHash $sourceBytes)) {
                throw "Patched rust-tun source path or embedded full notice was not verified: $caught"
            }
        } elseif ($caught -eq '') { throw "Invalid notice case accepted: $case" }
        if ($case -notin @('fixed-source', 'known-pointer', 'known-git', 'unknown-pointer', 'patched-tun') -and
            ($downloads -ne 0 -or $noticeSections.Count -ne 0)) { throw "Invalid source was collected or downloaded before rejection: $case" }
        $expectedRefusal = switch ($case) {
            { $_ -in @('unknown-package', 'unknown-version') } { 'No full notice material for compiled package:*' }
            'metadata-mismatch' { 'Cargo metadata and artifact package names or versions differ.' }
            { $_ -in @('wrong-origin', 'wrong-git-ref') } { 'Unsupported Cargo artifact source or Git ref:*' }
            { $_ -in @('changed-source', 'changed-pointer') } { 'Pinned registry notice source differs:*' }
            'git-workspace-mismatch' { 'Fixed Git workspace differs.' }
            'unknown-pointer' { 'Unresolved notice link:*' }
            'bad-download' { 'Supplement download SHA256 differs.' }
            { $_ -in @('patched-tun-wrong-path', 'patched-tun-wrong-version', 'patched-tun-wrong-origin') } { 'Compiled rust-tun must come from the fixed patched source checkout.' }
            'patched-tun-changed-source' { 'Pinned registry notice source differs:*' }
            default { '' }
        }
        if ($expectedRefusal -ne '' -and $caught -cnotlike $expectedRefusal) { throw "Wrong refusal for ${case}: $caught" }
        $passed.Add($case)
        if (Test-Path -LiteralPath $pointerFile) { Remove-Item -LiteralPath $pointerFile }
        if (Test-Path -LiteralPath $copyingFile) { Remove-Item -LiteralPath $copyingFile }
    }
    & {
        $sourcePath = $fixture
        $packageRoot = Join-Path $fixture 'easytier'
        $assetsRoot = Join-Path $fixture 'assets'
        $assetsLink = Join-Path $packageRoot 'assets'
        $assetsNotice = Join-Path $assetsRoot 'COPYING'
        $null = [IO.Directory]::CreateDirectory($packageRoot)
        $null = [IO.Directory]::CreateDirectory($assetsRoot)
        try {
            [IO.File]::WriteAllBytes($assetsNotice, $fullText)
            function Get-ChildItem([string]$LiteralPath, [switch]$Force) {
                if ($LiteralPath -ceq $packageRoot -and $case -cnotlike 'assets-text*') {
                    [pscustomobject]@{
                        FullName = $(if ($case -ceq 'assets-unknown-link') { Join-Path $packageRoot 'unknown' } else { $assetsLink })
                        Name = $(if ($case -ceq 'assets-unknown-link') { 'unknown' } else { 'assets' })
                        PSIsContainer = $true; Attributes = [IO.FileAttributes]::Directory -bor [IO.FileAttributes]::ReparsePoint
                        LinkType = $(if ($case -ceq 'assets-junction') { 'Junction' } else { 'SymbolicLink' })
                        LinkTarget = $(if ($case -ceq 'assets-changed-target') { '../../assets' } elseif ($case -ceq 'assets-target-case') { '../Assets' } else { '..\assets' })
                    }
                } else { Microsoft.PowerShell.Management\Get-ChildItem -LiteralPath $LiteralPath -Force:$Force }
            }
            function Get-Item([string]$LiteralPath, [switch]$Force) {
                if ($LiteralPath -ceq $sourcePath -and $case -ceq 'assets-reparse-source') {
                    [pscustomobject]@{
                        FullName = $sourcePath; PSIsContainer = $true
                        Attributes = [IO.FileAttributes]::Directory -bor [IO.FileAttributes]::ReparsePoint
                    }
                } elseif ($LiteralPath -ceq $assetsRoot -and $case -in @('assets-reparse-target', 'assets-file-target')) {
                    [pscustomobject]@{
                        FullName = $assetsRoot; PSIsContainer = $case -cne 'assets-file-target'
                        Attributes = $(if ($case -ceq 'assets-reparse-target') { [IO.FileAttributes]::Directory -bor [IO.FileAttributes]::ReparsePoint } else { [IO.FileAttributes]::Normal })
                    }
                } else { Microsoft.PowerShell.Management\Get-Item -LiteralPath $LiteralPath -Force:$Force }
            }
            foreach ($case in @('assets-link', 'assets-text', 'assets-changed-target', 'assets-target-case', 'assets-unindexed-link', 'assets-unknown-link', 'assets-reparse-target', 'assets-file-target', 'assets-junction', 'assets-text-padded', 'assets-reparse-source')) {
                $targetText = if ($case -ceq 'assets-text-padded') { '../assets ' } else { '../assets' }
                [IO.File]::WriteAllBytes($assetsLink, [Text.Encoding]::UTF8.GetBytes($targetText))
                $gitLinkPaths = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
                $easyTierLinks = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
                if ($case -cne 'assets-unindexed-link') { $null = $gitLinkPaths.Add($assetsLink) }
                $caught = ''
                $files = $null
                try { $files = Get-NoticeFiles $packageRoot $true } catch { $caught = $_.Exception.Message }
                if ($case -in @('assets-link', 'assets-text')) {
                    if ($caught -ne '' -or $files.Count -ne 1 -or $files[0] -cne $assetsNotice -or
                        (Get-ByteHash (Read-RequiredFile $files[0])) -cne (Get-ByteHash $fullText)) {
                        throw "Fixed assets link did not retain its target notice for ${case}: $caught"
                    }
                } else {
                    $expected = if ($case -in @('assets-changed-target', 'assets-target-case', 'assets-junction', 'assets-text-padded')) { 'Unexpected EasyTier assets symlink.' }
                        elseif ($case -in @('assets-unindexed-link', 'assets-unknown-link')) { 'Unreviewed notice reparse point:*' }
                        else { 'Notice directory must not be a reparse point:*' }
                    if ($caught -cnotlike $expected) { throw "Wrong assets link refusal for ${case}: $caught" }
                }
                $passed.Add($case)
            }
        } finally {
            foreach ($file in @($assetsLink, $assetsNotice)) {
                if (Test-Path -LiteralPath $file) { Remove-Item -LiteralPath $file }
            }
            [IO.Directory]::Delete($packageRoot, $false)
            [IO.Directory]::Delete($assetsRoot, $false)
        }
    }
} finally {
    foreach ($file in @($sourceFile, $pointerFile, $copyingFile)) {
        if (Test-Path -LiteralPath $file) { Remove-Item -LiteralPath $file }
    }
    $sourceRoot = [IO.Path]::GetFullPath((Join-Path $fixture 'upstream'))
    $fixturePrefix = [IO.Path]::GetFullPath($fixture).TrimEnd('\', '/') + [IO.Path]::DirectorySeparatorChar
    if ($sourceRoot.StartsWith($fixturePrefix, [StringComparison]::OrdinalIgnoreCase) -and (Test-Path -LiteralPath $sourceRoot)) {
        Remove-Item -LiteralPath $sourceRoot -Recurse -Force
    }
    [IO.Directory]::Delete($fixture, $false)
}
[pscustomobject]@{ check = 'actual Cargo artifact and notice blocks; filesystem and bytes only'; cases = $passed; count = $passed.Count; result = 'PASS' } | ConvertTo-Json -Depth 3
