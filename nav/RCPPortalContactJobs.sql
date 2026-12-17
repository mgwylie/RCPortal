-- =============================================================================
-- RCPPortalContactJobs(@Email)
-- -----------------------------------------------------------------------------
-- RCPortal: the jobs whose contact list (Table 50016 Opportunity Secondary
-- Contacts of the job's opportunity, not "Opportunity Only" rows – the same
-- list as RCPTime2026OpportunityContacts(*, JobNo)) has a contact with this
-- e-mail address. Used when a client signs in (Microsoft or e-mailed link):
-- the portal still requires an RCP user to have enabled that contact's portal
-- access on the job. Read only.
-- Rows: JobNo, ContactNo.
--
-- New object (CREATE); changes no Navision object. Called by the portal as:
--   /sql/dbo.RCPPortalContactJobs?params=<email>
-- =============================================================================
CREATE FUNCTION [dbo].[RCPPortalContactJobs]
(
    @Email nvarchar(80)
)
RETURNS TABLE
AS
RETURN
(
    SELECT DISTINCT
        j.[No_]           AS [JobNo],
        sc.[Contact No_]  AS [ContactNo]
    FROM [dbo].[Contact] c
    JOIN [dbo].[RCP$Opportunity Secondary Contacts] sc ON sc.[Contact No_] = c.[No_] AND sc.[Opportunity Only] = 0
    JOIN [dbo].[RCP$Job] j ON j.[Opportunity No_] = sc.[Opportunity No_] AND j.[Opportunity No_] <> ''
    WHERE @Email <> '' AND LOWER(LTRIM(RTRIM(c.[E-Mail]))) = LOWER(LTRIM(RTRIM(@Email)))
      AND j.[Template Job] = 0
)
