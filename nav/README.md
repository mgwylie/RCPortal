# Navision objects used by RCPortal

RCPortal only **reads** from Navision, through the Navision API's `/sql/` endpoint. This is the same API, with the same settings, that TimeEntry2026 (RCPTime) uses. It writes nothing to Navision and changes no Navision table, page, codeunit or report.

| Function | Status | Purpose |
|---|---|---|
| `RCPPortalJobList()` | **new** (this folder) | Jobs, with customer, corporation (the "parent customer"), opportunity and SharePoint job folder |
| `RCPPortalJobTaskSubService()` | **new** (this folder) | Each task line's Sub-Service Code and name – the "task line type" workflows are offered for |
| `RCPPortalJobTeam()` | **new** (this folder) | Executive, Director, Project Manager and the opportunity's Opportunity Team for each job (RCP access) |
| `RCPPortalContactJobs(@Email)` | **new** (this folder) | The jobs on whose contact list a client's e-mail address appears |
| `RCPTimeJobTaskList()` | existing (TimeEntry2026) | Job tasks, pulled the same way as RCPTime |
| `RCPTime2026OpportunityContacts(@OppNo, @JobNo)` | existing (TimeEntry2026) | The job's contact list |
| Resources page (`User_ID`, `No` filters) | existing | Matches an RCP user's sign-in to a resource, exactly as RCPTime2026 |

## Installing

1. **Advise the owner of the Navision database before installing.** These are four new table-valued functions in `dbo`, and no existing object changes.
2. Run each `.sql` file once in the Navision SQL database as written. They use `CREATE`.
3. Later changes use `ALTER FUNCTION`, following TimeEntry2026's convention, and every column name stays bracketed.
4. If the API only exposes functions listed in its map (`NAV_API_MAP`), add the four new functions there.

RCP staff are matched as in RCPTime2026 (`navPermissions.fetchResourceInfo`): the Resource whose User ID is `RCPINC\<e-mail name>`, else the resource already linked to the person. Job access is then by resource number. `RCPPortalJobTeam` also returns each resource's `[User ID]`; RCPTime's `navEmailOf` rule turns it into an address for reminders to team members who have not signed in yet.
