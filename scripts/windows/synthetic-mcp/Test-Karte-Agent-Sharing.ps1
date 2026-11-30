param([Parameter(Mandatory)][string]$Karte)
$ErrorActionPreference = 'Stop'
$root = Join-Path ([IO.Path]::GetTempPath()) ('karte-sharing-' + [guid]::NewGuid().ToString('N'))
$oldRoot = $env:KARTE_DATA_DIR
function Assert-Sharing([bool]$Condition, [string]$Name) {
    if (-not $Condition) { throw "FAIL: $Name" }
    Write-Output "PASS: $Name"
}
function Assert-Rejected([scriptblock]$Run, [string]$Message) {
    $failure = ''
    try { & $Run | Out-Null } catch { $failure = $_.Exception.Message }
    Assert-Sharing ($failure -like "*$Message*") $Message
}
try {
    [void][IO.Directory]::CreateDirectory((Join-Path $root 'private-startup'))
    foreach ($name in @('Karte-Synthetic-Startup.psm1','Manage-Karte-Synthetic-Startup.ps1','Start-Karte-Synthetic-Grok.ps1','New-Karte-Agent-Tokens.ps1')) {
        Copy-Item -LiteralPath (Join-Path $PSScriptRoot $name) -Destination $root
    }
    $binary = Join-Path $root 'karte-mcp.exe'
    Copy-Item -LiteralPath $Karte -Destination $binary
    Import-Module (Join-Path $root 'Karte-Synthetic-Startup.psm1') -Force
    $manage = Join-Path $root 'Manage-Karte-Synthetic-Startup.ps1'
    $start = Join-Path $root 'Start-Karte-Synthetic-Grok.ps1'
    $tokens = Join-Path $root 'New-Karte-Agent-Tokens.ps1'
    $workspace = Join-Path $root 'shared workspace'
    $policyDir = Join-Path $workspace '.mdsys/context/v1'
    [void][IO.Directory]::CreateDirectory($policyDir)
    $synthetic = Join-Path $root 'synthetic-live-workspace'
    Assert-Sharing ((Get-KarteRuntimePorts $root).Workspace -ceq $synthetic) 'Missing configuration uses the synthetic workspace'
    $file = Join-Path $root 'private-startup/runtime-ports.json'
    $legacy = '{"GrokHTTP":18791,"GrokMetrics":18792}'
    [IO.File]::WriteAllText($file, $legacy)
    Assert-Sharing ((Get-KarteRuntimePorts $root).Workspace -ceq $synthetic) 'Port-only configuration uses the synthetic workspace'
    Assert-Rejected { & $manage -SetWorkspace 'relative/path' } 'Workspace must be an absolute folder path'
    Assert-Rejected { & $manage -SetWorkspace $workspace } 'Workspace policy is missing'
    $policy = Join-Path $policyDir 'policy.json'
    [IO.File]::WriteAllText($policy, '{"protocol_version":"1.0","actors":{}}')
    Assert-Rejected { & $manage -SetWorkspace $workspace } 'Workspace validation failed'
    Assert-Sharing ([IO.File]::ReadAllText($file) -ceq $legacy) 'Failed validation preserves the configuration'
    [IO.File]::WriteAllText($policy, '{"protocol_version":"1.0","actors":{"agent:grok":{"projects":["agents"],"sensitivity_ceiling":"internal","capabilities":["search","read","write","record"]}}}')
    & $manage -SetWorkspace $workspace | Out-Null
    $runtime = Get-KarteRuntimePorts $root
    Assert-Sharing ($runtime.CustomWorkspace -and $runtime.Workspace -ceq $workspace -and $runtime.HTTP -eq 18791 -and $runtime.Metrics -eq 18792) 'Workspace and existing ports round trip'
    [IO.File]::WriteAllText($policy, '{"protocol_version":"1.0","actors":{}}')
    Assert-Rejected { & $start -LocalCheck } 'Workspace validation failed'
    Remove-Item -LiteralPath $policy
    Assert-Rejected { & $start -LocalCheck } 'Workspace policy is missing'
    foreach ($bad in @('agent:grok:', 'agent:grok:UPPER', 'agent:grok:a-b', 'agent:other:test', ('agent:grok:' + ('a' * 33)))) {
        Assert-Rejected { & $tokens -Id @('agent:grok:first', $bad) } 'Invalid agent ID'
        Assert-Rejected { & $tokens -Revoke $bad } 'Invalid agent ID'
    }
    Assert-Rejected { & $tokens -Id @('agent:grok:first', 'agent:grok:first') } 'List each agent ID only once'
    $env:KARTE_DATA_DIR = $workspace
    foreach ($id in @('agent:grok:first','agent:grok:second')) {
        $token = & $binary --issue-decision-token $id
        Assert-Sharing ($LASTEXITCODE -eq 0 -and $token -cmatch ('^' + $id + '\.[A-Za-z0-9_-]{43}$')) "Token issued for $id"
        $secret = $token.Split('.')[1]
        foreach ($entry in Get-ChildItem -LiteralPath $workspace -File -Recurse -Force) {
            if ([IO.File]::ReadAllText($entry.FullName).Contains($secret)) { throw 'A raw token was written to disk.' }
        }
        $token = $null
        $secret = $null
    }
    & $tokens -Revoke 'agent:grok:first' | Out-Null
    $registry = [IO.File]::ReadAllText((Join-Path $workspace '.mdsys/decision-agents.json'))
    Assert-Sharing (-not $registry.Contains('agent:grok:first') -and $registry.Contains('agent:grok:second')) 'Revoking one token leaves the other in place'
    & $manage -UseSyntheticWorkspace | Out-Null
    $runtime = Get-KarteRuntimePorts $root
    Assert-Sharing (-not $runtime.CustomWorkspace -and $runtime.Workspace -ceq $synthetic -and $runtime.HTTP -eq 18791 -and $runtime.Metrics -eq 18792) 'Reset restores synthetic data and keeps the ports'
} finally {
    $env:KARTE_DATA_DIR = $oldRoot
    if (Test-Path -LiteralPath $root) { Remove-Item -LiteralPath $root -Recurse -Force }
}
