<#
.SYNOPSIS
  (Re)connects GitHub Actions to the Azure environments: GitHub environments "test" and "production" with the OIDC
  deployment identity, the web app name and host. Run after 1-provision.ps1 -SkipGitHub, or when approvers change.
#>
param([ValidateSet('test', 'prod')][string[]]$Environment = @('test', 'prod'))
. (Join-Path $PSScriptRoot '_common.ps1')
$acct = Connect-Azure
foreach ($e in $Environment) { Write-Step "[$e] GitHub environment"; Connect-GitHubEnvironment -Names (Get-EnvNames $e) -Account $acct }
Write-Host "`nEvery push to '$GitHubBranch' builds, deploys to test, then waits for approval to deploy to production." -ForegroundColor Green
