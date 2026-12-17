-- =============================================================================
-- RCPPortalJobTaskSubService()
-- -----------------------------------------------------------------------------
-- RCPortal: the "task line type" of every job task line – its Sub-Service Code
-- ([RCP$Job Task].[Sub-Service Code], Job Task field 50008, SUBSERV dimension)
-- and the sub-service's name – read only. Workflow templates are offered for
-- task lines of the sub-services they are attached to. The task list itself
-- still comes from RCPTimeJobTaskList (the same pull as RCPTime2026); the portal
-- joins the two on JobNo + JobTaskNo.
-- Rows: JobNo, JobTaskNo, SubServiceCode, SubServiceName (blank when the task
-- line has no sub-service).
--
-- New object (CREATE); changes no Navision object. Called by the portal as:
--   /sql/dbo.RCPPortalJobTaskSubService
-- =============================================================================
CREATE FUNCTION [dbo].[RCPPortalJobTaskSubService]()
RETURNS TABLE
AS
RETURN
(
    SELECT
        jt.[Job No_]                AS [JobNo],
        jt.[Job Task No_]           AS [JobTaskNo],
        jt.[Sub-Service Code]       AS [SubServiceCode],
        ISNULL(ssv.[Name], '')      AS [SubServiceName]
    FROM [dbo].[RCP$Job Task] jt
    JOIN [dbo].[RCP$Job] j ON j.[No_] = jt.[Job No_] AND j.[Template Job] = 0
    LEFT JOIN [dbo].[Dimension Value] ssv ON jt.[Sub-Service Code] <> ''
                                          AND ssv.[Dimension Code] = 'SUBSERV'
                                          AND ssv.[Code] = jt.[Sub-Service Code]
    WHERE jt.[Job Task Type] = 0
)
