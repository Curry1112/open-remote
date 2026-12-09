$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

if (-not $IsWindows -or $env:GITHUB_ACTIONS -ne 'true' -or
    $env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or $env:RUNNER_OS -ne 'Windows') {
    throw 'Network helper smoke requires a disposable GitHub-hosted Windows runner.'
}
if ($args.Count -ne 0) { throw 'Network helper smoke does not accept arguments.' }
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
if (-not ([Security.Principal.WindowsPrincipal]::new($identity)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'Network helper tests require an elevated runner.'
}
if ([IntPtr]::Size -ne 8 -or [string]::IsNullOrWhiteSpace($env:RUNNER_TEMP) -or
    -not [IO.Path]::IsPathFullyQualified($env:RUNNER_TEMP)) {
    throw 'An absolute runner temporary directory and an amd64 host are required.'
}
$testVariables = @('OPEN_REMOTE_NETWORK_VM_TEST', 'OPEN_REMOTE_NETWORK_TEST_SOURCE', 'OPEN_REMOTE_NETWORK_TEST_USER', 'OPEN_REMOTE_NETWORK_TEST_PASSWORD', 'OPEN_REMOTE_NETWORK_TEST_SID')
foreach ($name in $testVariables) {
    if (Test-Path -LiteralPath "Env:$name") { throw 'Network helper test environment must initially be empty.' }
}
$target = Join-Path ([Environment]::GetFolderPath([Environment+SpecialFolder]::ProgramFiles)) 'Open Remote Network'
if (Test-Path -LiteralPath $target) { throw 'The fixed network installation must not already exist.' }

function Open-HelperSmokeFile([string]$Path) {
    $item = Get-Item -LiteralPath $Path -Force
    if ($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $item.Length -eq 0) {
        throw 'A current-build nonempty regular file is required.'
    }
    return [IO.File]::Open($item.FullName, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
}

function Get-HelperSmokeHash([IO.FileStream]$File) {
    $File.Position = 0
    $hash = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($File)).ToLowerInvariant()
    $File.Position = 0
    return $hash
}

$repoPath = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$sourcePath = Join-Path $repoPath 'local/network-core'
$setupBinary = Join-Path $repoPath 'local/network-setup.exe'
$helperBinary = Join-Path $repoPath 'local/network-helper.exe'
$embeddedHelper = Join-Path $repoPath 'engines/network/setup-payload/network-helper.exe'
$inventoryPath = Join-Path $repoPath 'engines/network/setup-payload/inventory.json'
$sourceRecord = Join-Path $repoPath 'engines/network/setup-payload/SOURCE.txt'
$runnerTemp = [IO.Path]::GetFullPath($env:RUNNER_TEMP).TrimEnd('\')
$workPath = Join-Path $runnerTemp "open-remote-helper-$([guid]::NewGuid().ToString('N'))"
if (-not [IO.Path]::GetFullPath($workPath).StartsWith("$runnerTemp\", [StringComparison]::OrdinalIgnoreCase)) {
    throw 'Helper test output must remain inside the runner temporary directory.'
}
$testBinary = Join-Path $workPath 'helper.test.exe'
$setupFile = $null
$helperFile = $null
$testFile = $null
$setupHash = $null
$helperHash = $null
$testHash = $null
$ownedUserSid = $null
$workCreated = $false
$buildVerified = $false
try {
    # These read handles deny replacement or mutation throughout native execution.
    $setupFile = Open-HelperSmokeFile $setupBinary
    $helperFile = Open-HelperSmokeFile $helperBinary
    $setupHash = Get-HelperSmokeHash $setupFile
    $helperHash = Get-HelperSmokeHash $helperFile
    $expectedSetupHash = $env:OPEN_REMOTE_NETWORK_SETUP_SHA256
    if ([string]::IsNullOrEmpty($expectedSetupHash) -or $expectedSetupHash -cnotmatch '^[0-9a-f]{64}$' -or
        $setupHash.ToLowerInvariant() -cne $expectedSetupHash) {
        throw 'Staged network artifact does not match the setup executable.'
    }
    $inventory = Get-Content -LiteralPath $inventoryPath -Raw | ConvertFrom-Json -AsHashtable
    if ($inventory.files['network-helper.exe'] -cne $helperHash -or
        (Get-FileHash -LiteralPath $embeddedHelper -Algorithm SHA256).Hash.ToLowerInvariant() -cne $helperHash) {
        throw 'The staged helper does not match the current embedded inventory.'
    }
    $projectCommit = & git -C $repoPath rev-parse HEAD
    if ($LASTEXITCODE -ne 0 -or $projectCommit -cnotmatch '^[0-9a-f]{40}$') { throw 'Current project source is unavailable.' }
    $sourceText = Get-Content -LiteralPath $sourceRecord -Raw
    if ($sourceText -notmatch "(?m)^Project commit: $([regex]::Escape($projectCommit))\r?$" -or
        $sourceText -notmatch "(?m)^Network helper SHA256: $helperHash\r?$") {
        throw 'The helper source record does not match this build.'
    }
    foreach ($name in @('easytier-core.exe', 'easytier-cli.exe', 'wintun.dll', 'build.json')) {
        $file = Open-HelperSmokeFile (Join-Path $sourcePath $name)
        $file.Dispose()
    }
    $buildVerified = $true
    Write-Host "Verified current helper SHA256: $helperHash"
    Write-Host "Verified current setup SHA256: $setupHash"
    New-Item -ItemType Directory -Path $workPath | Out-Null
    $workCreated = $true
    & go -C (Join-Path $repoPath 'engines/network') test -mod=readonly -tags network_setup -c -o $testBinary
    if ($LASTEXITCODE -ne 0) { throw 'Network helper test compilation failed.' }
    $testFile = Open-HelperSmokeFile $testBinary
    $testHash = Get-HelperSmokeHash $testFile

    $userName = "ornh$([guid]::NewGuid().ToString('N').Substring(0, 12))"
    $password = [Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32)) + 'aA1!'
    $createdUser = New-LocalUser -Name $userName -Password (ConvertTo-SecureString $password -AsPlainText -Force) -Description 'Disposable Open Remote helper verification'
    $ownedUserSid = $createdUser.SID
    if (@(Get-LocalGroupMember -SID 'S-1-5-32-545' | Where-Object SID -EQ $ownedUserSid).Count -eq 0) {
        Add-LocalGroupMember -SID 'S-1-5-32-545' -Member $createdUser
    }
    $env:OPEN_REMOTE_NETWORK_VM_TEST = '1'
    $env:OPEN_REMOTE_NETWORK_TEST_SOURCE = $sourcePath
    $env:OPEN_REMOTE_NETWORK_TEST_USER = $userName
    $env:OPEN_REMOTE_NETWORK_TEST_PASSWORD = $password
    $env:OPEN_REMOTE_NETWORK_TEST_SID = $ownedUserSid.Value
    $password = $null
    $testOutput = @(& $testBinary '-test.v' '-test.count=1' '-test.timeout=240s' '-test.run=^(TestHelperFixture|TestHelperChildFixture|TestJoinNative)$' 2>&1)
    $testExitCode = $LASTEXITCODE
    $testOutput | ForEach-Object { Write-Host $_ }
    $report = $testOutput -join "`n"
    if ($testExitCode -ne 0 -or $report -match '(?m)^\s*--- (?:FAIL|SKIP):') {
        throw 'Every network helper test must run and pass without skips.'
    }
    $requiredHelperCases = @(
        'command-arguments', 'protected-probe-roundtrip', 'probe-image-not-fixed', 'probe-missing-helper',
        'ordinary-helper-denied', 'foreign-account-denied', 'broker-creation-mismatch',
        'wrong-client-pid', 'wrong-server-pid', 'pipe-name-squatted', 'pipe-second-instance-denied',
        'wrong-state-frame', 'truncated-frame', 'connect-timeout', 'exchange-timeout',
        'fragmented-deadline', 'broker-exit-before-connect', 'broker-exit-during-exchange',
        'helper-abnormal-exit', 'helper-exit-timeout', 'overlapped-deadline',
        'connect-cancel-drained', 'read-close-cancels', 'restricted-medium-identity',
        'restricted-medium-roundtrip', 'restricted-medium-no-create-instance',
        'restricted-medium-no-write-dac', 'restricted-medium-no-write-owner',
        'restricted-medium-owner-rights', 'low-integrity-write-denied', 'exact-cleanup'
    )
    $requiredJoinCases = @('protected-locate', 'broker-cancel-before-auth', 'no-peer-waits-and-leave-is-honest',
        'core-is-owned-by-kill-on-close-job', 'private-state-writer-is-overlapped-and-bounded')
    $required = @('TestHelperFixture', 'TestHelperChildFixture', 'TestJoinNative') +
        @($requiredHelperCases | ForEach-Object { "TestHelperFixture/$_" }) +
        @($requiredJoinCases | ForEach-Object { "TestJoinNative/$_" })
    foreach ($name in $required) {
        if ($report -notmatch "(?m)^\s*--- PASS: $([regex]::Escape($name)) \(") {
            throw "Required network helper test did not pass: $name"
        }
    }
} finally {
    $password = $null
    foreach ($name in $testVariables) { Remove-Item -LiteralPath "Env:$name" -ErrorAction SilentlyContinue }
    $cleanupErrors = [Collections.Generic.List[string]]::new()
    if (Test-Path -LiteralPath $target) { $cleanupErrors.Add('The helper fixture left a fixed installation; preserving it.') }
    try {
        if ($null -ne $ownedUserSid) {
            Remove-LocalUser -SID $ownedUserSid
            if ($null -ne (Get-LocalUser -SID $ownedUserSid -ErrorAction SilentlyContinue)) {
                throw 'The owned helper test account was not removed.'
            }
        }
    } catch { $cleanupErrors.Add('The owned helper test account cleanup failed.') }
    foreach ($entry in @(
        @{ File = $testFile; Hash = $testHash; Path = $testBinary; Delete = $true },
        @{ File = $helperFile; Hash = $helperHash; Path = $helperBinary; Delete = $buildVerified },
        @{ File = $setupFile; Hash = $setupHash; Path = $setupBinary; Delete = $false }
    )) {
        if ($null -eq $entry.File) { continue }
        $verified = $false
        try {
            if ((Get-HelperSmokeHash $entry.File) -cne $entry.Hash) { throw 'An owned executable changed; preserving it.' }
            $verified = $true
        } catch { $cleanupErrors.Add('Owned executable verification failed; preserving it.') }
        finally { $entry.File.Dispose() }
        if ($verified -and $entry.Delete) {
            try {
                Remove-Item -LiteralPath $entry.Path
                if (Test-Path -LiteralPath $entry.Path) { throw 'An owned executable was not removed.' }
            } catch { $cleanupErrors.Add('Owned executable cleanup failed.') }
        }
    }
    if ($workCreated) {
        try {
            if (@(Get-ChildItem -LiteralPath $workPath -Force).Count -ne 0) {
                throw 'Unexpected helper test output prevents directory removal.'
            }
            Remove-Item -LiteralPath $workPath
        } catch { $cleanupErrors.Add('Owned helper test directory cleanup failed; preserving unexpected content.') }
    }
    if ($cleanupErrors.Count -ne 0) { throw ($cleanupErrors -join ' ') }
}
Write-Host 'Helper bootstrap tests passed; owned processes, pipes, installation, account, staging helper and test executable were removed; the verified setup executable is retained for setup smoke.'
