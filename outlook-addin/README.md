# RCPortal Outlook add-in

A separate add-in from RCPTime's toolbar (requirement 26). The task pane is part of the RCPortal client build and is
served by the RCPortal App Service at `/addin/taskpane.html` – there is nothing to host separately.

Generate the manifest for each environment (after the App Services exist):

```bash
node scripts/addin-manifest.mjs test https://<test-host> <entra-client-id>
node scripts/addin-manifest.mjs production https://<production-host> <entra-client-id>
```

Then upload `manifest.test.xml` / `manifest.production.xml` in the Microsoft 365 admin center (Settings → Integrated
apps → Upload custom apps) for the RCP users who should have it. Full steps: docs/DEPLOYMENT.md §8.

Local testing without Office: open `http://localhost:8080/addin/taskpane.html?dev=pm@rcp.com` with `AUTH_MODE=dev`
(the task pane then uses a development token; posting needs an e-mail open in Outlook).
