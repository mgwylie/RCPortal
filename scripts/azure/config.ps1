# ==================== RCPortal deployment settings – ENTER YOUR VALUES HERE (notes below) ====================
$SubscriptionId            = '<your-azure-subscription-id>'   # Azure subscription GUID (az account list -o table)
$Location                  = 'eastus2'                       # Azure region
$ResourceGroup             = 'rg-rcportal'                   # resource group (created if missing); test and prod share it
$BaseName                  = 'rcportal'                      # prefix of all resource names (lowercase, digits, hyphens)
$AdminEmails               = @('admin@rcp.com')              # initial RCPortal administrator(s)
$RcpEmailDomains           = @('rcp.com')                    # e-mail domains of RCP staff
$MailSharedMailbox         = @{ test = 'portal-test@rcp.com'; prod = 'portal@rcp.com' }   # sender of automated e-mail
$NavApiUrl                 = 'https://<navision-api-host>'   # the SAME Navision API in test and production (read-only use)
$PhmsaDbMode               = 'owned'                         # owned = RCPortal's own PHMSA database | shared = CrawfishDimple's
$ExistingPlanName          = ''                              # existing Linux App Service plan ('' = create one per environment)
$ExistingPlanResourceGroup = ''
$AppServiceSku             = @{ test = 'B1'; prod = 'P0v3' } # size of NEW plans
$CustomDomain              = @{ test = ''; prod = '' }       # optional, e.g. @{ test = 'portal-test.rcp.com'; prod = 'portal.rcp.com' }
$GitHubRepo                = 'mgwylie/RCPortal'              # GitHub repository that deploys
$GitHubBranch              = 'main'                          # pushes to this branch deploy to test, then (after approval) to production
$ProductionApprovers       = @()                             # GitHub user names who approve production deployments
$ExtraAppSettings          = @{ test = @{}; prod = @{} }     # optional extra environment variables per environment
# ===============================================================================================================

# NOTES
# • No secrets go here. Secrets are generated (or asked for, hidden) and stored only in each environment's Key Vault.
# • One Entra app registration per environment ("RCPortal (test)", "RCPortal (prod)"): multi-organisation, because
#   client contacts sign in with their own company's Microsoft account. RCP users are recognised by RCP's tenant ID
#   and e-mail domain. The script adds the redirect URI, the Outlook add-in API (access_as_user, pre-authorised for
#   Office) and the delegated Microsoft Graph permissions; a Global or Privileged Role administrator must grant
#   admin consent (the script tries; otherwise Entra admin center › App registrations › API permissions).
# • $PhmsaDbMode = 'shared': also set PHMSA_SQL_SERVER and PHMSA_SQL_DATABASE in $ExtraAppSettings and grant the web
#   app access in CrawfishDimple's database (infra/grant-sql-access.sql, bottom).
# • $ExtraAppSettings options: ADMINS_SEE_ALL_JOBS, NAV_SYNC_HOURS, NAV_API_MAP, MAX_UPLOAD_MB, WORKSHEET_LINK_DAYS,
#   MAGIC_LINK_MINUTES, SESSION_IDLE_MINUTES, SESSION_MAX_HOURS, MAIL_REPLY_TO, PHMSA_WEEKLY_IMPORT (docs/DEPLOYMENT.md §7).

# ---------------------------------------------------------------- derived names (per environment; normally leave as is)
function Get-EnvNames([ValidateSet('test', 'prod')][string]$Env) {
    $sa = (("$BaseName$Env" -replace '[^a-z0-9]', '') + 'files'); if ($sa.Length -gt 24) { $sa = $sa.Substring(0, 24) }
    $kv = "$BaseName-$Env-kv"; if ($kv.Length -gt 24) { $kv = $kv.Substring(0, 24) }
    $app = "$BaseName-$Env"
    $base = if ($CustomDomain[$Env]) { "https://$($CustomDomain[$Env])" } else { "https://$app.azurewebsites.net" }
    [pscustomobject]@{
        Env = $Env; AppName = $app; PlanName = "$BaseName-$Env-plan"; SqlServerName = "$BaseName-$Env-sql"
        SqlDatabaseName = 'RCPortal'; PhmsaDatabaseName = 'RCPortalPhmsa'; StorageAccountName = $sa; KeyVaultName = $kv
        DeployIdentityName = "$BaseName-$Env-github-deploy"; EntraAppName = "RCPortal ($Env)"; BaseUrl = $base
        GitHubEnvironment = $(if ($Env -eq 'prod') { 'production' } else { 'test' })
    }
}
$RepoRoot = if ($PSScriptRoot) { (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path } else { (Get-Location).Path }
