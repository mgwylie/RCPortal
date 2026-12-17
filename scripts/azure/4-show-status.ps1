<# .SYNOPSIS Shows the state of the RCPortal environments: web app, health, build, database and Key Vault. #>
param([ValidateSet('test', 'prod')][string[]]$Environment = @('test', 'prod'))
. (Join-Path $PSScriptRoot '_common.ps1')
Connect-Azure | Out-Null
foreach ($e in $Environment) {
    $n = Get-EnvNames $e
    Write-Step "[$e] $($n.BaseUrl)"
    $app = Invoke-Az @('webapp', 'show', '-g', $ResourceGroup, '-n', $n.AppName) -AllowFail
    if (-not $app) { Write-Warn 'Web app not found – run 1-provision.ps1'; continue }
    Write-Ok "Web app $($n.AppName): $($app.state)"
    try { $h = Invoke-RestMethod -Uri "$($n.BaseUrl)/healthz" -TimeoutSec 30; Write-Ok "Health: $($h | ConvertTo-Json -Compress)" } catch { Write-Warn "Health check failed: $($_.Exception.Message)" }
    try { $i = Invoke-RestMethod -Uri "$($n.BaseUrl)/api/public/info" -TimeoutSec 30; Write-Ok "Build: $($i.build | ConvertTo-Json -Compress)" } catch { }
    foreach ($s in 'session-secret', 'entra-client-secret', 'nav-bearer-token', 'scan-webhook-key') {
        if (Get-VaultSecret $n.KeyVaultName $s) { Write-Ok "Key Vault $s present" } else { Write-Warn "Key Vault $s MISSING" }
    }
    Write-Note "Logs: az webapp log tail -g $ResourceGroup -n $($n.AppName)"
}
