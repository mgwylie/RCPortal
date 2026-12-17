// RCPortal – Azure infrastructure for ONE environment (test or production). scripts/azure/1-provision.ps1 deploys it
// twice with the same template: once with environmentName 'test', once with 'prod'.
//  • Linux App Service (Node.js) with a system-assigned managed identity
//  • Azure SQL – Microsoft Entra authentication only; the web app connects with its managed identity
//      - database RCPortal (portal data) and, when RCPortal owns its PHMSA data, database RCPortalPhmsa
//  • Storage account – private blobs, shared keys disabled, managed-identity access only
//      - container "staging": client uploads awaiting malware scan and RCP approval
//      - container "shared":  read-only, versioned copies of files shared with clients
//      - Microsoft Defender for Storage on-upload malware scanning (results written as blob index tags)
//  • Key Vault (RBAC) for the secrets; App Service settings reference them (@Microsoft.KeyVault(...))
//  • User-assigned identity with GitHub OIDC federated credentials, used by GitHub Actions to deploy (no passwords)
// Navision and SharePoint are not Azure resources here: Navision is reached through its API (same settings in test
// and production), SharePoint through Microsoft Graph with each user's own access.

param location string = resourceGroup().location
@allowed([ 'test', 'prod' ])
param environmentName string
param appName string
param planName string
param appServiceSku string = 'B1'
@description('Resource ID of an EXISTING Linux App Service plan (same region). Empty = create a new plan. Test and production may share one plan.')
param existingPlanId string = ''
param sqlServerName string
param sqlDatabaseName string = 'RCPortal'
@description('PHMSA database: "owned" creates RCPortalPhmsa on this server; "shared" uses CrawfishDimple\'s database (set PHMSA_SQL_SERVER / PHMSA_SQL_DATABASE in extraAppSettings).')
@allowed([ 'owned', 'shared' ])
param phmsaDbMode string = 'owned'
param phmsaDatabaseName string = 'RCPortalPhmsa'
param storageAccountName string
param keyVaultName string
param deployIdentityName string
@description('Object ID of the person running the provisioning script: gets Key Vault Secrets Officer to store the secrets.')
param deployerObjectId string

@description('UPN of the Entra user or group that administers the SQL server (Microsoft Entra-only authentication).')
param sqlEntraAdminLogin string
@description('Object ID of that Entra user or group.')
param sqlEntraAdminObjectId string
@allowed([ 'User', 'Group' ])
param sqlEntraAdminType string = 'User'

@description('Public URL of the application (https://<app>.azurewebsites.net or the custom domain).')
param baseUrl string
@description('Application (client) ID of the Entra app registration used for sign-in, SharePoint/Graph and the Outlook add-in.')
param entraClientId string
@description('RCP\'s Entra tenant ID.')
param entraTenantId string
@description('Comma-separated e-mails that become RCPortal administrators on first sign-in.')
param bootstrapAdminEmails string
@description('Comma-separated RCP e-mail domains.')
param rcpEmailDomains string = 'rcp.com'

@description('Navision API base URL – the same value in test and production (the portal only reads from Navision).')
param navApiUrl string
@description('Shared mailbox that sends automated e-mail (MAIL_PROVIDER graph-mailbox), e.g. portal@rcp.com.')
param mailSharedMailbox string

@description('Additional App Service settings (name → value). Set in scripts/azure/config.ps1.')
param extraAppSettings object = {}

@description('GitHub repository allowed to deploy, owner/name.')
param githubRepo string
@description('Numeric GitHub IDs of the repository owner and repository (optional, for GitHub\'s immutable-ID OIDC subject format).')
param githubOwnerId string = ''
param githubRepoId string = ''

var isProd = environmentName == 'prod'
var kv = 'https://${keyVaultName}${environment().suffixes.keyvaultDns}/secrets'

