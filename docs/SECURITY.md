# RCPortal – security

## Identity and access

- **RCP users** sign in with Microsoft Entra ID (RCP's tenant, an RCP e-mail domain). They see a job only when they hold a role on it:
  - Navision's job team: Executive, Director or Project Manager
  - the Opportunity Team of the opportunity the job was created from

  Administrators can see every job, and that access is logged (`ADMINS_SEE_ALL_JOBS`).
- **Clients** sign in with their own company's Microsoft account or with a one-time e-mailed link (20 minutes, single use). A client sees a job only when **both** of these hold:
  - they are on its Navision contact list
  - an RCP user has turned their portal access on (it is off until then)

  Clients never see:
  - RCP-only activities or RCP-only worksheet items
  - draft worksheets
  - notes
  - SharePoint
- **Worksheet links** open one worksheet only. They expire when it is submitted, when they are revoked, or after `WORKSHEET_LINK_DAYS`. The token is 256-bit random and stored only as a SHA-256 hash.
- **Outlook add-in:** the Office SSO token's audience and tenant are verified (RCP's tenant only). It is exchanged on-behalf-of for Graph access, so the add-in acts with the user's own rights.
- **CrawfishDimple PHMSA routes** run behind RCPortal's sign-in. Administrative PHMSA functions require an RCPortal administrator, and only CrawfishDimple's PHMSA endpoints are exposed (its own administration endpoints, part of the same shared code, are filtered out). RCPortal has no connection to the CrawfishDimple application or its database. Operator-scoped filings are limited to operator IDs linked to a job the user can see.

## Files

- Client uploads go to a private Blob container and are **malware-scanned** (Defender for Storage) before anyone can download them. Infected files are quarantined and RCP is alerted. Clean files are posted to SharePoint only after an **RCP user approves** them.
- Size limit `MAX_UPLOAD_MB`. File names are sanitised. Downloads use `Content-Disposition: attachment` and `X-Content-Type-Options: nosniff`.
- Clients have **no SharePoint permissions**. Files shared with them are read-only, versioned copies in a private container, served by the app after an access check, and can be withdrawn.
- SharePoint reads and writes use the **signed-in RCP user's own delegated token**. The app has no tenant-wide SharePoint access.

## Platform

- Managed identities for SQL, Storage and Key Vault. There are no database passwords or storage keys (shared-key access is disabled on the storage account).
- Secrets live in Key Vault and are referenced from App Service settings.
- Deployments use GitHub OIDC with one identity per environment. Production is gated by required reviewers.
- HTTPS only, TLS 1.2+. FTP and basic-auth publishing are disabled.
- Production refuses to start with insecure settings.

## Web application

- **Sessions:** server-side session store (SQL). `__Host-` cookie: HttpOnly, Secure, SameSite=Lax. Sessions have an idle timeout and an absolute lifetime.
- **CSRF:** a custom request header is required on every state-changing API request.
- **Rate limits:**
  - sign-in: 30/min
  - public worksheet links: 120/min
  - API: 1200/min per client
- **Content Security Policy:** `default-src 'self'`, `frame-ancestors 'self'`. The add-in pages may be framed only by Office hosts.
- **Markdown** from worksheets and help is sanitised (DOMPurify). Worksheet expressions run in JSONata, which cannot reach the host.
- **Audit log:** every action, including views of jobs by administrators and denied access attempts, goes to `activity_log` (Admin › Log).
- **E-mail:** automated e-mail can send only as the shared mailbox (Exchange RBAC for Applications). User e-mail goes out as the user.

## Reporting

Report suspected vulnerabilities to RCP IT, not in public GitHub issues.
