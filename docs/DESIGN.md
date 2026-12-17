# RCPortal – design

RCPortal is RCP's client portal. RCP staff and their clients share files, tasks and information gathering on the
jobs RCP does for them. It is modelled on law-firm practice-management portals (matter → tasks → activities, secure
document exchange, client intake questionnaires, reminders, an audited activity history) and title-company closing
portals (one link per request, staged uploads that staff approve, the status always visible to the client).

## 1. Building blocks

| | |
|---|---|
| Web app | Node.js (TypeScript, Express) API + React single-page app, one Azure App Service per environment (test, production) |
| Portal data | Azure SQL `RCPortal`, managed-identity connection (`SQL_AUTH=msi`), migrated by the app at start-up |
| PHMSA data | RCPortal's own Azure SQL database `RCPortalPhmsa` (CrawfishDimple's PHMSA schema), filled by RCPortal's own weekly PHMSA download. **RCPortal never connects to CrawfishDimple** – the two share source code only (§6) |
| Files | SharePoint – the job's folder from Navision, subfolder *Client data subfolder name*, through Microsoft Graph with the **RCP user's own** access |
| Temporary files | Azure Blob Storage: `staging` (client uploads awaiting scan and approval), `shared` (read-only versions given to clients) |
| Malware scanning | Microsoft Defender for Storage, on-upload malware scanning |
| Jobs, tasks, team, contacts | Navision (authoritative) through the Navision API's SQL table-valued functions – the same API and settings as TimeEntry2026 |
| E-mail | As the RCP user: Microsoft Graph `/me/sendMail`. Automated: a shared mailbox through Graph (recommended) or Azure Communication Services |
| Outlook | A separate Outlook add-in (task pane served by the same App Service) |

### Data held by RCPortal and data it does not hold

Navision is authoritative for jobs, tasks, the job team and contacts. RCPortal keeps a **read-only cache** of
jobs, tasks and team (`nav_jobs`, `nav_job_tasks`, `nav_job_team`). The cache is refreshed every 15 minutes and on
demand (Admin › Navision), and is used to check access quickly and to list jobs. Nothing in it is edited in the
portal. Contacts are read live from the job's contact list.

RCPortal stores only what Navision does not have:
- activities, worksheets and answers, links
- portal access per contact
- file *references* (SharePoint item IDs), the action log, notifications and settings

Files stay in SharePoint. Attaching a file to an activity stores a link to it, not a copy (requirement 22).

## 2. Concepts

```
Parent customer (Navision corporation)
 └─ Job (Navision)                    ← RCP team: Executive, Director, PM + Opportunity Team (Navision)
     ├─ Job task (Navision)           ← "task line type" = the task line's Sub-Service Code (Job Task field 50008)
     │   └─ Activity                  ← worksheet | client files | review | changes | deliverable | prior versions | links | logged action | note | request
     └─ Activity (job-wide)           ← also: one activity on several jobs of the same parent customer
```

An activity contains:
- files, in five roles: client file, sent for review, change, deliverable, prior version
- a worksheet (questions and data requests)
- links to activities or deliverables of prior jobs
- logged actions such as e-mails, and notes
- a history

`RCP only` activities and items are never shown to clients. Draft worksheets are never shown to clients.

### 2a. Who is who

- **RCP staff:** signed in with RCP's Microsoft tenant and an RCP e-mail domain, and linked to their Navision Resource with RCPTime2026's rule (§8, decision 2). They see a job when their resource is its Executive, Director or Project Manager, or is on the Opportunity Team of the job's opportunity.
- **Clients:** on the job's Navision contact list **and** turned on by an RCP user.

## 3. Requirement traceability

