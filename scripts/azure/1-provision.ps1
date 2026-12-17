<#
.SYNOPSIS
  Creates or updates the Azure resources of RCPortal's test and/or production environment, then connects GitHub.
.DESCRIPTION
  For each environment: (1) Entra app registration (sign-in, SharePoint/Graph, Outlook add-in API); (2) infra/main.bicep:
  App Service, Azure SQL (Entra-only), Storage with Defender malware scanning, Key Vault, GitHub deployment identity;
  (3) secrets in Key Vault; (4) database access for the web app's managed identity; (5) GitHub environment.
  Safe to run again at any time: existing secrets are reused unless -RotateSecrets.
.EXAMPLE
  ./scripts/azure/1-provision.ps1                       # test and production
  ./scripts/azure/1-provision.ps1 -Environment test
#>
param([ValidateSet('test', 'prod')][string[]]$Environment = @('test', 'prod'), [switch]$RotateSecrets, [switch]$SkipGitHub)
. (Join-Path $PSScriptRoot '_common.ps1')

Write-Step 'Signing in'
$acct = Connect-Azure
$tenantId = $acct.tenantId
$me = Invoke-Az @('ad', 'signed-in-user', 'show')
Invoke-Az @('bicep', 'install') -Raw -AllowFail | Out-Null
Invoke-Az @('group', 'create', '-n', $ResourceGroup, '-l', $Location) | Out-Null
Write-Ok "Resource group $ResourceGroup ($Location)"

$existingPlanId = ''
if ($ExistingPlanName) {
    $planRg = if ($ExistingPlanResourceGroup) { $ExistingPlanResourceGroup } else { $ResourceGroup }
    $plan = Invoke-Az @('appservice', 'plan', 'show', '-g', $planRg, '-n', $ExistingPlanName) -AllowFail
    if (-not $plan) { throw "App Service plan '$ExistingPlanName' not found in '$planRg'." }
    $existingPlanId = $plan.id
}

# Microsoft Graph delegated permissions RCPortal uses (looked up by name, not hard-coded IDs):
#   User.Read, offline_access – sign-in; Files.ReadWrite.All – the job's SharePoint folder with the RCP user's own access;
#   Mail.Send – e-mail sent as the RCP user; Mail.Read – the Outlook add-in reads the selected message.
# Automated e-mail from the shared mailbox uses an APPLICATION permission scoped by Exchange RBAC for Applications to
# that one mailbox (docs/DEPLOYMENT.md §4) – deliberately NOT a tenant-wide Entra grant.
$graphSp = Invoke-Az @('ad', 'sp', 'show', '--id', '00000003-0000-0000-c000-000000000000')
$graphScopes = foreach ($n in 'User.Read', 'offline_access', 'Files.ReadWrite.All', 'Mail.Send', 'Mail.Read') {
    $s = $graphSp.oauth2PermissionScopes | Where-Object { $_.value -eq $n }
    @{ id = $s.id; type = 'Scope' }
}
$officeClientIds = @('ea5a67f6-b6f3-4338-b240-c655ddc3cc8e')   # Microsoft Office (all Office hosts – Outlook add-in SSO)
$ghRepo = Get-GitHubRepoInfo

