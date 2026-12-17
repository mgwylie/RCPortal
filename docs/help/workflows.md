---
title: Workflow templates
order: 20
audience: rcp
---
# Workflow templates

A workflow template defines a request you send repeatedly, such as an annual report data request, a document list or a draft review. It has:
- **Questions:** sections of items. An item can be text, a number, currency, a date, a choice, yes/no, a file request, a table, or information text. Items can be **required**, **RCP only**, or shown only when a condition is true (`visibleIf`).
- **Settings:**
  - which **sub-services** (task line types – the task line's Sub-Service Code in Navision) the template is suggested for
  - days to respond
  - reminders: clients every *N* days up to *M* times; RCP alerts after *N* days
- **Outputs:** Word, PDF, Excel or data tables made from the answers when the worksheet is approved, optionally saved to the job folder.
- **PHMSA mapping:** an item or table column can be linked to a PHMSA report field. The answer can then start with the operator's latest filed value (*prefill*), or show it alongside (*reference*).

Several workflows can be used at once, and each worksheet keeps the version of the template it was made from.

## Editing

Changes are made to a **draft**. **Publish** makes the draft the version used for new worksheets, and **Discard draft** throws it away. **Copy** a template to start a similar one.

## Smart export

- **AI guide…**: download a brief that lets an AI assistant draft a template in the exact format. Paste its XML back with *Import XML*.
- **Export XML** / **Import XML**: move templates between test and production, or keep them under version control.

## Getting started

The workflow *RCPortal requirements – operations interview* asks operations staff about:
- the worksheets and requests they send
- deadlines and reminders
- how they use the portal

Send it to each operations lead. Their answers are the basis for the first set of templates.