var baseAppSettings = [
  { name: 'NODE_ENV', value: 'production' }
  { name: 'RCPORTAL_ENVIRONMENT', value: isProd ? 'production' : 'test' }
  { name: 'SCM_DO_BUILD_DURING_DEPLOYMENT', value: 'false' }
  { name: 'WEBSITE_RUN_FROM_PACKAGE', value: '1' }
  { name: 'BASE_URL', value: baseUrl }
  { name: 'SESSION_SECRET', value: '@Microsoft.KeyVault(SecretUri=${kv}/session-secret)' }
  { name: 'AUTH_MODE', value: 'entra' }
  { name: 'ENTRA_CLIENT_ID', value: entraClientId }
  { name: 'ENTRA_CLIENT_SECRET', value: '@Microsoft.KeyVault(SecretUri=${kv}/entra-client-secret)' }
  { name: 'ENTRA_TENANT_ID', value: entraTenantId }
  { name: 'ENTRA_ADDIN_AUDIENCE', value: 'api://${replace(baseUrl, 'https://', '')}/${entraClientId}' }
  { name: 'RCP_EMAIL_DOMAINS', value: rcpEmailDomains }
  { name: 'BOOTSTRAP_ADMIN_EMAILS', value: bootstrapAdminEmails }
  { name: 'DB_CLIENT', value: 'mssql' }
  { name: 'SQL_SERVER', value: sqlServer.properties.fullyQualifiedDomainName }
  { name: 'SQL_DATABASE', value: sqlDatabaseName }
  { name: 'SQL_AUTH', value: 'msi' }
  { name: 'PHMSA_DB_MODE', value: phmsaDbMode }
  { name: 'PHMSA_DB_CLIENT', value: 'mssql' }
  { name: 'PHMSA_SQL_DATABASE', value: phmsaDbMode == 'owned' ? phmsaDatabaseName : '' }
  { name: 'NAV_API_URL', value: navApiUrl }
  { name: 'NAV_BEARER_TOKEN', value: '@Microsoft.KeyVault(SecretUri=${kv}/nav-bearer-token)' }
  { name: 'SHAREPOINT_MODE', value: 'graph' }
  { name: 'STORAGE_KIND', value: 'azure' }
  { name: 'AZURE_STORAGE_ACCOUNT_URL', value: storage.properties.primaryEndpoints.blob }
  { name: 'SCAN_MODE', value: 'defender' }
  { name: 'SCAN_WEBHOOK_KEY', value: '@Microsoft.KeyVault(SecretUri=${kv}/scan-webhook-key)' }
  { name: 'MAIL_PROVIDER', value: 'graph-mailbox' }
  { name: 'MAIL_SHARED_MAILBOX', value: mailSharedMailbox }
  { name: 'OUTLOOK_ADDIN_URL', value: baseUrl }
]

resource plan 'Microsoft.Web/serverfarms@2023-12-01' = if (empty(existingPlanId)) {
  name: planName
  location: location
  sku: { name: appServiceSku }
  kind: 'linux'
  properties: { reserved: true }
}

// ------------------------------------------------------------------ storage (staging + shared) and malware scanning
resource storage 'Microsoft.Storage/storageAccounts@2023-05-01' = {
  name: storageAccountName
  location: location
  sku: { name: isProd ? 'Standard_GRS' : 'Standard_LRS' }
  kind: 'StorageV2'
  properties: {
    allowBlobPublicAccess: false
    allowSharedKeyAccess: false          // Entra (managed identity) access only – no account keys or SAS
    minimumTlsVersion: 'TLS1_2'
    supportsHttpsTrafficOnly: true
    defaultToOAuthAuthentication: true
    allowCrossTenantReplication: false
  }
}

resource blobService 'Microsoft.Storage/storageAccounts/blobServices@2023-05-01' = {
  parent: storage
  name: 'default'
  properties: {
    deleteRetentionPolicy: { enabled: true, days: 30 }
    containerDeleteRetentionPolicy: { enabled: true, days: 30 }
    isVersioningEnabled: true
  }
}

resource stagingContainer 'Microsoft.Storage/storageAccounts/blobServices/containers@2023-05-01' = {
  parent: blobService
  name: 'staging'
  properties: { publicAccess: 'None' }
}
resource sharedContainer 'Microsoft.Storage/storageAccounts/blobServices/containers@2023-05-01' = {
  parent: blobService
  name: 'shared'
  properties: { publicAccess: 'None' }
}

// Staged client uploads are temporary: approved files are saved to SharePoint, rejected ones are kept for review only.
resource lifecycle 'Microsoft.Storage/storageAccounts/managementPolicies@2023-05-01' = {
  parent: storage
  name: 'default'
  properties: {
    policy: {
      rules: [
        {
          name: 'expire-staging'
          enabled: true
          type: 'Lifecycle'
          definition: {
            filters: { blobTypes: [ 'blockBlob' ], prefixMatch: [ 'staging/' ] }
            actions: {
              baseBlob: { delete: { daysAfterModificationGreaterThan: 180 } }
              version: { delete: { daysAfterCreationGreaterThan: 30 } }
            }
          }
        }
      ]
    }
  }
}

// Microsoft Defender for Storage – on-upload malware scanning. Results are written to the blob's index tags
// ("Malware Scanning scan result"), which RCPortal polls; the Event Grid subscription (scripts/azure/3-connect-scan-events.ps1)
// makes the result arrive within seconds instead of within a minute.
resource defender 'Microsoft.Security/defenderForStorageSettings@2022-12-01-preview' = {
  name: 'current'
  scope: storage
  properties: {
    isEnabled: true
    overrideSubscriptionLevelSettings: true
    malwareScanning: { onUpload: { isEnabled: true, capGBPerMonth: 1000 } }
    sensitiveDataDiscovery: { isEnabled: false }
  }
}

// ------------------------------------------------------------------ Azure SQL
resource sqlServer 'Microsoft.Sql/servers@2023-08-01-preview' = {
  name: sqlServerName
  location: location
  properties: {
    minimalTlsVersion: '1.2'
    publicNetworkAccess: 'Enabled'
    administrators: {
      administratorType: 'ActiveDirectory'
      azureADOnlyAuthentication: true    // no SQL logins or passwords
      login: sqlEntraAdminLogin
      sid: sqlEntraAdminObjectId
      tenantId: subscription().tenantId
      principalType: sqlEntraAdminType
    }
  }
}

resource sqlAllowAzure 'Microsoft.Sql/servers/firewallRules@2023-08-01-preview' = {
  parent: sqlServer
  name: 'AllowAzureServices'
  properties: { startIpAddress: '0.0.0.0', endIpAddress: '0.0.0.0' }
}

// Serverless General Purpose; test pauses after an hour idle, production stays warm (auto-pause off).
var dbSku = { name: 'GP_S_Gen5', tier: 'GeneralPurpose', family: 'Gen5', capacity: isProd ? 2 : 1 }
var dbProps = {
  autoPauseDelay: isProd ? -1 : 60
  minCapacity: json('0.5')
  requestedBackupStorageRedundancy: isProd ? 'Geo' : 'Local'
}

resource sqlDb 'Microsoft.Sql/servers/databases@2023-08-01-preview' = {
  parent: sqlServer
  name: sqlDatabaseName
  location: location
  sku: dbSku
  properties: dbProps
}
resource sqlBackup 'Microsoft.Sql/servers/databases/backupShortTermRetentionPolicies@2023-08-01-preview' = {
  parent: sqlDb
  name: 'default'
  properties: { retentionDays: isProd ? 35 : 7, diffBackupIntervalInHours: 12 }
}

resource phmsaDb 'Microsoft.Sql/servers/databases@2023-08-01-preview' = if (phmsaDbMode == 'owned') {
  parent: sqlServer
  name: phmsaDatabaseName
  location: location
  sku: { name: 'GP_S_Gen5', tier: 'GeneralPurpose', family: 'Gen5', capacity: 1 }
  properties: { autoPauseDelay: 60, minCapacity: json('0.5'), requestedBackupStorageRedundancy: 'Local' }
}

// ------------------------------------------------------------------ Key Vault (secrets)
resource vault 'Microsoft.KeyVault/vaults@2023-07-01' = {
  name: keyVaultName
  location: location
  properties: {
    tenantId: subscription().tenantId
    sku: { family: 'A', name: 'standard' }
    enableRbacAuthorization: true
    enableSoftDelete: true
    softDeleteRetentionInDays: 30
    enablePurgeProtection: true
    publicNetworkAccess: 'Enabled'
  }
}

// ------------------------------------------------------------------ web app
resource app 'Microsoft.Web/sites@2023-12-01' = {
  name: appName
  location: location
  kind: 'app,linux'
  identity: { type: 'SystemAssigned' }
  properties: {
    serverFarmId: empty(existingPlanId) ? plan.id : existingPlanId
    httpsOnly: true
    keyVaultReferenceIdentity: 'SystemAssigned'
    siteConfig: {
      linuxFxVersion: 'NODE|26'
      appCommandLine: 'node dist/index.js'
      alwaysOn: true
      ftpsState: 'Disabled'
      minTlsVersion: '1.2'
      scmMinTlsVersion: '1.2'
      remoteDebuggingEnabled: false
      httpLoggingEnabled: true
      healthCheckPath: '/healthz'
      http20Enabled: true
      appSettings: concat(baseAppSettings, map(items(extraAppSettings), s => { name: s.key, value: string(s.value) }))
    }
  }
}

// No FTP or Kudu username/password deployment: deployments use Entra (GitHub OIDC) only.
resource ftpBasicAuth 'Microsoft.Web/sites/basicPublishingCredentialsPolicies@2023-12-01' = {
  parent: app
  name: 'ftp'
  properties: { allow: false }
}
resource scmBasicAuth 'Microsoft.Web/sites/basicPublishingCredentialsPolicies@2023-12-01' = {
  parent: app
  name: 'scm'
  properties: { allow: false }
}

// ------------------------------------------------------------------ role assignments for the web app's identity
var roles = {
  storageBlobDataOwner: 'b7e6dc6d-f1e8-4753-8033-0f276bb0955b'      // read/write blobs AND blob index tags (scan results)
  keyVaultSecretsUser: '4633458b-17de-408a-b874-0445c86b69e6'
  keyVaultSecretsOfficer: 'b86a8fe4-44ce-4948-aee5-eccb2c155cd7'
  websiteContributor: 'de139f84-1756-47ae-9be6-808fbbe84772'
}

resource blobRole 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: storage
  name: guid(storage.id, app.id, roles.storageBlobDataOwner)
  properties: {
    principalId: app.identity.principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roles.storageBlobDataOwner)
  }
}