foreach ($envName in $Environment) {
    $n = Get-EnvNames $envName
    Write-Step "[$envName] Entra app registration '$($n.EntraAppName)'"
    $app = @(Invoke-Az @('ad', 'app', 'list', '--display-name', $n.EntraAppName)) | Select-Object -First 1
    if (-not $app) {
        $app = Invoke-Az @('ad', 'app', 'create', '--display-name', $n.EntraAppName, '--sign-in-audience', 'AzureADMultipleOrgs')
        Write-Ok "Created ($($app.appId))"
    } else { Write-Ok "Exists ($($app.appId))" }
    $redirects = @(@($app.web.redirectUris) + "$($n.BaseUrl)/auth/callback" | Where-Object { $_ } | Select-Object -Unique)
    $apiUri = "api://$($n.BaseUrl -replace '^https://', '')/$($app.appId)"
    $scopeId = ($app.api.oauth2PermissionScopes | Where-Object { $_.value -eq 'access_as_user' }).id
    if (-not $scopeId) { $scopeId = [guid]::NewGuid().ToString() }
    $otherScopes = @($app.api.oauth2PermissionScopes | Where-Object { $_.value -ne 'access_as_user' })
    Invoke-Graph PATCH "/applications/$($app.id)" @{
        identifierUris = @(@($app.identifierUris) + $apiUri | Where-Object { $_ } | Select-Object -Unique)
        web            = @{ redirectUris = $redirects; implicitGrantSettings = @{ enableIdTokenIssuance = $false; enableAccessTokenIssuance = $false } }
        optionalClaims = @{ idToken = @(@{ name = 'email'; essential = $false }); accessToken = @(); saml2Token = @() }
        api            = @{
            requestedAccessTokenVersion = 2
            oauth2PermissionScopes      = @($otherScopes) + @(@{
                id = $scopeId; value = 'access_as_user'; type = 'User'; isEnabled = $true
                adminConsentDisplayName = 'Use RCPortal from Outlook'; adminConsentDescription = 'Lets the RCPortal Outlook add-in post e-mails to jobs as the signed-in RCP user.'
                userConsentDisplayName  = 'Use RCPortal from Outlook'; userConsentDescription  = 'Lets the RCPortal Outlook add-in post your e-mails to jobs.'
            })
            preAuthorizedApplications   = @($officeClientIds | ForEach-Object { @{ appId = $_; delegatedPermissionIds = @($scopeId) } })
        }
        requiredResourceAccess = @(@{ resourceAppId = '00000003-0000-0000-c000-000000000000'; resourceAccess = @($graphScopes) })
    } | Out-Null
    if (-not (Invoke-Az @('ad', 'sp', 'show', '--id', $app.appId) -AllowFail)) { Invoke-Az @('ad', 'sp', 'create', '--id', $app.appId) | Out-Null }
    Write-Ok "Redirect URI $($n.BaseUrl)/auth/callback; add-in API $apiUri (access_as_user, pre-authorised for Office)"
    if (Invoke-Az @('ad', 'app', 'permission', 'admin-consent', '--id', $app.appId) -Raw -AllowFail) { Write-Ok 'Admin consent granted for the Microsoft Graph permissions' }
    else { Write-Warn "Admin consent could not be granted with your account. A Global/Privileged Role administrator: Entra admin center › App registrations › $($n.EntraAppName) › API permissions › Grant admin consent." }

    Write-Step "[$envName] Infrastructure (several minutes the first time)"
    $params = New-JsonFile @{
        '$schema' = 'https://schema.management.azure.com/schemas/2019-04-01/deploymentParameters.json#'; contentVersion = '1.0.0.0'
        parameters = @{
            location = @{ value = $Location }; environmentName = @{ value = $envName }
            appName = @{ value = $n.AppName }; planName = @{ value = $n.PlanName }; appServiceSku = @{ value = $AppServiceSku[$envName] }
            existingPlanId = @{ value = $existingPlanId }; sqlServerName = @{ value = $n.SqlServerName }
            sqlDatabaseName = @{ value = $n.SqlDatabaseName }; phmsaDbMode = @{ value = $PhmsaDbMode }; phmsaDatabaseName = @{ value = $n.PhmsaDatabaseName }
            storageAccountName = @{ value = $n.StorageAccountName }; keyVaultName = @{ value = $n.KeyVaultName }
            deployIdentityName = @{ value = $n.DeployIdentityName }; deployerObjectId = @{ value = $me.id }
            sqlEntraAdminLogin = @{ value = $me.userPrincipalName }; sqlEntraAdminObjectId = @{ value = $me.id }
            baseUrl = @{ value = $n.BaseUrl }; entraClientId = @{ value = $app.appId }; entraTenantId = @{ value = $tenantId }
            bootstrapAdminEmails = @{ value = ($AdminEmails -join ',') }; rcpEmailDomains = @{ value = ($RcpEmailDomains -join ',') }
            navApiUrl = @{ value = $NavApiUrl }; mailSharedMailbox = @{ value = $MailSharedMailbox[$envName] }
            extraAppSettings = @{ value = $ExtraAppSettings[$envName] }
            githubRepo = @{ value = $(if ($ghRepo) { $ghRepo.FullName } else { $GitHubRepo }) }
            githubOwnerId = @{ value = $(if ($ghRepo) { $ghRepo.OwnerId } else { '' }) }; githubRepoId = @{ value = $(if ($ghRepo) { $ghRepo.RepoId } else { '' }) }
        }
    }
    try { $dep = Invoke-Az @('deployment', 'group', 'create', '-g', $ResourceGroup, '-n', "rcportal-$envName-$(Get-Date -Format yyyyMMddHHmmss)", '-f', (Join-Path $RepoRoot 'infra/main.bicep'), '--parameters', "@$params") }
    finally { Remove-Item $params -ErrorAction SilentlyContinue }
    $out = $dep.properties.outputs
    $principalId = $out.webAppPrincipalId.value
    $sqlFqdn = $out.sqlServerFqdn.value
    Write-Ok "Web app $($n.AppName), SQL $sqlFqdn, storage $($n.StorageAccountName), Key Vault $($n.KeyVaultName)"

    Write-Step "[$envName] Secrets (Key Vault $($n.KeyVaultName))"
    $kv = $n.KeyVaultName
    foreach ($s in 'session-secret', 'scan-webhook-key') {
        if ($RotateSecrets -or -not (Get-VaultSecret $kv $s)) { Set-VaultSecret $kv $s (New-RandomSecret) } else { Write-Ok "$s (kept)" }
    }
    if ($RotateSecrets -or -not (Get-VaultSecret $kv 'entra-client-secret')) {
        $cred = Invoke-Az @('ad', 'app', 'credential', 'reset', '--id', $app.appId, '--append', '--display-name', "rcportal-$envName-$(Get-Date -Format yyyyMMdd)", '--years', '2')
        Set-VaultSecret $kv 'entra-client-secret' $cred.password
        Write-Note 'Client secret valid for 2 years – rotate with -RotateSecrets before it expires (old secrets: remove in the app registration).'
    } else { Write-Ok 'entra-client-secret (kept)' }
    if (-not (Get-VaultSecret $kv 'nav-bearer-token')) {
        $t = Read-Host -AsSecureString -Prompt '  Navision API bearer token (the same one TimeEntry2026 uses; hidden)'
        Set-VaultSecret $kv 'nav-bearer-token' ([System.Net.NetworkCredential]::new('', $t).Password)
    } else { Write-Ok 'nav-bearer-token (kept)' }

    Write-Step "[$envName] Database access for the web app's managed identity"
    $grant = @"
IF NOT EXISTS (SELECT 1 FROM sys.database_principals WHERE name = N'$($n.AppName)')
    CREATE USER [$($n.AppName)] FROM EXTERNAL PROVIDER WITH OBJECT_ID = '$principalId';
ALTER ROLE db_datareader ADD MEMBER [$($n.AppName)];
ALTER ROLE db_datawriter ADD MEMBER [$($n.AppName)];
ALTER ROLE db_ddladmin  ADD MEMBER [$($n.AppName)];
"@
    $dbs = @($n.SqlDatabaseName) + $(if ($PhmsaDbMode -eq 'owned') { @($n.PhmsaDatabaseName) } else { @() })
    if (-not ('System.Data.SqlClient.SqlConnection' -as [type])) { try { Add-Type -AssemblyName System.Data.SqlClient } catch { } }
    if (-not ('System.Data.SqlClient.SqlConnection' -as [type])) {
        Write-Warn "No SQL client in this PowerShell: run infra/grant-sql-access.sql in $($dbs -join ' and ') (Azure portal › Query editor) with web app $($n.AppName), object id $principalId."
    } else {
        $ip = $null; try { $ip = (Invoke-RestMethod -Uri 'https://api.ipify.org' -TimeoutSec 20).ToString().Trim() } catch { }
        $rule = 'rcportal-provisioning'
        try {
            if ($ip) { Invoke-Az @('sql', 'server', 'firewall-rule', 'create', '-g', $ResourceGroup, '-s', $n.SqlServerName, '-n', $rule, '--start-ip-address', $ip, '--end-ip-address', $ip) | Out-Null }
            $token = Invoke-Az @('account', 'get-access-token', '--resource', 'https://database.windows.net/', '--query', 'accessToken', '-o', 'tsv') -Raw
            foreach ($db in $dbs) {
                $done = $false
                for ($i = 1; $i -le 6 -and -not $done; $i++) {
                    try {
                        $conn = [System.Data.SqlClient.SqlConnection]::new("Server=tcp:$sqlFqdn,1433;Database=$db;Encrypt=True;TrustServerCertificate=False;Connection Timeout=90")
                        $conn.AccessToken = $token; $conn.Open()
                        $cmd = $conn.CreateCommand(); $cmd.CommandText = $grant; $cmd.CommandTimeout = 120; [void]$cmd.ExecuteNonQuery()
                        $conn.Close(); $done = $true
                    } catch { Write-Note "Database $db not ready (resuming?) – retry $i/6: $($_.Exception.Message)"; Start-Sleep -Seconds 20 }
                }
                if (-not $done) { throw "Could not grant access to $db. Run infra/grant-sql-access.sql there (web app $($n.AppName), object id $principalId)." }
                Write-Ok "$($n.AppName) can read/write and create tables in $db"
            }
        } finally {
            if ($ip) { Invoke-Az @('sql', 'server', 'firewall-rule', 'delete', '-g', $ResourceGroup, '-s', $n.SqlServerName, '-n', $rule) -Raw -AllowFail | Out-Null }
        }
    }

    Invoke-Az @('webapp', 'restart', '-g', $ResourceGroup, '-n', $n.AppName) -Raw | Out-Null
    Write-Ok 'Web app restarted (Key Vault references resolve on start)'
    if (-not $SkipGitHub) { Write-Step "[$envName] GitHub environment"; Connect-GitHubEnvironment -Names $n -Account $acct }

    Write-Host "`n[$envName] Ready: $($n.BaseUrl)" -ForegroundColor Green
    Write-Host "  Next: deploy (push to '$GitHubBranch'), then run 3-connect-scan-events.ps1 -Environment $envName,"
    Write-Host "  set up the shared mailbox (docs/DEPLOYMENT.md §4) and the Outlook add-in (§8)."
    if ($CustomDomain[$envName]) { Write-Warn "Add the custom domain $($CustomDomain[$envName]) to $($n.AppName) (DNS + managed certificate)." }
}
