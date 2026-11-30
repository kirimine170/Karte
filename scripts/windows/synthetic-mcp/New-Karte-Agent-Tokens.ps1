[CmdletBinding(DefaultParameterSetName = 'Issue')]
param(
    [Parameter(Mandatory, Position = 0, ParameterSetName = 'Issue')][string[]]$Id,
    [Parameter(Mandatory, ParameterSetName = 'Revoke')][string]$Revoke
)
$ErrorActionPreference = 'Stop'
$agentPattern = '\Aagent:(?:grok|chatgpt|muse)(?::[a-z0-9][a-z0-9_]{0,31})?\z'
$revoking = $PSCmdlet.ParameterSetName -eq 'Revoke'
$ids = if ($revoking) { @($Revoke) } else { $Id }
if (@($ids | Where-Object { $_ -cnotmatch $agentPattern }).Count) {
    throw 'Invalid agent ID. Use an ID such as agent:grok:teikoku.'
}
if (@($ids | Select-Object -Unique).Count -ne @($ids).Count) {
    throw 'List each agent ID only once.'
}

Import-Module (Join-Path $PSScriptRoot 'Karte-Synthetic-Startup.psm1') -Force
$runtime = Get-KarteRuntimePorts $PSScriptRoot
$karte = Get-KarteExecutable $PSScriptRoot
$oldRoot = $env:KARTE_DATA_DIR
try {
    $env:KARTE_DATA_DIR = $runtime.Workspace
    if ($revoking) {
        if (-not (Test-Path -LiteralPath $runtime.Workspace -PathType Container)) {
            throw 'The configured workspace folder is missing.'
        }
        & $karte --revoke-decision-token $Revoke
        if ($LASTEXITCODE -ne 0) { throw "Could not revoke the token for $Revoke." }
        Write-Output "Revoked token for $Revoke."
        return
    }

    if ([Console]::IsInputRedirected -or [Console]::IsOutputRedirected) {
        throw 'Issue tokens in an interactive console without redirection.'
    }
    Confirm-KarteWorkspace $karte $runtime.Workspace $runtime.HTTP
    foreach ($agent in $ids) {
        [Console]::WriteLine("Enter this Authorization value in the connector for $agent.")
        $token = & $karte --issue-decision-token $agent
        try {
            if ($LASTEXITCODE -ne 0 -or $token -isnot [string] -or
                $token -cnotmatch ('\A' + [regex]::Escape($agent) + '\.[A-Za-z0-9_-]{43}\z')) {
                throw "Could not issue the token for $agent."
            }
            # Console output keeps bearer values out of PowerShell streams and transcripts.
            [Console]::WriteLine("Bearer $token")
        } finally {
            $token = $null
        }
        [Console]::WriteLine('Press Enter after saving it in the connector.')
        if ($null -eq [Console]::ReadLine()) { throw 'The interactive console was closed.' }
    }
} finally {
    $env:KARTE_DATA_DIR = $oldRoot
}
