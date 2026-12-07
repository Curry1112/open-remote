param([string]$SmokePath = (Join-Path $PSScriptRoot 'smoke-network-core.ps1'))

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$tokens = $null
$parseErrors = $null
$ast = [Management.Automation.Language.Parser]::ParseFile($SmokePath, [ref]$tokens, [ref]$parseErrors)
if ($parseErrors.Count -ne 0) { throw 'Network smoke AST failed.' }
foreach ($name in @('Require', 'Wait-Condition', 'Exit-Diagnostic', 'Failure-Diagnostic', 'Stop-Core')) {
    $definition = @($ast.FindAll({ param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -ceq $name }, $true))
    if ($definition.Count -ne 1) { throw "Expected exactly one diagnostic helper: $name" }
    . ([scriptblock]::Create($definition[0].Extent.Text))
}
function Assert([bool]$Condition, [string]$Label) {
    if (-not $Condition) { throw $Label }
}

$secret = 'private-configuration-must-stay-in-memory'
$passed = 0
foreach ($case in @(
    @{ message = 'Network core condition failed.'; kind = 'assertion' },
    @{ message = 'Network core condition timed out.'; kind = 'condition-timeout' },
    @{ message = $secret; kind = 'exception' }
)) {
    try { throw $case.message } catch { $diagnostic = Failure-Diagnostic $_ }
    Assert ($diagnostic.Contains("kind: $($case.kind);") -and $diagnostic -match 'HRESULT: 0x[0-9A-F]{8};' -and
        $diagnostic -match 'script line: [1-9][0-9]*\.' -and -not $diagnostic.Contains($secret)) 'Failure metadata must distinguish known conditions without logging the exception message.'
    $passed++
}
try {
    Wait-Condition 'PATH-only positive control' { throw [ComponentModel.Win32Exception]::new(5, $secret) }
} catch { $diagnostic = Failure-Diagnostic $_ }
Assert ($script:stage -ceq 'PATH-only positive control' -and $diagnostic.Contains('kind: exception;') -and
    $diagnostic.Contains('System.ComponentModel.Win32Exception') -and $diagnostic.Contains('native error: 5;') -and
    -not $diagnostic.Contains($secret)) 'A condition query exception must retain its native code despite the unchanged stage.'
$passed++
try { throw [InvalidOperationException]::new($secret, [ComponentModel.Win32Exception]::new(126, $secret)) } catch { $diagnostic = Failure-Diagnostic $_ }
Assert ($diagnostic.Contains('native error: 126;') -and -not $diagnostic.Contains($secret)) 'Wrapped native exceptions must retain the innermost code without their messages.'
$passed++

foreach ($wasRunning in @($true, $false)) {
    $process = [pscustomobject]@{ HasExited = -not $wasRunning; ExitCode = 1; Killed = $false; Disposed = $false }
    $process | Add-Member ScriptMethod Kill { $this.HasExited = $true; $this.Killed = $true }
    $process | Add-Member ScriptMethod WaitForExit { param($Milliseconds) $Milliseconds -eq 10000 -and $this.HasExited }
    $process | Add-Member ScriptMethod Dispose { $this.Disposed = $true }
    $script:core = $process
    $stdout = [Threading.Tasks.TaskCompletionSource[string]]::new()
    $stderr = [Threading.Tasks.TaskCompletionSource[string]]::new()
    $stdout.SetResult("$secret !PANIC!")
    $stderr.SetResult("$secret some instances stopped with errors")
    $script:coreOutput = $stdout.Task
    $script:coreError = $stderr.Task
    $savedError = [Console]::Error
    $captured = [IO.StringWriter]::new()
    try { [Console]::SetError($captured); Stop-Core } finally { [Console]::SetError($savedError) }
    $diagnostic = $captured.ToString()
    $captured.Dispose()
    Assert ($process.Disposed -and $process.Killed -eq $wasRunning -and $null -eq $script:core) 'Cleanup must retain the existing kill, wait and dispose behavior.'
    Assert ($diagnostic.Contains("Owned core running before cleanup: $wasRunning.") -and
        $diagnostic.Contains('Owned core exit code: 1 (0x00000001); diagnostic markers: panic,instances-stopped.') -and
        $diagnostic.Contains('Owned core process cleanup completed.') -and -not $diagnostic.Contains($secret)) 'Cleanup must report the pre-termination state and fixed output markers without raw output.'
    $passed++
}

$script:core = [pscustomobject]@{ HasExited = $true; Disposed = $false }
$script:core | Add-Member ScriptMethod WaitForExit { param($Milliseconds) $false }
$script:core | Add-Member ScriptMethod Dispose { $this.Disposed = $true }
$savedError = [Console]::Error
$captured = [IO.StringWriter]::new()
$rejected = $false
try {
    [Console]::SetError($captured)
    try { Stop-Core } catch { $rejected = $_.Exception.Message -ceq 'Network core condition failed.' }
} finally { [Console]::SetError($savedError) }
Assert ($rejected -and -not $script:core.Disposed -and -not $captured.ToString().Contains('cleanup completed')) 'A failed process wait must remain a failure and must not claim cleanup completed.'
$captured.Dispose()
$script:core = $null
$passed++

$probeTry = @($ast.FindAll({ param($node) $node -is [Management.Automation.Language.TryStatementAst] -and
    $null -ne $node.Finally -and $node.Finally.Extent.Text.Contains('$probeStage = $script:stage') }, $true))
$outerTry = @($ast.EndBlock.Statements | Where-Object { $_ -is [Management.Automation.Language.TryStatementAst] })
Assert ($probeTry.Count -eq 1 -and $outerTry.Count -eq 1) 'Expected one probe handler and one outer handler.'
$probeHandler = [scriptblock]::Create('try { Require $false ''original probe assertion'' } catch ' +
    $probeTry[0].CatchClauses[0].Body.Extent.Text + ' finally ' + $probeTry[0].Finally.Extent.Text)
$outerHandler = [scriptblock]::Create(($outerTry[0].CatchClauses[0].Body.Statements.Extent.Text -join "`n"))
$probePid = $null
$script:core = [pscustomobject]@{}
$script:core | Add-Member ScriptMethod Dispose {
    $script:stage = 'simulated cleanup failure'
    throw [ComponentModel.Win32Exception]::new(5, $secret)
}
$savedError = [Console]::Error
$captured = [IO.StringWriter]::new()
try {
    [Console]::SetError($captured)
    try { & $probeHandler } catch { & $outerHandler }
} finally { [Console]::SetError($savedError) }
$diagnostic = $captured.ToString()
$captured.Dispose()
$script:core = $null
Assert ($diagnostic.Contains('Network core probe failed at check: original probe assertion') -and
    $diagnostic.Contains('Network core smoke failed at check: simulated cleanup failure') -and
    $diagnostic.Contains('kind: assertion;') -and $diagnostic.Contains('native error: 5;') -and
    -not $diagnostic.Contains($secret)) 'An original assertion and a later cleanup failure must both remain identifiable.'
$passed++
[ordered]@{ suite = 'network-core-diagnostics'; passed = $passed; scope = 'AST-extracted helpers and in-memory process fixture; no native process or network access' } | ConvertTo-Json
