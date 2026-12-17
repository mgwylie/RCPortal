# Shared helpers for the RCPortal deployment scripts. Dot-sourced by every script.
#Requires -Version 7.2
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'config.ps1')

function Write-Step([string]$Text) { Write-Host "`n=== $Text ===" -ForegroundColor Cyan }
function Write-Ok([string]$Text)   { Write-Host "  ✓ $Text" -ForegroundColor Green }
function Write-Note([string]$Text) { Write-Host "  • $Text" -ForegroundColor Gray }
function Write-Warn([string]$Text) { Write-Host "  ! $Text" -ForegroundColor Yellow }

# Runs the Azure CLI with an argument ARRAY, throws on failure, returns parsed JSON (or text with -Raw).
# No --query filters (cmd.exe mangles JMESPath on Windows); JSON input always goes through files (@file).
function Invoke-Az {
    param([Parameter(Mandatory)][string[]]$A, [switch]$Raw, [switch]$AllowFail)
    $argList = @($A) + @('--only-show-errors')
    if (-not $Raw -and -not ($A -contains '-o' -or $A -contains '--output')) { $argList += @('-o', 'json') }
    $out = & az @argList 2>&1
    $code = $LASTEXITCODE
    $stdout = @($out | Where-Object { $_ -isnot [System.Management.Automation.ErrorRecord] }) -join "`n"
    $stderr = @($out | Where-Object { $_ -is [System.Management.Automation.ErrorRecord] }) -join "`n"
    if ($code -ne 0) { if ($AllowFail) { return $null }; throw "az $($A -join ' ') failed (exit $code):`n$stderr`n$stdout" }
    if ($Raw) { return $stdout.Trim() }
    if ([string]::IsNullOrWhiteSpace($stdout)) { return $null }
    return $stdout | ConvertFrom-Json -Depth 50
}

function New-JsonFile($Object) {
    $f = [System.IO.Path]::GetTempFileName()
    $Object | ConvertTo-Json -Depth 50 | Set-Content -Path $f -Encoding utf8NoBOM
    return $f
}

# PATCH/POST to Microsoft Graph through az rest (body via file).
function Invoke-Graph([string]$Method, [string]$Path, $Body) {
    $f = if ($null -ne $Body) { New-JsonFile $Body } else { $null }
    try {
        $a = @('rest', '--method', $Method, '--uri', "https://graph.microsoft.com/v1.0$Path", '--headers', 'Content-Type=application/json')
        if ($f) { $a += @('--body', "@$f") }
        return Invoke-Az $a
    } finally { if ($f) { Remove-Item $f -ErrorAction SilentlyContinue } }
}

function Connect-Azure {
    if ($SubscriptionId -match '^<') { throw "Set `$SubscriptionId in scripts/azure/config.ps1 first (az account list -o table)." }
    if ($NavApiUrl -match '<') { throw "Set `$NavApiUrl in scripts/azure/config.ps1 (the same Navision API as TimeEntry2026)." }
    if (-not (Get-Command az -ErrorAction SilentlyContinue)) { throw 'Azure CLI (az) is not installed: https://learn.microsoft.com/cli/azure/install-azure-cli' }
    if (-not (Invoke-Az @('account', 'show') -AllowFail)) { & az login --only-show-errors | Out-Null; if ($LASTEXITCODE) { throw 'az login failed' } }
    Invoke-Az @('account', 'set', '--subscription', $SubscriptionId) -Raw | Out-Null
    $acct = Invoke-Az @('account', 'show')
    Write-Ok "Azure subscription: $($acct.name) as $($acct.user.name)"
    return $acct
}

function New-RandomSecret([int]$Bytes = 48) {
    $b = [byte[]]::new($Bytes); [System.Security.Cryptography.RandomNumberGenerator]::Fill($b)
    return [Convert]::ToBase64String($b).TrimEnd('=').Replace('+', '-').Replace('/', '_')
}

function Get-VaultSecret([string]$Vault, [string]$Name) {
    $s = Invoke-Az @('keyvault', 'secret', 'show', '--vault-name', $Vault, '-n', $Name) -AllowFail
    if ($s) { return $s.value } else { return $null }
}

# Key Vault RBAC assignments take a minute or two to apply: retry.
function Set-VaultSecret([string]$Vault, [string]$Name, [string]$Value) {
    $f = [System.IO.Path]::GetTempFileName()
    try {
        Set-Content -Path $f -Value $Value -NoNewline -Encoding utf8NoBOM
        for ($i = 1; ; $i++) {
            if (Invoke-Az @('keyvault', 'secret', 'set', '--vault-name', $Vault, '-n', $Name, '--file', $f, '--encoding', 'utf-8') -AllowFail) { break }
            if ($i -ge 12) { throw "Could not store secret '$Name' in Key Vault $Vault (Key Vault Secrets Officer role not yet active?)" }
            Start-Sleep -Seconds 15
        }
    } finally { Remove-Item $f -ErrorAction SilentlyContinue }
    Write-Ok "Key Vault secret $Name"
}

