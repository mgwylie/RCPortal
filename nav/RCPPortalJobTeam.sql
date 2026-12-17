-- =============================================================================
-- RCPPortalJobTeam()
-- -----------------------------------------------------------------------------
-- RCPortal: the RCP people who may work on each job in the portal – read only.
-- One row per job and person and role:
--   Executive, Director, ProjectManager – the job's [Executive], [Director] and
--                    [Project Manager] resources ([RCP$Job]),
--   OpportunityTeam – the Opportunity Team ([RCP$Opportunity Team]) of the
--                    opportunity the job was created from ([Opportunity No_]).
-- Rows: JobNo, ResourceNo, Role, ResourceName, UserID (the resource's Windows
-- user, DOMAIN\name – the portal matches it to the Microsoft sign-in the same
-- way RCPTime2026 does).
--
-- New object (CREATE); changes no Navision object. Called by the portal as:
--   /sql/dbo.RCPPortalJobTeam
-- =============================================================================
CREATE FUNCTION [dbo].[RCPPortalJobTeam]()
RETURNS TABLE
AS
RETURN
(
    SELECT t.[JobNo], t.[ResourceNo], t.[Role],
           ISNULL(r.[Name], '')    AS [ResourceName],
           ISNULL(r.[User ID], '') AS [UserID]
    FROM (
        SELECT j.[No_] AS [JobNo], j.[Executive] AS [ResourceNo], 'Executive' AS [Role]
        FROM [dbo].[RCP$Job] j WHERE j.[Executive] <> '' AND j.[Template Job] = 0
        UNION
        SELECT j.[No_], j.[Director], 'Director'
        FROM [dbo].[RCP$Job] j WHERE j.[Director] <> '' AND j.[Template Job] = 0
        UNION
        SELECT j.[No_], j.[Project Manager], 'ProjectManager'
        FROM [dbo].[RCP$Job] j WHERE j.[Project Manager] <> '' AND j.[Template Job] = 0
        UNION
        SELECT j.[No_], tm.[ResourceNo], 'OpportunityTeam'
        FROM [dbo].[RCP$Job] j
        JOIN [dbo].[RCP$Opportunity Team] tm ON tm.[OpportunityNo] = j.[Opportunity No_]
        WHERE j.[Opportunity No_] <> '' AND tm.[ResourceNo] <> '' AND j.[Template Job] = 0
    ) t
    LEFT JOIN [dbo].[RCP$Resource] r ON r.[No_] = t.[ResourceNo]
)