| # | Requirement | Where |
|---|---|---|
| 1 | Separate app using RCPTime connections and CrawfishDimple functions | Navision client `server/src/nav` (TimeEntry2026's API and settings), Graph/SharePoint as TimeEntry2026; CrawfishDimple PHMSA code shared (§6) |
| 2 | Files, tasks, information gathering shared RCP ↔ client | Activities, worksheets, shared files, staged uploads |
| 3–4 | Jobs → tasks → activities; activity general to job or to several jobs of one parent customer | `activities`, `activity_jobs` (same corporation enforced) |
| 5 | Activity contents | `activity_files.role`, `worksheets`, `activity_links`, `activity_log` (logged actions, e-mails), Outlook posts |
| 6 | Workflow templates: several types, outputs, task line types, ticklers, PHMSA mapping, AI guide, XML | `server/src/workflows` – definition, engine (CrawfishDimple's JSONata/Handlebars/renderers), `xml.ts`, `aiGuide.ts`; ticklers `server/src/services/ticklers.ts` |
| 7 | RCP access from Navision job team / Opportunity Team | `RCPPortalJobTeam` TVF → `nav_job_team`, matched on the Navision resource number; the signed-in person's resource is found exactly as RCPTime2026 does (§2a); `server/src/access.ts` |
| 8 | RCP user who is also a contact: client mode and RCP mode | View switch in the header; `req.user.mode` |
| 9 | Microsoft SSO or e-mailed one-time link; RCP turns contact access on/off | `auth/routes.ts`; Job › Client contacts. A contact has **no access until an RCP user turns it on** (fixed rule, not a setting) |
| 10 | Worksheet by unique link, only that worksheet, until submitted | `worksheet_links`; `/w/:token` (410 after submission/revocation) |
| 11 | All actions logged | `activity_log` + `server/src/log.ts`; Admin › Log |
| 12 | RCP notes | Activity type `note`, notes on any activity |
| 13 | RCP-only activities | `activities.rcp_only` |
| 14 | E-mail as the current user (O365); shared mailbox vs Azure e-mail | `server/src/services/mail.ts`; recommendation §5 |
| 15 | Jobs and tasks from Navision as RCPTime | `RCPPortalJobList`, `RCPTimeJobTaskList` |
| 16 | PHMSA tab with CrawfishDimple's functions | PHMSA menu: operator search → filings drill-down (CrawfishDimple's page), explorer, admin downloads/imports |
| 17 | Jobs tied to PHMSA operator IDs get a PHMSA tab | Job › PHMSA (`job_operator_ids`); clients see their own operators' filings |
| 18 | Test and production; same Navision settings | Two App Services, one template (`infra/main.bicep`), `RCPORTAL_ENVIRONMENT`; TEST banner |
| 19 | Staging on Blob, virus scan, RCP approval; Outlook files direct; attach/unattach/move/copy/link | `staged_uploads`, Defender for Storage; Job › Uploads; Attach modal |
| 20 | Saved to job folder\\subfolder, user credentials, created if missing, SharePoint | `server/src/graph/sharepoint.ts` (`ensureFolder`, delegated token) |
| 21 | Other job-folder files shown as unattached | Job › Files |
| 22 | Attaching saves a link; file stays in SharePoint | `activity_files` → `job_files` (drive item id) |
| 23 | Edit a worksheet before sending | Worksheet › Edit questions (per-worksheet copy of the definition) |
| 24 | Initial workflow interviewing operations users | Seeded workflow *RCPortal requirements – operations interview* (`workflows/seed.ts`) |
| 25 | One repo, no significant repeated code; PHMSA one codebase with CrawfishDimple | §6 |
| 26 | Separate Outlook toolbar | `outlook-addin/`, `client/addin/`, `routes/outlook.ts` |
| 27 | Azure SQL (MSI), SharePoint, Blob temporary; Navision not duplicated | §1 |
| 28 | Deployment instructions; automated deployment | `docs/DEPLOYMENT.md`, `scripts/azure`, `.github/workflows/ci-deploy.yml` |
| 29 | Clients have no SharePoint access; shared files staged read-only and versioned; client changes are a new version | `shared_files` (blob in `shared`, version numbers, withdraw); changed file → staged → approved as next version |

## 4. Files: how a file moves

**Client upload** (from a worksheet, an activity or a unique link):
1. The file is stored in Blob `staging`. Defender scans it on upload, and the result is written to the blob's index tags.
2. The portal picks the result up from the Event Grid webhook within seconds, or from tag polling within a minute.
3. If the file is infected, it is quarantined: never downloadable, and RCP is alerted.
4. If it is clean, an RCP user reviews it under Job › Uploads.
5. Approved: saved to SharePoint (job folder\\*Client data subfolder*\\activity folder) **with the approving user's own Microsoft access**, then linked to the activity.
6. Rejected: the client sees the reason.

**Sharing with a client:**
1. An RCP user picks a SharePoint file.
2. The portal reads it with that user's access and writes a read-only copy to Blob `shared` as version *n*.
3. The client downloads that copy only. Clients never get SharePoint access.
4. A changed file the client sends back goes through staging, and on approval becomes version *n+1*.

**Outlook add-in:** the RCP user's own token saves the e-mail (.eml) and/or its attachments straight into the job
folder; no staging is needed because the file comes from RCP. The user then:
- attaches the file to an activity, a new activity, or leaves it unattached
- can mark the activity completed

**Attach, move, copy:**
- attaching stores a link only
- *move* and *copy* also move or copy the SharePoint file, for example into the activity's folder
- detaching leaves the file in SharePoint, where it shows as unattached

## 5. Recommendations

### E-mail for automated messages – **shared mailbox through Microsoft Graph** (recommended) vs Azure Communication Services

| | Shared mailbox (`MAIL_PROVIDER=graph-mailbox`) | Azure Communication Services (`acs`) |
|---|---|---|
| Sender | `portal@rcp.com` – RCP's own domain, already SPF/DKIM/DMARC-aligned | Azure-managed domain, or a custom domain you verify in ACS (DNS records) |
| Replies | Land in a mailbox RCP staff can read | No inbox; set `MAIL_REPLY_TO` |
| Sent items | Kept in the mailbox (audit) | Logs only |
| Licence | Shared mailboxes need no licence (under 50 GB) | Pay per e-mail, plus a resource to manage |
| Security | App permission **restricted to the one mailbox** with Exchange *RBAC for Applications* | Connection string or managed identity |
| Volume | Exchange Online sending limits (10,000 recipients/day) – ample for reminders | High volume |

Use the shared mailbox. Use ACS only if automated volume would exceed Exchange limits.

E-mail an RCP user sends from the portal goes through Graph `/me/sendMail` **as that user**, so it appears in their
Sent Items. Either way, every e-mail is also logged on the activity (`email_log`).

### Virus scanning – **Microsoft Defender for Storage, on-upload malware scanning**

- It is native to Azure Storage, scans each blob as it lands (Microsoft Defender Antivirus engine), and writes the
  result to blob index tags plus an Event Grid event.
- No files leave Azure, and there are no scanning VMs or third-party APIs.
- Cost: the Defender for Storage plan per storage account plus a per-GB scanning charge. Capped by `capGBPerMonth`.
- Alternatives considered:
  - ClamAV in a container: self-managed, and a weaker engine.
  - Third-party scanning APIs: files leave the tenant.

### CrawfishDimple

See §6: a small change in CrawfishDimple's repository would let RCPortal drop the path filter on CrawfishDimple's admin router.

## 6. PHMSA: one codebase with CrawfishDimple

RCPortal does **not copy** CrawfishDimple's PHMSA code:
- `shared/crawfishdimple.json` pins a CrawfishDimple commit.
- `npm run shared:fetch` checks out the listed paths, using `SHARED_REPO_TOKEN` in CI or `CRAWFISHDIMPLE_DIR` locally.
- `shared:build` transpiles them.

At run time, a module-resolution hook (`server/src/phmsa/cdLoader.mjs`) gives CrawfishDimple's code RCPortal's
config, authentication middleware and audit log (`server/src/phmsa/adapters`). The rest of CrawfishDimple's code
runs unchanged.

Server:
- CrawfishDimple's admin router (its code, running inside RCPortal against RCPortal's own database) is mounted for RCPortal administrators. That one router holds both CrawfishDimple's PHMSA download/import endpoints and CrawfishDimple's own administration (its users, operators, assessment workflows), so RCPortal lets only the `/phmsa/…` paths through (`server/src/routes/phmsa.ts`). This is purely about which parts of the shared source code RCPortal exposes – no request ever goes to CrawfishDimple.
- Its data explorer router is mounted for RCP users.
- RCPortal's own routes for filings scoped to a job's operator IDs call CrawfishDimple's functions: report PDFs, incident lists, annual report sections, advisories.

