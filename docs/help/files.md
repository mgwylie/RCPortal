---
title: Files – SharePoint, approvals and sharing
order: 12
audience: rcp
---
# Files

All job files live in **SharePoint**, in the job's folder from Navision. Portal files go in the subfolder set by your administrator (*Client data subfolder name*), and the folder is created when it is first needed. The portal reads and saves files **with your own Microsoft access**. Clients have no SharePoint access.

## Job › Files

This tab lists the job's SharePoint files.
- **Unattached** files (not linked to any activity) include files saved straight into the job folder outside the portal.
- **Attach…** links a file to an activity. Attaching only stores a link; the file stays where it is in SharePoint. *Move* or *Copy* also moves or copies the SharePoint file into the activity's folder.
- **Detach** removes the link but keeps the file.

## Uploads to approve

Files from clients are held in temporary storage and **scanned for viruses**. A clean file waits on *Uploads to approve*:
- **Approve** saves it to SharePoint with your access and links it to the activity. A changed file from the client becomes the next version of the file it replaces.
- **Reject** with a reason, which the client sees.

Files that fail the virus scan are quarantined and can never be downloaded.

## Sharing files with the client

**Share with client** makes a read-only copy of a SharePoint file that the client can download, numbered as a version. Sharing again after the file changes creates the next version. You can withdraw a shared version at any time.
