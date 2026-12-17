# RCPortal – deployment

There are two environments, **test** and **production**. Each is a complete set of Azure resources built from the same template (`infra/main.bicep`), and both run the same application package. They differ only in settings. The Navision API settings are the **same** in both, because the portal only reads from Navision.

```
GitHub push to the deploy branch
  └─ build & test (every push, every branch)
      └─ deploy to TEST  (GitHub environment "test")
          └─ approval     (GitHub environment "production", required reviewers)
              └─ deploy to PRODUCTION
```

## 1. Prerequisites

- An Azure subscription where you can create resource groups and role assignments (Owner, or Contributor plus User Access Administrator).
- Entra roles:
  - to create app registrations: Application Developer or higher
  - to grant admin consent: Global, Privileged Role or Cloud Application administrator
- [PowerShell 7.2+](https://aka.ms/powershell), the [Azure CLI](https://learn.microsoft.com/cli/azure/install-azure-cli) and the [GitHub CLI](https://cli.github.com) (optional; without it the scripts print values to enter by hand).
- Admin rights on the GitHub repository `mgwylie/RCPortal`.
- Read access to the CrawfishDimple repository for the build. See §6.
- The Navision API URL and bearer token used by TimeEntry2026.
- The four new Navision functions installed. See §3.

## 2. Settings

Edit `scripts/azure/config.ps1`:
- subscription, region, resource group and base name
- initial administrators
- RCP e-mail domains
- the shared mailboxes
- the Navision API URL
- the PHMSA database mode
- plan sizes
- optional custom domains
- the GitHub deploy branch and the production approvers

No secrets go in this file.

Names derived for each environment (`<env>` is `test` or `prod`):

| Resource | Name |
|---|---|
| App Service | `rcportal-<env>` |
| SQL server / databases | `rcportal-<env>-sql` / `RCPortal`, `RCPortalPhmsa` |
| Storage account | `rcportal<env>files` (containers `staging`, `shared`) |
| Key Vault | `rcportal-<env>-kv` |
| Deploy identity | `rcportal-<env>-github-deploy` |
| Entra app registration | `RCPortal (<env>)` |

## 3. Navision

Install `nav/RCPPortalJobList.sql`, `nav/RCPPortalJobTaskSubService.sql`, `nav/RCPPortalJobTeam.sql` and `nav/RCPPortalContactJobs.sql` in the Navision database. `nav/README.md` has the details.

These are four new read-only functions. **Advise the Navision database owner before installing them**: no existing Navision object changes. If the API only exposes functions listed in its map, add the four functions to it.

## 4. Provision Azure

```powershell
./scripts/azure/1-provision.ps1                  # both environments
./scripts/azure/1-provision.ps1 -Environment test
```

For each environment the script:

1. **Entra app registration.** The registration is multi-organisation, because clients sign in with their own company's Microsoft account. The script sets:
   - redirect URI `https://<host>/auth/callback`
   - the Outlook add-in API `api://<host>/<client id>` with scope `access_as_user`, pre-authorised for Microsoft Office
   - the delegated Microsoft Graph permissions: User.Read, offline_access, Files.ReadWrite.All, Mail.Send and Mail.Read

   It then tries to grant admin consent. If your account cannot, an administrator grants it under *Entra admin center › App registrations › RCPortal (env) › API permissions*.
2. **Infrastructure** (`infra/main.bicep`):
   - App Service on Linux Node.js. HTTPS only, no FTP or basic-auth publishing, health check `/healthz`.
   - Azure SQL with Entra-only authentication. Serverless; test auto-pauses, production does not.
   - Storage with no account keys and no public access, blob versioning and soft delete.
   - **Defender for Storage on-upload malware scanning.**
   - Key Vault (RBAC) and the GitHub deployment identity.

   The web app's managed identity gets *Storage Blob Data Owner* on the storage account. "Owner" is needed to read the scan-result index tags. It also gets *Key Vault Secrets User*.
3. **Secrets** go into Key Vault: the session secret, the Entra client secret (valid for 2 years), the scan webhook key and the Navision bearer token, which the script asks for with hidden input. App settings reference them as `@Microsoft.KeyVault(...)`.
4. **Database access** for the web app's managed identity. `infra/grant-sql-access.sql` does the same by hand.
5. **GitHub environment.** See §6.

Run the script again at any time. Existing secrets are kept; `-RotateSecrets` replaces them.

### Shared mailbox for automated e-mail (recommended; see DESIGN §5)

1. In Exchange admin, create shared mailboxes, e.g. `portal@rcp.com` and `portal-test@rcp.com`.
2. Allow the app to send **only** as its mailbox, with Exchange Online *RBAC for Applications*. Run this in Exchange Online PowerShell once per environment:

```powershell
Connect-ExchangeOnline
$appId = '<RCPortal (prod) application (client) ID>'
$spId  = '<object ID of its enterprise application (service principal)>'
New-ServicePrincipal -AppId $appId -ObjectId $spId -DisplayName 'RCPortal (prod)'
New-ManagementScope -Name 'RCPortal prod mailbox' -RecipientRestrictionFilter "PrimarySmtpAddress -eq 'portal@rcp.com'"
New-ManagementRoleAssignment -App $spId -Role 'Application Mail.Send' -CustomResourceScope 'RCPortal prod mailbox'
Test-ServicePrincipalAuthorization -Identity $spId -Resource portal@rcp.com
```

Do **not** grant the tenant-wide Entra application permission Mail.Send: it would let the app send as anyone. Until the mailbox is set up, sign-in links and reminders fail and are logged in Admin › E-mail log.

Alternative: Azure Communication Services. Set `MAIL_PROVIDER=acs`, `ACS_ENDPOINT` (managed identity) or `ACS_CONNECTION_STRING` (Key Vault reference), and `ACS_SENDER` (a verified domain address).

## 5. Malware-scan events (optional, after the first deployment)

```powershell
./scripts/azure/3-connect-scan-events.ps1
```

This routes Defender's scan results through an Event Grid topic to `https://<host>/api/hooks/malware-scan?key=…`, so files are released within seconds. Without it, the portal polls the scan-result tags every minute.

## 6. GitHub Actions (automated deployment)

Workflow: `.github/workflows/ci-deploy.yml`.

| Where | Name | Value |
|---|---|---|
| Repository secret | `SHARED_REPO_TOKEN` | Fine-grained token with **read-only Contents** access to the CrawfishDimple repository. The build fetches the pinned PHMSA code with it. |
| Repository variable | `AZURE_DEPLOY_BRANCH` | Branch whose pushes deploy, e.g. `main`. Other branches only build and test. |
| Environment `test` / `production` secrets | `AZURE_CLIENT_ID`, `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID` | That environment's deploy identity (OIDC; no passwords) |
| Environment `test` / `production` variables | `AZURE_WEBAPP_NAME`, `AZURE_WEBAPP_HOST` | App Service name and host name |
| Environment `production` | Required reviewers | The people who approve production deployments |

`1-provision.ps1` (or `2-connect-github.ps1`) sets all of these except `SHARED_REPO_TOKEN`. Each deploy identity trusts **only its own GitHub environment**, so a workflow run cannot deploy to production without passing the production environment's approval.

Each run:
- fetches the pinned CrawfishDimple code
- runs `npm ci`
- runs `npm audit` (high and critical findings fail)
- typechecks, then runs the tests
- builds `deploy/rcportal.zip` with `scripts/package.sh`

On the deploy branch it then deploys the same zip to test, checks `/healthz`, waits for approval, and deploys to production.

## 7. Application settings

The template sets all of these settings. Change them in `config.ps1` (`$ExtraAppSettings`) and run `1-provision.ps1` again, so the template stays the source of truth.

| Setting | Meaning |
|---|---|
| `RCPORTAL_ENVIRONMENT` | `test` or `production`. Test pages show a TEST banner. |
| `BASE_URL` | Public URL |
| `AUTH_MODE` | `entra` (production refuses to start otherwise) |
| `ENTRA_CLIENT_ID`, `ENTRA_CLIENT_SECRET`, `ENTRA_TENANT_ID` | App registration; RCP's tenant |
| `ENTRA_ADDIN_AUDIENCE` | `api://<host>/<client id>` |
| `ENTRA_EXTERNAL_AUTHORITY` | `organizations` (default) or `common` to also allow personal Microsoft accounts for clients |
| `RCP_EMAIL_DOMAINS`, `BOOTSTRAP_ADMIN_EMAILS` | RCP's domains; first administrators |
| `DB_CLIENT=mssql`, `SQL_SERVER`, `SQL_DATABASE`, `SQL_AUTH=msi` | Portal database |
| `PHMSA_SQL_DATABASE` (`RCPortalPhmsa`), `PHMSA_WEEKLY_IMPORT` (true) | RCPortal's own PHMSA database and its weekly PHMSA download. RCPortal never connects to CrawfishDimple. |
| `NAV_API_URL`, `NAV_BEARER_TOKEN`, `NAV_API_MAP`, `NAV_SYNC_HOURS`, `NAV_DOMAIN_PREFIX` | Navision API (as TimeEntry2026) |
| `SHAREPOINT_MODE=graph` | SharePoint through Graph with the user's access |
| `STORAGE_KIND=azure`, `AZURE_STORAGE_ACCOUNT_URL` | Blob storage (managed identity) |
| `SCAN_MODE=defender`, `SCAN_WEBHOOK_KEY` | Malware scanning |
| `MAIL_PROVIDER`, `MAIL_SHARED_MAILBOX`, `MAIL_REPLY_TO` | Automated e-mail |
| `MAX_UPLOAD_MB` (100), `WORKSHEET_LINK_DAYS` (60), `MAGIC_LINK_MINUTES` (20), `SESSION_IDLE_MINUTES` (60), `SESSION_MAX_HOURS` (10) | Limits |
| `ADMINS_SEE_ALL_JOBS` (true) | Administrators see every job. Their access is logged. |

In production, the app **refuses to start** if a setting is insecure or missing (`productionProblems` in `server/src/config.ts`). The reason appears in the log stream.

Portal settings that administrators change in **Admin › Settings** (stored in the database):
- client data subfolder name
- one subfolder per activity
- default response days
- the e-mail footer
- listing the whole job folder

## 8. Outlook add-in

After the first deployment of each environment:

```bash
node scripts/addin-manifest.mjs test https://rcportal-test.azurewebsites.net <test client id>
node scripts/addin-manifest.mjs production https://rcportal-prod.azurewebsites.net <prod client id>
```

1. Commit the two manifests (`outlook-addin/manifest.*.xml`). The next deployment also serves them at `/addin/`.
2. Upload each manifest in the **Microsoft 365 admin center › Settings › Integrated apps › Upload custom apps**.
3. Assign the add-in to RCP staff: the test manifest to testers, the production manifest to everyone.
4. Outlook shows a **Post to job** button on read messages. The add-in signs in with Office single sign-on (no extra prompt) and saves with the user's own SharePoint access.

## 9. First sign-in and checks

1. Open the site and sign in as one of `BOOTSTRAP_ADMIN_EMAILS`.
2. Under **Admin › Status**, check the database, Navision, storage, scanning, mail, SharePoint and the PHMSA database.
3. **Admin › Navision › Sync now**: jobs appear for the users on each job's team.
4. **Admin › PHMSA data**: start the first PHMSA download into RCPortal's own PHMSA database. The weekly import then runs by itself.
5. Upload the EICAR test file (`X5O!P%@AP[4\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*`, saved as a .txt) as a client in **test**. It must be quarantined.
6. `scripts/azure/4-show-status.ps1` shows health, build and Key Vault state.

## 10. Operations

- **Logs:** `az webapp log tail -g rg-rcportal -n rcportal-prod`. Actions are in Admin › Log, e-mail in Admin › E-mail log.
- **Backups:** SQL point-in-time restore (35 days in production). Blob soft delete and versioning (30 days). SharePoint is backed up by Microsoft 365.
- **Rotating secrets:** `1-provision.ps1 -RotateSecrets -Environment prod`, then remove the old client secret from the app registration.
- **Updating the shared PHMSA code:** change the commit in `shared/crawfishdimple.json` and push. CI fetches, checks and tests it.
- **Rollback:** re-run an earlier successful workflow run's deploy jobs, or redeploy its `rcportal` artifact.

## 11. Local development

```bash
npm ci
CRAWFISHDIMPLE_DIR=../crawfishdimple npm run shared:fetch   # or SHARED_REPO_TOKEN=… npm run shared:fetch
npm run shared:build
npm run dev:server     # http://localhost:8080 – AUTH_MODE=dev, sample Navision data, local folders for SharePoint/Blob
npm run dev:client     # http://localhost:5173
npm test
```

Development mode signs in with any e-mail address:
- `pm@rcp.com` is an RCP project manager in the sample data
- `admin@rcp.com` is an administrator when listed in `BOOTSTRAP_ADMIN_EMAILS`
- client contacts are listed on Job › Contacts

See `server/.env.example`.
