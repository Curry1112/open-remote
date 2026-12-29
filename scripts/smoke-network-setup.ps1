$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

if (-not $IsWindows -or $env:GITHUB_ACTIONS -ne 'true' -or
    $env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or $env:RUNNER_OS -ne 'Windows') {
    throw 'Network setup smoke requires a disposable GitHub-hosted Windows runner.'
}
if ($args.Count -ne 0) { throw 'Network setup smoke does not accept arguments.' }
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
if (-not ([Security.Principal.WindowsPrincipal]::new($identity)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'Network setup tests require an elevated runner.'
}
if ([string]::IsNullOrWhiteSpace($env:RUNNER_TEMP) -or -not [IO.Path]::IsPathFullyQualified($env:RUNNER_TEMP)) {
    throw 'An absolute runner temporary directory is required.'
}
$testVariables = @('OPEN_REMOTE_NETWORK_VM_TEST', 'OPEN_REMOTE_NETWORK_TEST_SOURCE', 'OPEN_REMOTE_NETWORK_TEST_USER', 'OPEN_REMOTE_NETWORK_TEST_PASSWORD', 'OPEN_REMOTE_NETWORK_TEST_SID')
foreach ($name in $testVariables) {
    if (Test-Path -LiteralPath "Env:$name") { throw 'Network setup test environment must initially be empty.' }
}
$repoPath = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$sourcePath = Join-Path $repoPath 'local/network-core'
$setupBinary = Join-Path $repoPath 'local/network-setup.exe'
$setupFile = $null
$setupHash = $null

function Get-SetupSmokeHash([IO.FileStream]$File) {
    $File.Position = 0
    $hash = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($File)).ToLowerInvariant()
    $File.Position = 0
    return $hash
}
$runnerTemp = [IO.Path]::GetFullPath($env:RUNNER_TEMP).TrimEnd('\')
$workPath = Join-Path $runnerTemp "open-remote-setup-$([guid]::NewGuid().ToString('N'))"
if (-not [IO.Path]::GetFullPath($workPath).StartsWith("$runnerTemp\", [StringComparison]::OrdinalIgnoreCase)) {
    throw 'Setup test output must remain inside the runner temporary directory.'
}
New-Item -ItemType Directory -Path $workPath | Out-Null
$testBinary = Join-Path $workPath 'setup.test.exe'
$ownedUserSid = $null
try {
    $setupItem = Get-Item -LiteralPath $setupBinary -Force
    if ($setupItem.PSIsContainer -or ($setupItem.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $setupItem.Length -eq 0) {
        throw 'The current setup must be a nonempty regular file.'
    }
    $setupFile = [IO.File]::Open($setupBinary, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
    $setupHash = Get-SetupSmokeHash $setupFile
    $expectedSetupHash = $env:OPEN_REMOTE_NETWORK_SETUP_SHA256
    if ([string]::IsNullOrEmpty($expectedSetupHash) -or $expectedSetupHash -cnotmatch '^[0-9a-f]{64}$' -or
        $setupHash.ToLowerInvariant() -cne $expectedSetupHash) {
        throw 'Staged network artifact does not match the setup executable.'
    }
    & go -C (Join-Path $repoPath 'engines/network') test -mod=readonly -tags network_setup -c -o $testBinary
    if ($LASTEXITCODE -ne 0) { throw 'Network setup test compilation failed.' }

    $userName = "orns$([guid]::NewGuid().ToString('N').Substring(0, 12))"
    $password = [Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32)) + 'aA1!'
    $createdUser = New-LocalUser -Name $userName -Password (ConvertTo-SecureString $password -AsPlainText -Force) -Description 'Disposable Open Remote setup verification'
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
    $testOutput = @(& $testBinary '-test.v' '-test.count=1' '-test.run=^(TestSetupInventory|TestSetupStreamRecords|TestSetupFixture)$' 2>&1)
    $testExitCode = $LASTEXITCODE
    $testOutput | ForEach-Object { Write-Host $_ }
    $report = $testOutput -join "`n"
    if ($testExitCode -ne 0 -or $report -match '(?m)^\s*--- SKIP:') {
        throw 'Every network setup test must run and pass without skips.'
    }
    $required = @(
        'TestSetupInventory', 'TestSetupStreamRecords', 'TestSetupFixture',
        'TestSetupFixture/command-arguments', 'TestSetupFixture/install-and-uninstall',
        'TestSetupFixture/preexisting-empty-directory', 'TestSetupFixture/preexisting-file',
        'TestSetupFixture/preexisting-reparse', 'TestSetupFixture/preexisting-sentinel-directory',
        'TestSetupFixture/ordinary-user', 'TestSetupFixture/no-delete-sharing', 'TestSetupFixture/stream-query-zero-file',
        'TestSetupFixture/uninstall-rejects-unknown-file', 'TestSetupFixture/uninstall-rejects-subdirectory',
        'TestSetupFixture/uninstall-rejects-reparse', 'TestSetupFixture/uninstall-rejects-writable',
        'TestSetupFixture/uninstall-rejects-readonly', 'TestSetupFixture/uninstall-rejects-corrupt-core',
        'TestSetupFixture/uninstall-rejects-corrupt-helper', 'TestSetupFixture/uninstall-rejects-missing-helper',
        'TestSetupFixture/uninstall-rejects-changed-manifest', 'TestSetupFixture/uninstall-rejects-core-ADS',
        'TestSetupFixture/uninstall-rejects-directory-ADS', 'TestSetupFixture/uninstall-rejects-long-ADS',
        'TestSetupFixture/install-rolls-back-partial-write', 'TestSetupFixture/install-rolls-back-completed-write',
        'TestSetupFixture/install-rolls-back-postverify', 'TestSetupFixture/rollback-owned',
        'TestSetupFixture/rollback-unknown', 'TestSetupFixture/rollback-missing-identity',
        'TestSetupFixture/rollback-replaced-identity', 'TestSetupFixture/rollback-readonly',
        'TestSetupFixture/rollback-file-ADS', 'TestSetupFixture/rollback-directory-ADS'
    )
    foreach ($name in $required) {
        if ($report -notmatch "(?m)^\s*--- PASS: $([regex]::Escape($name)) \(") {
            throw "Required network setup test did not pass: $name"
        }
    }
} finally {
    $password = $null
    foreach ($name in $testVariables) { Remove-Item -LiteralPath "Env:$name" -ErrorAction SilentlyContinue }
    try {
        if ($null -ne $ownedUserSid) {
            Remove-LocalUser -SID $ownedUserSid
            if ($null -ne (Get-LocalUser -SID $ownedUserSid -ErrorAction SilentlyContinue)) {
                throw 'The owned disposable setup test account was not removed.'
            }
        }
    } finally {
        try {
            if (Test-Path -LiteralPath $testBinary) { Remove-Item -LiteralPath $testBinary }
            if (@(Get-ChildItem -LiteralPath $workPath -Force).Count -ne 0) {
                throw 'Unexpected setup test output prevents removal of the test directory.'
            }
            Remove-Item -LiteralPath $workPath
        } finally {
            if ($null -ne $setupFile) {
                try {
                    if ((Get-SetupSmokeHash $setupFile) -cne $setupHash) {
                        throw 'Setup executable changed; preserving it.'
                    }
                } finally { $setupFile.Dispose() }
                Remove-Item -LiteralPath $setupBinary
                if (Test-Path -LiteralPath $setupBinary) { throw 'The owned setup executable was not removed.' }
            }
        }
    }
}
Write-Host 'Protected network setup tests passed; the disposable account, setup executable and test executable were removed.'