Client:
- The `@cd` alias imports CrawfishDimple's React pages (filings drill-down, explorer, admin PHMSA) and its UI kit and styles. The help articles are reused too.

**Updating:** change the commit in `shared/crawfishdimple.json`, then run fetch and build. `npm run shared:check`
fails the build if a function RCPortal uses has disappeared.

**Recommended (a code change in CrawfishDimple's repository, for its owner – nothing to do with deployed systems):**
- Export the PHMSA routes as their own router (today they sit inside the admin router).
- Export an "operator-scoped filings" router.

RCPortal could then mount both directly and drop its path filter and glue routes.

**Runtime independence.** In every environment RCPortal and CrawfishDimple are separate systems that never talk to each other: separate App Services, databases (RCPortal's `RCPortalPhmsa` is filled by RCPortal's own weekly download from PHMSA), storage and sign-in. The only link is at **build time**: the GitHub Actions build checks out the pinned CrawfishDimple commit with the read-only `SHARED_REPO_TOKEN`, and the code is compiled into RCPortal's deployment package.

## 7. Workflows

A workflow template is deliberately simpler than CrawfishDimple's flow charts:
- **Content:** sections of items (text, numbers, dates, choices, yes/no, files, tables, info).
- **Logic:** optional `visibleIf` conditions, using JSONata (CrawfishDimple's expression language).
- **Data:** optional PHMSA field mapping (prefill or reference value from the operator's latest filing), reminders, and outputs (Word, PDF, Excel, data).
- **Attachment:** a template is attached to one or more task line types – **Sub-Service Codes** – and the portal suggests it for task lines with that sub-service.
- **Lifecycle:** templates are versioned (draft → published), and a worksheet keeps the version it was made from. RCP users can edit a worksheet's own copy before sending.
- **Smart export:** *AI guide* is a Markdown brief that lets an AI assistant draft a template in the exact schema. Templates import and export as XML.

## 8. Decisions and open questions

Decided:
1. **Task line type = the task line's Sub-Service Code** (Navision Job Task field 50008, SUBSERV dimension), read by the new `RCPPortalJobTaskSubService` TVF and joined to RCPTime's task list.
2. **RCP staff are matched as RCPTime2026 does** (`navPermissions.fetchResourceInfo`): the Navision Resource whose User ID is `RCPINC\<e-mail name>`; when there is none, the resource already linked to the person. An administrator can link it (Admin › Users › Navision resource) for someone whose sign-in address is not their Navision User ID – RCPTime's `Users.ResourceNo`. Job access is then by resource number, as in RCPTime.
3. **No client access until an RCP user turns it on** for that contact on that job.
4. **RCPortal does not connect to CrawfishDimple** in any environment; it shares source code at build time only (§6).

Open:
1. **CrawfishDimple change (§6):** agree with CrawfishDimple's owner to export the PHMSA routes as their own router.
2. **Shared mailbox:** which address, and who applies the Exchange RBAC for Applications scope (DEPLOYMENT §4).
