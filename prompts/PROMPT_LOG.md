# Prompt log

The requests that shaped RCPortal, summarised. The full requirements text is kept in docs/DESIGN.md §3 (traceability).

1. **Client portal for RCP.** A professional services firm's client portal, modelled on law-firm practice-management and title-company portals. The request had 29 points:
   - 1–5: jobs, tasks, activities and their contents
   - 6: workflow templates
   - 7–9, 13: RCP and client access
   - 10: unique worksheet links
   - 11–12: logging and notes
   - 14: e-mail
   - 15: Navision
   - 16–17: PHMSA
   - 18: test and production
   - 19–22, 29: files, staging, scanning and SharePoint
   - 23: edit before sending
   - 24: initial operations workflow
   - 25: one codebase
   - 26: Outlook add-in
   - 27: storage
   - 28: deployment
2. Clone `mgwylie/CrawfishDimple` into the session (reference for the PHMSA code and the workflow engine).
3. Clone `mgwylie/RCPTime2026` – then: **"Ignore the RCPTime2026 repo. Use the TimeEntry2026"**. TimeEntry2026 is the reference for the Navision API (SQL TVFs, the `NAV_*` settings), Graph/SharePoint and its conventions:
   - new Navision TVFs bracket every column
   - changes to existing objects use ALTER
   - writes go only through Codeunit 50001 (RCPortal writes nothing)
4. Answers to the open questions:
   - **Sub-Service Code is the task line type.**
   - **Match RCP staff with the same logic and data as RCPTime2026.**
   - **No client access until an RCP user enables it.**
   - **RCPortal will not connect to CrawfishDimple in production.** The shared-PHMSA-database option was removed, and the admin-route filter was explained (it is about shared source code, not system-to-system calls).

Decisions taken without asking (open questions are listed in docs/DESIGN.md §8):
- **PHMSA code is shared**, not copied. A pinned CrawfishDimple commit is fetched at build time, with adapters at run time.
- **Shared mailbox through Graph** is used for automated e-mail, restricted by Exchange RBAC for Applications. Azure Communication Services is the alternative.
- **Defender for Storage malware scanning** handles virus scanning.
- **Separate test and production Azure resources** are built from one Bicep template. Production deployments need GitHub environment approval.
- **Navision access is read-only**, through four new TVFs.
