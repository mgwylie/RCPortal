import { ACTIVITY_TYPES, COLUMN_TYPES, ITEM_TYPES, KINDS, OUTPUT_TYPES, ROLES, SCHEMA } from './definition.js';
import { toXml, WorkflowDoc } from './xml.js';
import { sampleWorkflowDoc } from './seed.js';

/**
 * "Smart export" (requirement 6g): an instruction guide for an external AI system (ChatGPT, Copilot, Claude …) that
 * lets a user describe the worksheet they need – or paste an existing workflow – and get back RCPortal workflow XML to
 * import (Admin › Workflows › Import XML). The guide is self-contained: format, rules, an example and, optionally, the
 * workflow to change.
 */
export function aiGuide(opts: { workflow?: WorkflowDoc; phmsaFields?: { dataset: string; label: string; fields: { name: string; label: string }[] }[]; request?: string }) {
  const fieldList = (opts.phmsaFields || []).filter((d) => d.fields.length).map((d) => `- ${d.dataset} – ${d.label}: ${d.fields.slice(0, 400).map((f) => f.label && f.label !== f.name ? `${f.name} (${f.label})` : f.name).join('; ')}`).join('\n');
  return `# RCPortal workflow – instructions for an AI assistant

You are helping an RCP employee ${opts.workflow ? 'change an existing' : 'create a new'} **RCPortal workflow template**. RCPortal is RCP's client portal: a workflow generates an activity on a client job – usually a worksheet (a list of questions and data requests) that is sent to the client, answered on the portal, and approved by RCP. Workflows can produce Word, PDF and Excel outputs and can send reminders.

${opts.request ? `## What the user asked for\n\n${opts.request}\n` : ''}
## Your task

1. Ask the user any questions you need (what information is requested, from whom, deadlines, reminders, outputs).
2. Reply with **one complete XML document** in the format below, in a single \`\`\`xml code block, and nothing inside the block except the XML.
3. ${opts.workflow ? 'Keep the existing item ids unless an item is removed (answers are stored by id). Keep the key.' : 'Choose a short key (letters, digits, - or _), unique and stable.'}

## Format (schema "${SCHEMA}")

\`\`\`
<workflow schema="${SCHEMA}" key="…" name="…" kind="…" activityType="…" dueDays="14">
  <title>Title shown to the client</title>
  <description>What the workflow is for (RCP users see this)</description>
  <instructions><![CDATA[Markdown shown at the top of the worksheet and in the e-mail]]></instructions>
  <taskTypes><taskType>…</taskType></taskTypes>            (optional: Navision job task types it is offered for)
  <tickler clientEveryDays="7" clientMax="3" rcpAfterDays="10" rcpEveryDays="7" rcpRoles="project_manager"/>
  <section id="…" title="…">
    <description>…</description>                           (optional)
    <visibleIf>JSONata</visibleIf>                           (optional)
    <item id="…" type="…" label="…" required="true">
      <help>…</help>                                         (optional)
      <visibleIf>JSONata</visibleIf>                         (optional)
      <default>JSONata</default>                             (optional)
      <option value="code">Label</option>                    (select / multiselect)
      <column id="…" label="…" type="…"/>                    (table; columns may have <option> and <phmsa>)
      <phmsa dataset="gd_annual" field="…" year="latest" mode="prefill"/>  (optional)
    </item>
  </section>
  <output id="…" type="docx" name="{{job.jobNo}} {{title}}" saveToJob="true"><template><![CDATA[Markdown + Handlebars]]></template></output>
</workflow>
\`\`\`

### Values

- kind: ${KINDS.join(', ')}
- activityType: ${ACTIVITY_TYPES.join(', ')} (worksheet for questionnaires; client_files for "send us these files")
- item type: ${ITEM_TYPES.join(', ')}. "info" shows text only (label/help), "file" asks for an upload (multiple="true" for several), "table" asks for rows (minRows / maxRows), "yesno" stores true/false.
- column type: ${COLUMN_TYPES.join(', ')}
- output type: ${OUTPUT_TYPES.join(', ')} (docx/pdf from the Markdown template; xlsx = Excel of all answers with one sheet per table; data = the same Excel kept as a data table). Without a template, docx/pdf list every question and answer.
- tickler: clientEveryDays/clientMax = reminder e-mails to the client every N days, at most M times, until the worksheet is submitted; rcpAfterDays/rcpEveryDays = alert to RCP when still outstanding; rcpRoles: ${ROLES.join(', ')}. Omit <tickler> for no reminders.
- ids: start with a letter; letters, digits and _ only; unique within the workflow.
- Booleans: "true" / "false".

### Expressions and templates

- visibleIf / default are JSONata over \`{ answers, job, phmsa }\`: e.g. \`answers.hasLpg = true\`, \`answers.systemType in ["LPG","Master meter"]\`, \`job.customerName\`.
- Templates are Markdown with Handlebars: \`{{answers.itemId}}\`, \`{{#each answers.tableId}}| {{this.col}} |{{/each}}\`, helpers eq, ne, gt, lt, and, or, not, includes, len, add, sub, round, fmt, default, join, upper, lower, date. Variables: answers, job (jobNo, description, customerName), worksheet (title, sentAt, submittedAt), today.
- Markdown: # headings, paragraphs, - bullets, 1. lists, | tables |, **bold**, *italic*, ---pagebreak---.

### PHMSA mapping

An item or table column can map to a PHMSA report field. When the job is linked to PHMSA operator IDs, mode="prefill" fills the answer from the PHMSA report (the client confirms or corrects it) and mode="reference" shows the PHMSA value next to the question. year: latest, previous or a year. Datasets and fields:
${fieldList || '- gd_annual (gas distribution annual report), gt_annual, hl_annual, rrgg_annual, ungs_annual, lng_annual – use the PHMSA annual report column names (e.g. gd_annual: MMILES_TOTAL, NUM_SRVS_TOTAL).'}

## Example

\`\`\`xml
${toXml(sampleWorkflowDoc())}
\`\`\`
${opts.workflow ? `\n## The workflow to change\n\n\`\`\`xml\n${toXml(opts.workflow)}\n\`\`\`\n` : ''}`;
}
