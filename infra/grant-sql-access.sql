-- Grants an RCPortal web app's managed identity access to its databases.
-- scripts/azure/1-provision.ps1 runs this automatically. Use this file only if that step could not run:
-- Azure portal › SQL database › Query editor › sign in with your Microsoft (Entra) account.
-- Run it in the RCPortal database AND (PHMSA_DB_MODE=owned) in the RCPortalPhmsa database.
--
-- Replace the two placeholders (1-provision.ps1 prints both values):
--   <web-app-name>      the App Service name, e.g. rcportal-test or rcportal-prod
--   <web-app-object-id> the web app's managed identity object (principal) id:
--                       Azure portal › App Service › Identity › System assigned › Object (principal) ID
-- WITH OBJECT_ID avoids having to give the SQL server the Entra "Directory Readers" role.
IF NOT EXISTS (SELECT 1 FROM sys.database_principals WHERE name = N'<web-app-name>')
    CREATE USER [<web-app-name>] FROM EXTERNAL PROVIDER WITH OBJECT_ID = '<web-app-object-id>';
ALTER ROLE db_datareader ADD MEMBER [<web-app-name>];
ALTER ROLE db_datawriter ADD MEMBER [<web-app-name>];
ALTER ROLE db_ddladmin  ADD MEMBER [<web-app-name>];  -- the app creates/upgrades its own tables at start-up

-- PHMSA_DB_MODE=shared (CrawfishDimple's database holds the PHMSA data): run in CrawfishDimple's database instead,
-- without db_ddladmin – CrawfishDimple owns that schema and the weekly import (RCPortal writes only explorer queries/users).
--   CREATE USER [<web-app-name>] FROM EXTERNAL PROVIDER WITH OBJECT_ID = '<web-app-object-id>';
--   ALTER ROLE db_datareader ADD MEMBER [<web-app-name>];
--   ALTER ROLE db_datawriter ADD MEMBER [<web-app-name>];
