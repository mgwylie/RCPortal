<#
.SYNOPSIS
  Sends Defender for Storage malware-scan results to RCPortal as they happen (Event Grid → /api/hooks/malware-scan).
.DESCRIPTION
  Optional: RCPortal also polls the scan-result blob index tags every minute. Run AFTER the application has been
  deployed (Event Grid validates the webhook when the subscription is created). Creates a custom Event Grid topic,
  points Defender's scan results at it, and subscribes the web app's webhook (key from Key Vault).
#>
param([ValidateSet('test', 'prod')][string[]]$Environment = @('test', 'prod'))
. (Join-Path $PSScriptRoot '_common.ps1')
Connect-Azure | Out-Null
foreach ($e in $Environment) {
    $n = Get-EnvNames $e
    Write-Step "[$e] Malware-scan events"
    $topicName = "$($n.AppName)-scan-results"
    $topic = Invoke-Az @('eventgrid', 'topic', 'show', '-g', $ResourceGroup, '-n', $topicName) -AllowFail
    if (-not $topic) { $topic = Invoke-Az @('eventgrid', 'topic', 'create', '-g', $ResourceGroup, '-n', $topicName, '-l', $Location, '--input-schema', 'eventgridschema') }
    Write-Ok "Event Grid topic $topicName"
    $sa = Invoke-Az @('storage', 'account', 'show', '-g', $ResourceGroup, '-n', $n.StorageAccountName)
    $f = New-JsonFile @{ properties = @{ isEnabled = $true; overrideSubscriptionLevelSettings = $true
        malwareScanning = @{ onUpload = @{ isEnabled = $true; capGBPerMonth = 1000 }; scanResultsEventGridTopicResourceId = $topic.id }
        sensitiveDataDiscovery = @{ isEnabled = $false } } }
    try { Invoke-Az @('rest', '--method', 'put', '--uri', "https://management.azure.com$($sa.id)/providers/Microsoft.Security/defenderForStorageSettings/current?api-version=2022-12-01-preview", '--body', "@$f") | Out-Null }
    finally { Remove-Item $f -ErrorAction SilentlyContinue }
    Write-Ok 'Defender for Storage sends scan results to the topic'
    $key = Get-VaultSecret $n.KeyVaultName 'scan-webhook-key'
    if (-not $key) { throw "Key Vault $($n.KeyVaultName) has no scan-webhook-key – run 1-provision.ps1 first." }
    Invoke-Az @('eventgrid', 'event-subscription', 'create', '-n', 'rcportal-webhook', '--source-resource-id', $topic.id,
        '--endpoint-type', 'webhook', '--endpoint', "$($n.BaseUrl)/api/hooks/malware-scan?key=$key",
        '--included-event-types', 'Microsoft.Security.MalwareScanningResult', '--max-delivery-attempts', '10') | Out-Null
    Write-Ok "Event subscription → $($n.BaseUrl)/api/hooks/malware-scan"
}
