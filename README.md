# RCPortal

RCP's client portal. RCP staff and clients share files, tasks and information gathering on RCP jobs.

- **Jobs and tasks** come from Navision.
- **Activities** sit on a task, on the whole job, or on several jobs of the same parent customer. They hold:
  - worksheets (questions and data requests)
  - client files, files sent for review, changes, final deliverables and prior versions
  - links to prior jobs
  - logged e-mails and notes
- **Workflow templates** cover worksheets and requests. They support reminders, Word/PDF/Excel outputs and PHMSA field mapping, with XML import/export and an AI drafting guide.
- **Client files** are staged in Azure Blob Storage, malware-scanned and approved by RCP before they reach the job's SharePoint folder. Files shared with clients are read-only, versioned copies.
- **PHMSA:** operator search, filings, incidents, data explorer and imports. This is CrawfishDimple's code, shared rather than copied.
- **Outlook add-in:** posts e-mails and attachments to a job.

| Document | |
|---|---|
| [docs/DESIGN.md](docs/DESIGN.md) | Architecture, requirement traceability, recommendations (e-mail, scanning), open questions |
| [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) | Azure provisioning, GitHub Actions, settings, Outlook add-in, operations, local development |
| [docs/SECURITY.md](docs/SECURITY.md) | Access model and controls |
| [docs/help](docs/help) | User help (shown in the app) |
| [nav/README.md](nav/README.md) | Navision functions (read only) |

## Layout

```
server/            API (Node.js, TypeScript, Express) – tests in server/test
client/            React app (Vite); client/addin = Outlook task pane
shared/            crawfishdimple.json – the pinned CrawfishDimple commit whose PHMSA code RCPortal uses
infra/             Azure template (Bicep), SQL grant
scripts/           shared.mjs (fetch/build/check shared code), package.sh, addin-manifest.mjs, azure/*.ps1
nav/               Navision table-valued functions
outlook-addin/     add-in manifests (generated per environment)
.github/workflows/ build, test, deploy to test, approve, deploy to production
```

## Quick start (development)

```bash
npm ci
CRAWFISHDIMPLE_DIR=../crawfishdimple npm run shared:fetch && npm run shared:build
npm run dev:server   # :8080, sample data, sign in with any e-mail (pm@rcp.com, admin@rcp.com)
npm run dev:client   # :5173
npm test
```