function Get-GitHubRepoInfo {
    $r = $null
    if (Get-Command gh -ErrorAction SilentlyContinue) { & gh auth status 2>&1 | Out-Null; if ($LASTEXITCODE -eq 0) { try { $r = (& gh api "repos/$GitHubRepo" 2>$null) | ConvertFrom-Json } catch { } } }
    if (-not $r -or -not $r.id) { return $null }
    return [pscustomobject]@{ FullName = $r.full_name; RepoId = "$($r.id)"; OwnerId = "$($r.owner.id)" }
}

function Assert-GitHubCli {
    if (-not (Get-Command gh -ErrorAction SilentlyContinue)) { return $false }
    & gh auth status 2>&1 | Out-Null
    if ($LASTEXITCODE -ne 0) { & gh auth login --web --git-protocol https --scopes 'repo,workflow'; return ($LASTEXITCODE -eq 0) }
    return $true
}

# Connects one environment to GitHub Actions: GitHub environment "test" / "production" with the Azure OIDC values as
# environment secrets and the web app name/host as environment variables. Production gets required reviewers.
function Connect-GitHubEnvironment {
    param([Parameter(Mandatory)]$Names, [Parameter(Mandatory)]$Account)
    $id = Invoke-Az @('identity', 'show', '-g', $ResourceGroup, '-n', $Names.DeployIdentityName) -AllowFail
    if (-not $id) { throw "Deployment identity $($Names.DeployIdentityName) not found – run 1-provision.ps1 first." }
    $host_ = $Names.BaseUrl -replace '^https://', ''
    $secrets = [ordered]@{ AZURE_CLIENT_ID = $id.clientId; AZURE_TENANT_ID = $Account.tenantId; AZURE_SUBSCRIPTION_ID = $SubscriptionId }
    $vars = [ordered]@{ AZURE_WEBAPP_NAME = $Names.AppName; AZURE_WEBAPP_HOST = $host_ }
    $ghEnv = $Names.GitHubEnvironment
    if (-not (Assert-GitHubCli)) {
        Write-Warn "GitHub CLI not available. In GitHub › $GitHubRepo › Settings › Environments create '$ghEnv' and add:"
        foreach ($k in $secrets.Keys) { Write-Host ("    Secret   {0,-22} = {1}" -f $k, $secrets[$k]) }
        foreach ($k in $vars.Keys) { Write-Host ("    Variable {0,-22} = {1}" -f $k, $vars[$k]) }
        Write-Host "  Repository variable AZURE_DEPLOY_BRANCH = $GitHubBranch; repository secret SHARED_REPO_TOKEN (read access to CrawfishDimple)."
        return
    }
    $body = @{}
    if ($ghEnv -eq 'production' -and $ProductionApprovers.Count) {
        $reviewers = foreach ($u in $ProductionApprovers) { @{ type = 'User'; id = [int64]((& gh api "users/$u" | ConvertFrom-Json).id) } }
        $body = @{ reviewers = @($reviewers); prevent_self_review = $false }
    }
    $f = New-JsonFile $body
    try { & gh api -X PUT "repos/$GitHubRepo/environments/$ghEnv" --input $f | Out-Null } finally { Remove-Item $f -ErrorAction SilentlyContinue }
    if ($LASTEXITCODE) { throw "Could not create the GitHub environment '$ghEnv' (admin rights on $GitHubRepo needed)." }
    Write-Ok "GitHub environment $ghEnv$(if ($body.reviewers) { " (approvers: $($ProductionApprovers -join ', '))" })"
    foreach ($k in $secrets.Keys) { $secrets[$k] | & gh secret set $k --repo $GitHubRepo --env $ghEnv; if ($LASTEXITCODE) { throw "gh secret set $k failed" } }
    foreach ($k in $vars.Keys) { & gh variable set $k --repo $GitHubRepo --env $ghEnv --body $vars[$k]; if ($LASTEXITCODE) { throw "gh variable set $k failed" } }
    & gh variable set AZURE_DEPLOY_BRANCH --repo $GitHubRepo --body $GitHubBranch | Out-Null
    Write-Ok "Secrets AZURE_CLIENT_ID/TENANT_ID/SUBSCRIPTION_ID and variables AZURE_WEBAPP_NAME/HOST on '$ghEnv'; AZURE_DEPLOY_BRANCH = $GitHubBranch"
    if (-not (& gh secret list --repo $GitHubRepo 2>$null | Select-String '^SHARED_REPO_TOKEN')) {
        Write-Warn 'Add the repository secret SHARED_REPO_TOKEN: a fine-grained token with read-only Contents access to the CrawfishDimple repository (the build fetches the shared PHMSA code with it).'
    }
}
