---
title: Administration
order: 60
audience: admin
---
# Administration

| Page | |
|---|---|
| **Status** | Database, Navision, storage, malware scanning, e-mail, SharePoint and PHMSA database checks; environment and build |
| **Settings** | See below |
| **Users** | Everyone who has signed in. RCP staff are linked to their Navision resource at sign-in, as in RCPTime (User ID `RCPINC\\name`); enter the resource no. for someone whose sign-in address is not their Navision User ID. Grant or remove administrator rights, deactivate users, and **Emulate** a user to see what they see (every emulated action is logged under your name) |
| **Navision** | Sync history; *Refresh from Navision now* |
| **Log** | Every action, including denied access attempts and administrator views of jobs |
| **E-mail log** | Every e-mail sent or failed |

Buttons on these pages:
- *Run reminders now* and *Check scan results now* run the background jobs immediately.
- **PHMSA data** has the PHMSA downloads and imports.

## Settings

| Setting | Meaning |
|---|---|
| Client data subfolder name | Subfolder of each job's SharePoint folder for portal files. Test uses a different default, so test files are easy to tell apart. |
| One subfolder per activity | Files of each activity go in their own subfolder |
| Default days to respond | Used when a workflow does not set it |
| Automated e-mail footer | Added to reminders and sign-in e-mails |
| List the whole job folder | Show all job-folder files as unattached, not only the client data subfolder |
