-- =============================================================================
-- RCPPortalJobList()
-- -----------------------------------------------------------------------------
-- RCPortal: every non-template job ([RCP$Job]) with what the portal shows and
-- groups by – read only. Rows: JobNo, Description, Status (0 Planning, 1 Quote,
-- 2 Open, 3 Completed), IsActive (Status <> Completed and not Blocked),
-- BillToCustomerNo, CustomerName, CorporationNo, CorporationName (the job's
-- "parent customer": the same rule as RCPTime2026JobCard – the bill-to
-- customer's contact company, else the opportunity's company, then that
-- company's corporation), OpportunityNo, JobFolder (the job's SharePoint folder
-- URL – client data is saved to JobFolder\<Client data subfolder>).
--
-- New object (CREATE); changes no Navision object. Called by the portal as:
--   /sql/dbo.RCPPortalJobList
-- =============================================================================
CREATE FUNCTION [dbo].[RCPPortalJobList]()
RETURNS TABLE
AS
RETURN
(
    SELECT
        j.[No_]                                   AS [JobNo],
        j.[Description]                           AS [Description],
        j.[Status]                                AS [Status],
        CASE WHEN j.[Status] = 3 OR j.[Blocked] <> 0 THEN 0 ELSE 1 END AS [IsActive],
        j.[Bill-to Customer No_]                  AS [BillToCustomerNo],
        ISNULL(cu.[Name], j.[Bill-to Name])       AS [CustomerName],
        ISNULL(jk.[No_], '')                      AS [CorporationNo],
        ISNULL(jk.[Name], '')                     AS [CorporationName],
        j.[Opportunity No_]                       AS [OpportunityNo],
        j.[Job Folder]                            AS [JobFolder]
    FROM [dbo].[RCP$Job] j
    LEFT JOIN [dbo].[Customer] cu ON cu.[No_] = j.[Bill-to Customer No_] AND j.[Bill-to Customer No_] <> ''
    LEFT JOIN [dbo].[RCP$Opportunity] o ON o.[No_] = j.[Opportunity No_] AND j.[Opportunity No_] <> ''
    OUTER APPLY (SELECT TOP 1 lc.[No_], lc.[Type], lc.[Company No_]
                 FROM [dbo].[Contact Business Relation] b
                 JOIN [dbo].[Contact] lc ON lc.[No_] = b.[Contact No_]
                 WHERE b.[Link to Table] = 1 AND b.[No_] = j.[Bill-to Customer No_] AND j.[Bill-to Customer No_] <> ''
                 ORDER BY CASE WHEN lc.[Type] = 1 THEN 1 ELSE 0 END, lc.[No_]) bl
    LEFT JOIN [dbo].[Contact] jc ON jc.[No_] = COALESCE(
        NULLIF(CASE WHEN bl.[Type] = 1 THEN bl.[Company No_] ELSE bl.[No_] END, ''),
        NULLIF(CASE WHEN o.[Contacts Company No_] IN ('', 'MULTIPLE') THEN o.[Contact Company No_]
                    ELSE o.[Contacts Company No_] END, ''))
    LEFT JOIN [dbo].[Contact] jk ON jk.[No_] = CASE WHEN jc.[Type] = 2 THEN jc.[No_] ELSE jc.[Corporation No_] END
                                AND jk.[Type] = 2
    WHERE j.[Template Job] = 0
)
