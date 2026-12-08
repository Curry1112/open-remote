$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

if (-not $IsWindows -or $env:GITHUB_ACTIONS -ne 'true' -or
    $env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or $env:RUNNER_OS -ne 'Windows') {
    throw 'Network payload smoke requires a disposable GitHub-hosted Windows runner.'
}
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
if (-not ([Security.Principal.WindowsPrincipal]::new($identity)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'Network payload fixture creation requires an elevated runner.'
}
if ([string]::IsNullOrWhiteSpace($env:RUNNER_TEMP) -or -not [IO.Path]::IsPathFullyQualified($env:RUNNER_TEMP)) {
    throw 'An absolute runner temporary directory is required.'
}
$testVariables = @('OPEN_REMOTE_NETWORK_VM_TEST', 'OPEN_REMOTE_NETWORK_TEST_SOURCE', 'OPEN_REMOTE_NETWORK_TEST_USER', 'OPEN_REMOTE_NETWORK_TEST_PASSWORD', 'OPEN_REMOTE_NETWORK_TEST_SID')
foreach ($name in $testVariables) {
    if (Test-Path -LiteralPath "Env:$name") { throw 'Network payload test environment must initially be empty.' }
}
$repoPath = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$sourcePath = Join-Path $repoPath 'local/network-core'
foreach ($name in @('easytier-core.exe', 'easytier-cli.exe', 'wintun.dll', 'build.json')) {
    if (-not (Test-Path -LiteralPath (Join-Path $sourcePath $name) -PathType Leaf)) {
        throw 'The current verified network build is required for the payload fixture.'
    }
}
$runnerTemp = [IO.Path]::GetFullPath($env:RUNNER_TEMP).TrimEnd('\')
$workPath = Join-Path $runnerTemp "open-remote-payload-$([guid]::NewGuid().ToString('N'))"
if (-not [IO.Path]::GetFullPath($workPath).StartsWith("$runnerTemp\", [StringComparison]::OrdinalIgnoreCase)) {
    throw 'Payload test output must remain inside the runner temporary directory.'
}
New-Item -ItemType Directory -Path $workPath | Out-Null
$testBinary = Join-Path $workPath 'payload.test.exe'
$ownedUserSid = $null
try {
    & go -C (Join-Path $repoPath 'engines/network') test -mod=readonly -c -o $testBinary
    if ($LASTEXITCODE -ne 0) { throw 'Network payload test compilation failed.' }

    $userName = "ornv$([guid]::NewGuid().ToString('N').Substring(0, 12))"
    $password = [Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32)) + 'aA1!'
    $createdUser = New-LocalUser -Name $userName -Password (ConvertTo-SecureString $password -AsPlainText -Force) -Description 'Disposable Open Remote payload verification'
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
    $testOutput = @(& $testBinary '-test.v' '-test.count=1' 2>&1)
    $testExitCode = $LASTEXITCODE
    $testOutput | ForEach-Object { Write-Host $_ }
    $report = $testOutput -join "`n"
    if ($testExitCode -ne 0 -or $report -match '(?m)^\s*--- SKIP:') {
        throw 'Every network payload test must run and pass without skips.'
    }
    $requiredPayloadTests = @(
        'TestPatchBindings', 'TestManifest', 'TestDescriptorPolicy',
        'TestFixtureDescriptor', 'TestSetupInventory', 'TestSetupStreamRecords',
        'TestHelperProtocol', 'TestHelperIdentity', 'TestHelperPipePolicy',
        'TestJoinProtocol', 'TestJoinProtocolFrameBodiesAreStrictJSON', 'TestJoinPolicy', 'TestJoinOwnedSnapshot',
        'TestInstalledFixture', 'TestInstalledFixture/ordinary-user'
    )
    foreach ($name in $requiredPayloadTests) {
        if ($report -notmatch "(?m)^\s*--- PASS: $([regex]::Escape($name)) \(") {
            throw 'Required network payload and ordinary-user tests did not pass.'
        }
    }
} finally {
    $password = $null
    foreach ($name in $testVariables) { Remove-Item -LiteralPath "Env:$name" -ErrorAction SilentlyContinue }
    try {
        if ($null -ne $ownedUserSid) {
            Remove-LocalUser -SID $ownedUserSid
            if ($null -ne (Get-LocalUser -SID $ownedUserSid -ErrorAction SilentlyContinue)) {
                throw 'The owned disposable payload test account was not removed.'
            }
        }
    } finally {
        if (Test-Path -LiteralPath $testBinary) { Remove-Item -LiteralPath $testBinary }
        if (@(Get-ChildItem -LiteralPath $workPath -Force).Count -ne 0) {
            throw 'Unexpected payload test output prevents removal of the test directory.'
        }
        Remove-Item -LiteralPath $workPath
    }
}
Write-Host 'Protected payload tests passed, including actual files and the ordinary-user boundary; the disposable account and test executable were removed.'
