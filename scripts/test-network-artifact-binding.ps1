$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$passed = 0
foreach ($name in @('smoke-network-helper.ps1', 'smoke-network-setup.ps1')) {
    $tokens = $null
    $parseErrors = $null
    $ast = [Management.Automation.Language.Parser]::ParseFile((Join-Path $PSScriptRoot $name), [ref]$tokens, [ref]$parseErrors)
    if ($parseErrors.Count -ne 0) { throw "Network smoke AST failed: $name" }
    $checks = @($ast.FindAll({ param($node)
        $node -is [Management.Automation.Language.IfStatementAst] -and
        $node.Extent.Text.Contains("throw 'Staged network artifact does not match the setup executable.'")
    }, $true))
    if ($checks.Count -ne 1) { throw "Expected one staged setup digest check: $name" }
    $check = [scriptblock]::Create($checks[0].Extent.Text)
    foreach ($case in @('matching', 'different', 'missing', 'uppercase', 'malformed')) {
        $setupHash = ('a' * 64).ToUpperInvariant()
        $expectedSetupHash = switch ($case) {
            'matching' { 'a' * 64 }
            'different' { 'b' * 64 }
            'missing' { '' }
            'uppercase' { ('a' * 64).ToUpperInvariant() }
            'malformed' { 'a' * 63 }
        }
        $caught = $null
        try { & $check } catch { $caught = $_.Exception.Message }
        if ($case -ceq 'matching') {
            if ($null -ne $caught) { throw "Matching staged digest was rejected: $name" }
        } elseif ($caught -cne 'Staged network artifact does not match the setup executable.') {
            throw "Wrong staged digest refusal for $name / $case"
        }
        $passed++
    }
    if ($name -ceq 'smoke-network-setup.ps1') {
        $open = @($ast.FindAll({ param($node)
            $node -is [Management.Automation.Language.AssignmentStatementAst] -and
            $node.Left.Extent.Text -ceq '$setupFile' -and
            $node.Right.Extent.Text.Contains('[IO.File]::Open(') -and
            $node.Right.Extent.Text.Contains('[IO.FileShare]::Read)')
        }, $true))
        if ($open.Count -ne 1) { throw 'Setup smoke must hold the setup file without write/delete sharing.' }
        $passed++
        $hashFunction = @($ast.FindAll({ param($node)
            $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -ceq 'Get-SetupSmokeHash'
        }, $true))
        if ($hashFunction.Count -ne 1) { throw 'Expected the setup same-handle hash function.' }
        . ([scriptblock]::Create($hashFunction[0].Extent.Text))
        $setupBinary = [IO.Path]::GetTempFileName()
        $setupFile = $null
        try {
            [IO.File]::WriteAllText($setupBinary, 'inert file-lock fixture; never execute')
            . ([scriptblock]::Create($open[0].Extent.Text))
            $first = Get-SetupSmokeHash $setupFile
            if ((Get-SetupSmokeHash $setupFile) -cne $first -or $setupFile.Position -ne 0) {
                throw 'The held setup hash must be repeatable and rewind the same stream.'
            }
            $blocked = $false
            try { [IO.File]::WriteAllText($setupBinary, 'changed') } catch [IO.IOException] { $blocked = $true }
            if (-not $blocked) { throw 'A held setup must deny writes during native acceptance.' }
            $blocked = $false
            try { [IO.File]::Delete($setupBinary) } catch [IO.IOException] { $blocked = $true }
            if (-not $blocked) { throw 'A held setup must deny deletion during native acceptance.' }
            if ((Get-SetupSmokeHash $setupFile) -cne $first) { throw 'The held fixture changed.' }
            $passed++
        } finally {
            if ($null -ne $setupFile) { $setupFile.Dispose() }
            Remove-Item -LiteralPath $setupBinary
        }
    }
}
[ordered]@{ suite = 'network-artifact-binding'; passed = $passed; scope = 'AST-extracted digest and inert file-lock checks only; no executable or network access' } | ConvertTo-Json