resource vaultRole 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: vault
  name: guid(vault.id, app.id, roles.keyVaultSecretsUser)
  properties: {
    principalId: app.identity.principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roles.keyVaultSecretsUser)
  }
}

resource deployerVaultRole 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: vault
  name: guid(vault.id, deployerObjectId, roles.keyVaultSecretsOfficer)
  properties: {
    principalId: deployerObjectId
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roles.keyVaultSecretsOfficer)
  }
}

// ------------------------------------------------------------------ GitHub Actions deployment identity (OIDC)
// Trusts only the GitHub environment of the same name ("test" or "production"); production deployments additionally
// need the approval of the production environment's required reviewers in GitHub.
resource deployIdentity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = {
  name: deployIdentityName
  location: location
}

var githubEnvironment = isProd ? 'production' : 'test'
var githubOwnerName = split(githubRepo, '/')[0]
var githubRepoName = split(githubRepo, '/')[1]

resource githubFederation 'Microsoft.ManagedIdentity/userAssignedIdentities/federatedIdentityCredentials@2023-01-31' = {
  parent: deployIdentity
  name: 'github-${githubEnvironment}'
  properties: {
    issuer: 'https://token.actions.githubusercontent.com'
    subject: 'repo:${githubRepo}:environment:${githubEnvironment}'
    audiences: [ 'api://AzureADTokenExchange' ]
  }
}
resource githubFederationIds 'Microsoft.ManagedIdentity/userAssignedIdentities/federatedIdentityCredentials@2023-01-31' = if (!empty(githubOwnerId) && !empty(githubRepoId)) {
  parent: deployIdentity
  name: 'github-${githubEnvironment}-ids'
  properties: {
    issuer: 'https://token.actions.githubusercontent.com'
    subject: 'repo:${githubOwnerName}@${githubOwnerId}/${githubRepoName}@${githubRepoId}:environment:${githubEnvironment}'
    audiences: [ 'api://AzureADTokenExchange' ]
  }
  dependsOn: [ githubFederation ]   // federated credentials on one identity cannot be written concurrently
}

resource deployRole 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: app
  name: guid(app.id, deployIdentity.id, roles.websiteContributor)
  properties: {
    principalId: deployIdentity.properties.principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roles.websiteContributor)
  }
}

output webAppName string = app.name
output webAppHost string = app.properties.defaultHostName
output webAppPrincipalId string = app.identity.principalId
output sqlServerFqdn string = sqlServer.properties.fullyQualifiedDomainName
output storageAccountId string = storage.id
output keyVaultName string = vault.name
output deployClientId string = deployIdentity.properties.clientId
