$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

if (-not $IsWindows -or $env:GITHUB_ACTIONS -ne 'true' -or
    $env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or $env:RUNNER_OS -ne 'Windows') {
    throw 'Network core smoke requires a disposable GitHub-hosted Windows runner.'
}
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
if (-not ([Security.Principal.WindowsPrincipal]::new($identity)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'Network core smoke requires an administrator on the disposable runner.'
}

$repoPath = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$payloadPath = Join-Path $repoPath 'local/network-core'
$checks = [Collections.Generic.List[string]]::new()
$script:stage = 'verify pinned build bytes'
$script:core = $null
$script:coreOutput = $null
$script:coreError = $null
$machine = [Microsoft.Win32.RegistryKey]::OpenBaseKey('LocalMachine', 'Registry64')
$sentinelPaths = [Collections.Generic.List[string]]::new()
$dllDirectories = [Collections.Generic.List[string]]::new()
$dllFiles = [Collections.Generic.List[object]]::new()

function Require([bool] $Condition, [string] $Label) {
    if (-not $Condition) { $script:stage = $Label; throw 'Network core condition failed.' }
}

function Wait-Condition([string] $Label, [scriptblock] $Condition) {
    $script:stage = $Label
    $clock = [Diagnostics.Stopwatch]::StartNew()
    do {
        if (& $Condition) { return }
        Start-Sleep -Milliseconds 250
    } while ($clock.Elapsed.TotalSeconds -lt 30)
    $script:stage = $Label
    throw 'Network core condition timed out.'
}

function Read-Registry([string] $RootPath, [bool] $NetworkDates = $false) {
    $records = [ordered]@{}
    function Visit-Key($Key, [string] $Path) {
        $records["key:$Path"] = ''
        foreach ($name in @($Key.GetValueNames() | Sort-Object)) {
            if ($NetworkDates -and $Path -notin $sentinelPaths -and $name -in @('DateCreated', 'DateLastConnected')) { continue }
            $value = $Key.GetValue($name, $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
            if ($value -is [byte[]]) { $value = [Convert]::ToBase64String($value) }
            $records["value:$Path/$name"] = ConvertTo-Json -InputObject ([ordered]@{
                kind = $Key.GetValueKind($name).ToString(); value = $value
            }) -Compress -Depth 5
        }
        foreach ($name in @($Key.GetSubKeyNames() | Sort-Object)) {
            $child = $Key.OpenSubKey($name)
            try { Visit-Key $child "$Path\$name" } finally { $child.Dispose() }
        }
    }
    $root = $machine.OpenSubKey($RootPath)
    if ($null -ne $root) {
        try { Visit-Key $root $RootPath } finally { $root.Dispose() }
    }
    return $records
}

function Stable-Rows($Rows, [string[]] $Properties) {
    return ,@($Rows | Select-Object -Property $Properties | ForEach-Object {
        ConvertTo-Json -InputObject $_ -Compress -Depth 5
    } | Sort-Object)
}

function Snapshot($OwnedIndex = $null) {
    $script:stage = 'read stable system configuration'
    return [ordered]@{
        adapters = Stable-Rows @(Get-NetAdapter -IncludeHidden | Where-Object ifIndex -NE $OwnedIndex) @('Name', 'InterfaceGuid', 'ifIndex', 'InterfaceDescription', 'MacAddress')
        addresses = Stable-Rows @(Get-NetIPAddress | Where-Object InterfaceIndex -NE $OwnedIndex) @('InterfaceIndex', 'AddressFamily', 'IPAddress', 'PrefixLength', 'PrefixOrigin', 'SuffixOrigin', 'SkipAsSource')
        routes = Stable-Rows @(Get-NetRoute -PolicyStore ActiveStore | Where-Object InterfaceIndex -NE $OwnedIndex) @('InterfaceIndex', 'DestinationPrefix', 'NextHop', 'RouteMetric', 'Protocol', 'Publish')
        dnsServers = Stable-Rows @(Get-DnsClientServerAddress | Where-Object InterfaceIndex -NE $OwnedIndex) @('InterfaceIndex', 'AddressFamily', 'ServerAddresses')
        dnsClients = Stable-Rows @(Get-DnsClient | Where-Object InterfaceIndex -NE $OwnedIndex) @('InterfaceIndex', 'ConnectionSpecificSuffix', 'RegisterThisConnectionsAddress', 'UseSuffixWhenRegistering')
        firewall = Read-Registry 'SYSTEM\CurrentControlSet\Services\SharedAccess\Parameters\FirewallPolicy'
        profiles = Read-Registry 'SOFTWARE\Microsoft\Windows NT\CurrentVersion\NetworkList\Profiles' $true
        signatures = Read-Registry 'SOFTWARE\Microsoft\Windows NT\CurrentVersion\NetworkList\Signatures\Unmanaged' $true
    }
}

function Unchanged($Before, $After) {
    foreach ($name in @('adapters', 'addresses', 'routes', 'dnsServers', 'dnsClients', 'firewall')) {
        Require ((ConvertTo-Json -InputObject $Before[$name] -Compress -Depth 8) -ceq
            (ConvertTo-Json -InputObject $After[$name] -Compress -Depth 8)) "unrelated $name configuration preserved"
    }
    # Windows may add the new adapter's profile; every preexisting stable record must remain.
    foreach ($name in @('profiles', 'signatures')) {
        foreach ($key in $Before[$name].Keys) {
            Require ($After[$name].Contains($key) -and $Before[$name][$key] -ceq $After[$name][$key]) "preexisting $name records and et_ sentinel preserved"
        }
    }
}

function Ipv4-Range([string] $Cidr) {
    $parts = $Cidr.Split('/')
    $bytes = [Net.IPAddress]::Parse($parts[0]).GetAddressBytes()
    $address = [uint64]$bytes[0] * 16777216 + [uint64]$bytes[1] * 65536 + [uint64]$bytes[2] * 256 + $bytes[3]
    $size = [math]::Pow(2, 32 - [int]$parts[1])
    $start = [uint64]([math]::Floor($address / $size) * $size)
    return @($start, [uint64]($start + $size - 1))
}

function Exit-Diagnostic([int] $Code, [string] $Output) {
    $markers = [ordered]@{
        'panic' = '!PANIC!'; 'config-parse' = 'failed to parse config file'
        'arguments' = 'unexpected argument|invalid value'; 'access-denied' = 'Access is denied|os error 5'
        'address-in-use' = 'os error 10048'; 'wintun' = 'wintun'; 'windivert' = 'windivert'
        'library-load' = 'LoadLibrary|os error 126'; 'instances-stopped' = 'some instances stopped with errors'
    }
    $matched = @($markers.Keys | Where-Object { $Output -match $markers[$_] })
    # Only fixed labels leave memory; error text may contain the complete secret configuration.
    return "Owned core exit code: $Code (0x$($Code.ToString('X8'))); diagnostic markers: $($matched -join ',')."
}

function Failure-Diagnostic([Management.Automation.ErrorRecord] $Failure) {
    $kind = switch ($Failure.Exception.Message) {
        'Network core condition failed.' { 'assertion' }
        'Network core condition timed out.' { 'condition-timeout' }
        default { 'exception' }
    }
    $exception = $Failure.Exception.GetBaseException()
    $nativeCode = if ($exception -is [ComponentModel.Win32Exception]) { $exception.NativeErrorCode } else { 'none' }
    # Exception messages, query targets and source text may contain private configuration.
    return "Network core failure kind: $kind; exception: $($exception.GetType().FullName); HRESULT: 0x$($exception.HResult.ToString('X8')); native error: $nativeCode; script line: $($Failure.InvocationInfo.ScriptLineNumber)."
}

function Free-Port {
    $listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0)
    try { $listener.Start(); return $listener.LocalEndpoint.Port } finally { $listener.Stop() }
}

function New-CoreProcess([string] $Name, [string[]] $Arguments) {
    $info = [Diagnostics.ProcessStartInfo]::new()
    $info.FileName = Join-Path $payloadPath $Name
    $info.WorkingDirectory = $payloadPath
    $info.UseShellExecute = $false
    $info.CreateNoWindow = $true
    $info.RedirectStandardInput = $true
    $info.RedirectStandardOutput = $true
    $info.RedirectStandardError = $true
    foreach ($name in @($info.Environment.Keys)) {
        if ($name.StartsWith('ET_', [StringComparison]::OrdinalIgnoreCase) -or $name -in @('RUST_LOG', 'RUST_BACKTRACE')) { $info.Environment.Remove($name) | Out-Null }
    }
    foreach ($argument in $Arguments) { $info.ArgumentList.Add($argument) }
    $process = [Diagnostics.Process]::new()
    $process.StartInfo = $info
    return $process
}

function Read-Node([int] $RpcPort, [string] $InstanceId) {
    $process = New-CoreProcess 'easytier-cli.exe' @('--rpc-portal', "127.0.0.1:$RpcPort", '--output', 'json', '--instance-id', $InstanceId, 'node', 'info')
    try {
        $null = $process.Start()
        $stdout = $process.StandardOutput.ReadToEndAsync()
        $stderr = $process.StandardError.ReadToEndAsync()
        $process.StandardInput.Close()
        if (-not $process.WaitForExit(3000)) { $process.Kill(); $process.WaitForExit(); return $null }
        $output = $stdout.GetAwaiter().GetResult()
        $null = $stderr.GetAwaiter().GetResult()
        if ($process.ExitCode -ne 0) { return $null }
        try { return ConvertFrom-Json -InputObject $output -AsHashtable } catch { return $null }
    } finally {
        if ($process.Id -and -not $process.HasExited) { $process.Kill(); $process.WaitForExit() }
        $process.Dispose()
    }
}

function Stop-Core {
    if ($null -ne $script:core) {
        $script:stage = 'terminate and wait for the owned core process'
        $wasRunning = -not $script:core.HasExited
        [Console]::Error.WriteLine("Owned core running before cleanup: $wasRunning.")
        if ($wasRunning) { $script:core.Kill() }
        Require ($script:core.WaitForExit(10000)) 'owned core process exited'
        $output = $script:coreOutput.GetAwaiter().GetResult() + $script:coreError.GetAwaiter().GetResult()
        [Console]::Error.WriteLine((Exit-Diagnostic $script:core.ExitCode $output))
        $script:core.Dispose()
        $script:core = $null
        [Console]::Error.WriteLine('Owned core process cleanup completed.')
    }
}

$failed = $false
try {
    $manifest = Get-Content -LiteralPath (Join-Path $payloadPath 'build.json') -Raw | ConvertFrom-Json -AsHashtable
    Require ($manifest.upstreamCommit -ceq '8428a89d2dabc94c97d370ec607c6ca142473626') 'fixed upstream commit'
    Require ($manifest.protocSha256 -ceq 'd7a207fb6eec0e4b1b6613be3b7d11905375b6fd1147a071116eb8e9f24ac53b') 'fixed protoc archive'
    Require ($manifest.patchSha256 -ceq (Get-FileHash -LiteralPath (Join-Path $repoPath 'engines/network/easytier-windows.patch')).Hash.ToLowerInvariant()) 'current patch digest'
    Require ($manifest.rustTunCommit -ceq '12378839e7985283df0e4fb536b7137230356db5') 'fixed rust-tun commit'
    Require ($manifest.rustTunPatchSha256 -ceq (Get-FileHash -LiteralPath (Join-Path $repoPath 'engines/network/rust-tun-owned.patch')).Hash.ToLowerInvariant()) 'current rust-tun patch digest'
    foreach ($name in @('easytier-core.exe', 'easytier-cli.exe', 'wintun.dll')) {
        Require ($manifest.files[$name] -cmatch '^[a-f0-9]{64}$' -and
            $manifest.files[$name] -ceq (Get-FileHash -LiteralPath (Join-Path $payloadPath $name)).Hash.ToLowerInvariant()) 'actual core CLI and driver bytes match the build'
    }
    Require ($manifest.files['wintun.dll'] -ceq 'e5da8447dc2c320edc0fc52fa01885c103de8c118481f683643cacc3220dafce') 'fixed Wintun DLL'
    $checks.Add('fixed source, patch, protoc and actual core/CLI/Wintun build bytes match')

    $deviceName = 'or_ci_' + [Guid]::NewGuid().ToString('N').Substring(0, 8)
    $instanceId = [Guid]::NewGuid().ToString()
    $networkName = 'or_ci_' + [Guid]::NewGuid().ToString('N')
    $secret = [Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32)).ToLowerInvariant()
    $address = '10.254.231.1'
    $testRange = Ipv4-Range "$address/30"
    foreach ($route in @(Get-NetRoute -AddressFamily IPv4 | Where-Object DestinationPrefix -NE '0.0.0.0/0')) {
        $range = Ipv4-Range $route.DestinationPrefix
        Require ($testRange[1] -lt $range[0] -or $testRange[0] -gt $range[1]) 'test subnet does not overlap an existing nondefault route'
    }
    Require (@(Get-NetAdapter -IncludeHidden | Where-Object Name -EQ $deviceName).Count -eq 0) 'test adapter name is unused'
    Require (@(Get-NetIPAddress | Where-Object IPAddress -EQ $address).Count -eq 0) 'test address is unused'
    $checks.Add('dedicated adapter and test subnet do not collide with existing configuration')

    $profilePath = 'SOFTWARE\Microsoft\Windows NT\CurrentVersion\NetworkList\Profiles\{' + [Guid]::NewGuid().ToString() + '}'
    $signaturePath = 'SOFTWARE\Microsoft\Windows NT\CurrentVersion\NetworkList\Signatures\Unmanaged\or_ci_' + [Guid]::NewGuid().ToString('N')
    foreach ($path in @($profilePath, $signaturePath)) {
        Require ($null -eq $machine.OpenSubKey($path)) 'sentinel registry path is unused'
        $sentinelPaths.Add($path)
        $key = $machine.CreateSubKey($path)
        try {
            $key.SetValue('Marker', [byte[]](1, 17, 254), 'Binary')
            if ($path -eq $profilePath) {
                $key.SetValue('ProfileName', 'et_or_ci_preserve', 'String')
                $key.SetValue('Category', 0, 'DWord')
            } else { $key.SetValue('Description', 'et_or_ci_preserve', 'String') }
        } finally { $key.Dispose() }
    }
    $baseline = Snapshot
    Unchanged $baseline (Snapshot)
    $checks.Add('two stable baselines include both et_ Profile and Unmanaged signature sentinels')

    foreach ($round in 1..3) {
        $disableRpc = $round -eq 3
        $rpcPort = if ($disableRpc) { $null } else { Free-Port }
        if (-not $disableRpc) {
            Require (@(Get-NetTCPConnection -State Listen | Where-Object LocalPort -EQ $rpcPort).Count -eq 0) 'dedicated RPC port is unused'
        }
        $configuration = @"
instance_id = "$instanceId"
instance_name = "or-ci-host"
hostname = "or-ci-host"
ipv4 = "$address/30"
dhcp = false
listeners = []
routes = []
exit_nodes = []
stun_servers = []
stun_servers_v6 = []

[network_identity]
network_name = "$networkName"
network_secret = "$secret"

[flags]
dev_name = "$deviceName"
enable_ipv6 = false
accept_dns = false
private_mode = true
disable_upnp = true
disable_p2p = true
disable_tcp_hole_punching = true
disable_udp_hole_punching = true
"@
        $script:stage = 'start owned core with stdin configuration and error output held in memory'
        $coreArguments = @('--config-file', '-', '--console-log-level', 'error', '--file-log-level', 'off')
        if ($disableRpc) { $coreArguments += '--disable-rpc' }
        else { $coreArguments += @('--rpc-portal', "127.0.0.1:$rpcPort") }
        $script:core = New-CoreProcess 'easytier-core.exe' $coreArguments
        $null = $script:core.Start()
        $script:coreOutput = $script:core.StandardOutput.ReadToEndAsync()
        $script:coreError = $script:core.StandardError.ReadToEndAsync()
        $script:core.StandardInput.Write($configuration)
        $script:core.StandardInput.Close()
        Wait-Condition 'real TUN adapter has its expected IPv4 and subnet route' {
            if ($script:core.HasExited) {
                $script:core.WaitForExit()
                $output = $script:coreOutput.GetAwaiter().GetResult() + $script:coreError.GetAwaiter().GetResult()
                [Console]::Error.WriteLine((Exit-Diagnostic $script:core.ExitCode $output))
            }
            Require (-not $script:core.HasExited) 'owned core stays running during startup'
            $adapters = @(Get-NetAdapter -IncludeHidden | Where-Object Name -EQ $deviceName)
            if ($adapters.Count -ne 1) { return $false }
            $index = $adapters[0].ifIndex
            return @(Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.InterfaceIndex -eq $index -and $_.IPAddress -eq $address -and $_.PrefixLength -eq 30 }).Count -eq 1 -and
                @(Get-NetRoute -AddressFamily IPv4 | Where-Object { $_.InterfaceIndex -eq $index -and $_.DestinationPrefix -eq '10.254.231.0/30' }).Count -eq 1
        }
        $ownedIndex = @(Get-NetAdapter -IncludeHidden | Where-Object Name -EQ $deviceName)[0].ifIndex
        $ownedPid = $script:core.Id
        if ($disableRpc) {
            Require (-not $script:core.HasExited) 'owned core stays running with RPC disabled'
            Require (@(Get-NetTCPConnection -State Listen | Where-Object OwningProcess -EQ $ownedPid).Count -eq 0) 'RPC-disabled core has no TCP listeners on any address or port'
        } else {
            Wait-Condition 'real instance RPC reports the exact instance ID and IPv4' {
                Require (-not $script:core.HasExited) 'owned core stays running during RPC startup'
                $node = Read-Node $rpcPort $instanceId
                return $null -ne $node -and $node.inst_id -ceq $instanceId -and $node.ipv4_addr -ceq "$address/30" -and $node.hostname -ceq 'or-ci-host'
            }
            $rpcListeners = @(Get-NetTCPConnection -State Listen | Where-Object LocalPort -EQ $rpcPort)
            Require ($rpcListeners.Count -eq 1 -and $rpcListeners[0].LocalAddress -ceq '127.0.0.1' -and $rpcListeners[0].OwningProcess -eq $ownedPid) 'RPC listens only on owned loopback PID and port'
        }
        Unchanged $baseline (Snapshot $ownedIndex)
        if ($disableRpc) {
            Require (@(Get-NetTCPConnection -State Listen | Where-Object OwningProcess -EQ $ownedPid).Count -eq 0) 'RPC-disabled core still has no TCP listeners after system snapshot'
        }
        Require (-not $script:core.HasExited) 'owned core stays running through listener and system checks'
        $listenerLabel = if ($disableRpc) { 'no TCP listeners' } else { 'owned loopback RPC' }
        $checks.Add("round ${round}: actual TUN, IPv4, subnet route and $listenerLabel; unrelated configuration preserved")

        Stop-Core
        Wait-Condition 'owned adapter address routes and TCP listeners disappear after forced termination' {
            return @(Get-NetAdapter -IncludeHidden | Where-Object Name -EQ $deviceName).Count -eq 0 -and
                @(Get-NetIPAddress | Where-Object { $_.InterfaceIndex -eq $ownedIndex -or $_.IPAddress -eq $address }).Count -eq 0 -and
                @(Get-NetRoute | Where-Object InterfaceIndex -EQ $ownedIndex).Count -eq 0 -and
                @(Get-NetTCPConnection -State Listen | Where-Object OwningProcess -EQ $ownedPid).Count -eq 0 -and
                ($disableRpc -or @(Get-NetTCPConnection -State Listen | Where-Object LocalPort -EQ $rpcPort).Count -eq 0)
        }
        Unchanged $baseline (Snapshot)
        $checks.Add("round ${round}: owned process, hidden adapter, IP, routes and TCP listeners removed; unrelated configuration and sentinels preserved")
    }

    $script:stage = 'prepare DLL search fixtures after successful real TUN controls'
    $systemDirectory = [Environment]::SystemDirectory
    Require (-not (Test-Path -LiteralPath (Join-Path $systemDirectory 'wintun.dll'))) 'System32 has no Wintun that could satisfy the negative probes'
    $wintunPath = Join-Path $payloadPath 'wintun.dll'
    $signature = Get-AuthenticodeSignature -LiteralPath $wintunPath
    Require ($signature.Status -eq 'Valid' -and $null -ne $signature.SignerCertificate -and
        $signature.SignerCertificate.Subject -match '(?:^|,\s*)CN=WireGuard LLC(?:,|$)') 'negative probes use the real signed Wintun from the successful controls'
    $dllLocal = (Resolve-Path -LiteralPath (Join-Path $repoPath 'local')).Path
    $dllPrefix = $dllLocal.TrimEnd('\', '/') + [IO.Path]::DirectorySeparatorChar
    $dllRoot = [IO.Path]::GetFullPath((Join-Path $dllLocal 'network-dll-search'))
    Require ($dllRoot.StartsWith($dllPrefix, [StringComparison]::OrdinalIgnoreCase)) 'DLL search fixture root stays inside workspace local'
    Require (-not (Test-Path -LiteralPath $dllRoot)) 'DLL search fixture root must not already exist'
    $dllCoreDirectory = Join-Path $dllRoot 'core'
    $dllDirectory = Join-Path $dllRoot 'dll'
    $dllEmptyDirectory = Join-Path $dllRoot 'empty'
    foreach ($path in @($dllRoot, $dllCoreDirectory, $dllDirectory, $dllEmptyDirectory)) {
        $null = New-Item -Path $path -ItemType Directory
        $dllDirectories.Add($path)
    }
    foreach ($entry in @(
        @{ Name = 'easytier-core.exe'; Directory = $dllCoreDirectory },
        @{ Name = 'wintun.dll'; Directory = $dllDirectory }
    )) {
        $path = Join-Path $entry.Directory $entry.Name
        [IO.File]::Copy((Join-Path $payloadPath $entry.Name), $path, $false)
        $dllFiles.Add(@{ Path = $path; Hash = $manifest.files[$entry.Name] })
        Require ((Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash.ToLowerInvariant() -ceq $manifest.files[$entry.Name]) 'DLL search fixture bytes match the actual build'
    }

    $siblingDllPath = Join-Path $dllCoreDirectory 'wintun.dll'
    foreach ($probe in @('CWD-only', 'PATH-only')) {
        Require (-not (Test-Path -LiteralPath $siblingDllPath)) 'probe executable directory starts without Wintun'
        foreach ($siblingDll in @($true, $false)) {
            $probeKind = if ($siblingDll) { 'sibling-DLL positive control' } else { 'outside-DLL refusal' }
            $script:stage = "$probe $probeKind"
            if ($siblingDll) {
                [IO.File]::Copy($wintunPath, $siblingDllPath, $false)
                $siblingEntry = @{ Path = $siblingDllPath; Hash = $manifest.files['wintun.dll'] }
                $dllFiles.Add($siblingEntry)
                Require ((Get-FileHash -LiteralPath $siblingDllPath -Algorithm SHA256).Hash.ToLowerInvariant() -ceq $siblingEntry.Hash) 'positive control sibling DLL matches the actual Wintun'
            } else {
                Require (-not (Test-Path -LiteralPath $siblingDllPath)) 'negative probe executable directory has no Wintun'
            }
            $script:core = New-CoreProcess 'easytier-core.exe' @('--config-file', '-', '--disable-rpc', '--console-log-level', 'error', '--file-log-level', 'off')
            $script:core.StartInfo.FileName = Join-Path $dllCoreDirectory 'easytier-core.exe'
            $script:core.StartInfo.WorkingDirectory = if ($probe -eq 'CWD-only') { $dllDirectory } else { $dllEmptyDirectory }
            $script:core.StartInfo.Environment['PATH'] = if ($probe -eq 'CWD-only') { $systemDirectory } else { "$dllDirectory;$systemDirectory" }
            $probePid = $null
            try {
                $null = $script:core.Start()
                $probePid = $script:core.Id
                $script:coreOutput = $script:core.StandardOutput.ReadToEndAsync()
                $script:coreError = $script:core.StandardError.ReadToEndAsync()
                $script:core.StandardInput.Write($configuration)
                $script:core.StandardInput.Close()
                if ($siblingDll) {
                    Wait-Condition "$probe identical CWD and PATH allow the sibling-DLL control to create a real TUN" {
                        Require (-not $script:core.HasExited) 'sibling-DLL positive control stays running'
                        $adapters = @(Get-NetAdapter -IncludeHidden | Where-Object Name -EQ $deviceName)
                        if ($adapters.Count -ne 1) { return $false }
                        $index = $adapters[0].ifIndex
                        return @(Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.InterfaceIndex -eq $index -and $_.IPAddress -eq $address -and $_.PrefixLength -eq 30 }).Count -eq 1 -and
                            @(Get-NetRoute -AddressFamily IPv4 | Where-Object { $_.InterfaceIndex -eq $index -and $_.DestinationPrefix -eq '10.254.231.0/30' }).Count -eq 1
                    }
                    $probeIndex = @(Get-NetAdapter -IncludeHidden | Where-Object Name -EQ $deviceName)[0].ifIndex
                    Require (@(Get-NetTCPConnection -State Listen | Where-Object OwningProcess -EQ $probePid).Count -eq 0) 'sibling-DLL positive control has no TCP listeners'
                    Unchanged $baseline (Snapshot $probeIndex)
                    Require (-not $script:core.HasExited) 'sibling-DLL positive control remains live through all checks'
                } else {
                    Require ($script:core.WaitForExit(10000)) "$probe core exits instead of loading Wintun and staying active"
                    $output = $script:coreOutput.GetAwaiter().GetResult() + $script:coreError.GetAwaiter().GetResult()
                    Require ($script:core.ExitCode -eq 1 -and $output.Contains('some instances stopped with errors')) "$probe reaches the fixed instance failure path"
                }
            } catch {
                [Console]::Error.WriteLine("Network core probe failed at check: $script:stage")
                [Console]::Error.WriteLine((Failure-Diagnostic $_))
                throw
            } finally {
                $probeStage = $script:stage
                if ($null -ne $probePid) {
                    Stop-Core
                    Wait-Condition "$probe $probeKind leaves no adapter IP subnet route or listener" {
                        return @(Get-NetAdapter -IncludeHidden | Where-Object Name -EQ $deviceName).Count -eq 0 -and
                            @(Get-NetIPAddress | Where-Object IPAddress -EQ $address).Count -eq 0 -and
                            @(Get-NetRoute -AddressFamily IPv4 | Where-Object DestinationPrefix -EQ '10.254.231.0/30').Count -eq 0 -and
                            @(Get-NetTCPConnection -State Listen | Where-Object OwningProcess -EQ $probePid).Count -eq 0
                    }
                    [Console]::Error.WriteLine("$probe $probeKind owned network cleanup completed.")
                } else {
                    $script:core.Dispose()
                    $script:core = $null
                }
                $script:stage = $probeStage
            }
            Unchanged $baseline (Snapshot)
            $checks.Add("${probe}: $probeKind passes with identical CWD and PATH; owned network state removed and unrelated configuration preserved")
            if ($siblingDll) {
                $item = Get-Item -LiteralPath $siblingDllPath -Force
                Require (-not $item.PSIsContainer -and ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -eq 0 -and
                    (Resolve-Path -LiteralPath $siblingDllPath).Path.Equals($siblingDllPath, [StringComparison]::OrdinalIgnoreCase) -and
                    $siblingDllPath.StartsWith($dllPrefix, [StringComparison]::OrdinalIgnoreCase) -and
                    (Get-FileHash -LiteralPath $siblingDllPath -Algorithm SHA256).Hash.ToLowerInvariant() -ceq $siblingEntry.Hash) 'positive control sibling DLL retains its recorded type path and bytes before removal'
                Remove-Item -LiteralPath $siblingDllPath
                $null = $dllFiles.Remove($siblingEntry)
            }
        }
    }
} catch {
    $failed = $true
    [Console]::Error.WriteLine("Network core smoke failed at check: $script:stage")
    [Console]::Error.WriteLine((Failure-Diagnostic $_))
} finally {
    try { Stop-Core } catch {
        $failed = $true
        [Console]::Error.WriteLine('Could not stop the owned core during cleanup.')
        [Console]::Error.WriteLine((Failure-Diagnostic $_))
    }
    try {
        foreach ($path in $dllDirectories) {
            $item = Get-Item -LiteralPath $path -Force
            Require ($item.PSIsContainer -and ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -eq 0 -and
                (Resolve-Path -LiteralPath $path).Path.Equals($path, [StringComparison]::OrdinalIgnoreCase) -and
                $path.StartsWith($dllPrefix, [StringComparison]::OrdinalIgnoreCase)) 'owned DLL search directory remains a plain workspace-local directory'
            $expected = @($dllDirectories | Where-Object { (Split-Path -Parent $_) -eq $path }) + @($dllFiles | ForEach-Object { $_.Path } | Where-Object { (Split-Path -Parent $_) -eq $path })
            $actual = @(Get-ChildItem -LiteralPath $path -Force | ForEach-Object FullName)
            Require ((($actual | Sort-Object) -join "`n") -ceq (($expected | Sort-Object) -join "`n")) 'owned DLL search directory has only its recorded fixture members'
        }
        foreach ($entry in $dllFiles) {
            $item = Get-Item -LiteralPath $entry.Path -Force
            Require (-not $item.PSIsContainer -and ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -eq 0 -and
                (Resolve-Path -LiteralPath $entry.Path).Path.Equals($entry.Path, [StringComparison]::OrdinalIgnoreCase) -and
                $entry.Path.StartsWith($dllPrefix, [StringComparison]::OrdinalIgnoreCase) -and
                (Get-FileHash -LiteralPath $entry.Path -Algorithm SHA256).Hash.ToLowerInvariant() -ceq $entry.Hash) 'owned DLL search file retains its recorded type path and bytes'
        }
        foreach ($entry in $dllFiles) { Remove-Item -LiteralPath $entry.Path }
        for ($index = $dllDirectories.Count - 1; $index -ge 0; $index--) { [IO.Directory]::Delete($dllDirectories[$index], $false) }
        if ($dllDirectories.Count -ne 0) { $checks.Add('exact DLL search fixture files and empty directories removed') }
    } catch {
        $failed = $true
        [Console]::Error.WriteLine('Could not verify and remove the exact owned DLL search fixtures; unknown or changed content was preserved.')
        [Console]::Error.WriteLine((Failure-Diagnostic $_))
    }
    $removedSentinels = 0
    foreach ($path in $sentinelPaths) {
        try { $machine.DeleteSubKey($path, $true); $removedSentinels++ } catch {
            $failed = $true
            [Console]::Error.WriteLine('Could not remove an exact owned registry sentinel.')
            [Console]::Error.WriteLine((Failure-Diagnostic $_))
        }
    }
    [Console]::Error.WriteLine("Exact owned registry sentinels removed: $removedSentinels/$($sentinelPaths.Count).")
    $machine.Dispose()
}
if ($failed) {
    [ordered]@{ suite = 'network-core'; failed = $true; completed = $checks.Count; checks = $checks.ToArray() } | ConvertTo-Json -Depth 5
    exit 1
}
$checks.Add('owned process stopped and both exact registry sentinels removed')
[ordered]@{ suite = 'network-core'; passed = $checks.Count; checks = $checks.ToArray(); build = $manifest } | ConvertTo-Json -Depth 5
