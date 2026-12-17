import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { start, stop, login, Client, fileForm } from './helpers.js';

after(stop);

const JOB = '26-1001';

test('access: RCP team, admins, clients only after access is turned on', async () => {
  const { base } = await start();
  const pm = await login('pm@rcp.com');
  const jobs = (await pm.get('/api/jobs')).data;
  assert.ok(jobs.some((j: any) => j.jobNo === JOB), 'PM sees the job');
  assert.equal((await pm.get(`/api/jobs/${JOB}`)).data.access.mode, 'rcp');

  // a client cannot sign in before an RCP user turns portal access on (default off)
  const anon = new Client(base);
  assert.equal((await anon.post('/auth/dev-login', { email: 'jane@bayougas.example' })).status, 403);
  const contacts = (await pm.get(`/api/jobs/${JOB}/contacts`)).data;
  const jane = contacts.find((c: any) => c.email === 'jane@bayougas.example');
  assert.equal(jane.portalAccess, false);
  assert.equal((await pm.put(`/api/jobs/${JOB}/contacts/${jane.contactNo}`, { enabled: true })).status, 200);

  const client = await login('jane@bayougas.example');
  const cj = (await client.get('/api/jobs')).data;
  assert.deepEqual(cj.map((j: any) => j.jobNo), [JOB], 'only the job her access is on for');
  assert.equal((await client.get('/api/jobs/26-1002')).status, 403);
  assert.equal((await client.get(`/api/jobs/${JOB}/contacts`)).status, 403, 'clients cannot manage contacts');

  // unauthenticated / CSRF
  assert.equal((await anon.get('/api/jobs')).status, 401);
  const noHeader = await fetch(`${base}/api/jobs/${JOB}/activities`, { method: 'POST', headers: { Cookie: pm.cookie, 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(noHeader.status, 403);
});

test('activities: RCP-only notes are hidden from clients (404)', async () => {
  const pm = await login('pm@rcp.com');
  const pub = (await pm.post(`/api/jobs/${JOB}/activities`, { type: 'request', title: 'Send last year\'s maps', taskNo: '100' })).data.id;
  const secret = (await pm.post(`/api/jobs/${JOB}/activities`, { type: 'note', title: 'Internal pricing note', rcpOnly: true })).data.id;
  const client = await login('jane@bayougas.example');
  const list = (await client.get(`/api/jobs/${JOB}/activities`)).data;
  assert.ok(list.some((a: any) => a.id === pub));
  assert.ok(!list.some((a: any) => a.id === secret));
  assert.equal((await client.get(`/api/activities/${secret}`)).status, 404);
  assert.equal((await client.patch(`/api/activities/${pub}`, { title: 'x' })).status, 403);
});

test('files: client uploads are staged, scanned and posted to SharePoint only when approved', async () => {
  const pm = await login('pm@rcp.com');
  const id = (await pm.post(`/api/jobs/${JOB}/activities`, { type: 'client_files', title: 'Upload your maps' })).data.id;
  const client = await login('jane@bayougas.example');
  const up = await client.req('POST', `/api/activities/${id}/uploads`, fileForm('files', 'map.pdf', '%PDF-1.4 map'));
  assert.equal(up.status, 200, JSON.stringify(up.data));
  const bad = await client.req('POST', `/api/activities/${id}/uploads`, fileForm('files', 'virus.txt', 'X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*'));
  assert.equal(bad.status, 200);

  const staged = (await pm.get(`/api/jobs/${JOB}/staged`)).data;
  const good = staged.find((s: any) => s.name === 'map.pdf');
  const virus = staged.find((s: any) => s.name === 'virus.txt');
  assert.equal(good.scanStatus, 'clean');
  assert.equal(virus.scanStatus, 'malicious');
  assert.equal((await pm.post(`/api/staged/${virus.id}/approve`, {})).status, 409, 'malicious files cannot be posted');
  assert.equal((await client.post(`/api/staged/${good.id}/approve`, {})).status, 403, 'clients cannot approve');

  // not in the job before approval
  let files = (await pm.get(`/api/jobs/${JOB}/files`)).data.files;
  assert.ok(!files.some((f: any) => f.name === 'map.pdf'));
  const ok = await pm.post(`/api/staged/${good.id}/approve`, {});
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  files = (await pm.get(`/api/jobs/${JOB}/files`)).data.files;
  const f = files.find((x: any) => x.name === 'map.pdf');
  assert.ok(f, 'posted to the job folder');
  assert.equal(f.activities[0].id, id, 'attached to the activity');

  // a file already in the job folder shows as unattached
  const pmUp = await pm.req('POST', `/api/jobs/${JOB}/files`, fileForm('files', 'notes.docx', 'internal'));
  assert.equal(pmUp.status, 200);
  files = (await pm.get(`/api/jobs/${JOB}/files`)).data.files;
  assert.deepEqual(files.find((x: any) => x.name === 'notes.docx').activities, []);
  const detail = (await client.get(`/api/activities/${id}`)).data;
  assert.equal(detail.files.length, 1);
  assert.equal(detail.files[0].webUrl, undefined, 'clients never get SharePoint links');
});

test('shared files: versioned read-only copies; a changed file from the client is a new version', async () => {
  const pm = await login('pm@rcp.com');
  const id = (await pm.post(`/api/jobs/${JOB}/activities`, { type: 'review', title: 'Review draft report' })).data.id;
  const up = await pm.req('POST', `/api/jobs/${JOB}/files`, fileForm('files', 'Draft report.docx', 'draft v1', { activityId: String(id), role: 'to_client_review' }));
  const fileId = up.data.fileIds[0];
  const s1 = await pm.post(`/api/activities/${id}/share`, { jobFileId: fileId, note: 'Please review' });
  assert.equal(s1.status, 200, JSON.stringify(s1.data));
  assert.equal(s1.data.version, 1);

  const client = await login('jane@bayougas.example');
  const d = (await client.get(`/api/activities/${id}`)).data;
  assert.equal(d.shared.length, 1);
  const dl = await client.req('GET', `/api/shared-files/${d.shared[0].id}/download`, undefined, { raw: true });
  assert.equal(await dl.text(), 'draft v1');

  const back = await client.req('POST', `/api/activities/${id}/uploads`, fileForm('files', 'Draft report - edits.docx', 'draft v1 + client edits', { series: s1.data.series }));
  assert.equal(back.status, 200, JSON.stringify(back.data));
  const st = (await pm.get(`/api/jobs/${JOB}/staged`)).data.find((x: any) => x.series === s1.data.series);
  assert.equal((await pm.post(`/api/staged/${st.id}/approve`, {})).status, 200);
  const after = (await client.get(`/api/activities/${id}`)).data.shared;
  assert.deepEqual(after.map((s: any) => [s.version, s.direction]), [[2, 'from_client'], [1, 'to_client']]);
});

test('worksheets: edit before sending, unique link until submitted, approve writes outputs', async () => {
  const pm = await login('pm@rcp.com');
  const wfs = (await pm.get(`/api/jobs/${JOB}/workflow-choices?taskNo=100`)).data;
  const wf = wfs.find((w: any) => w.key === 'document-request');
  assert.ok(wf);
  const c = await pm.post(`/api/jobs/${JOB}/worksheets`, { workflowId: wf.id, taskNo: '100' });
  assert.equal(c.status, 200, JSON.stringify(c.data));
  const { worksheetId, activityId } = c.data;

  // the RCP user edits the worksheet before sending (requirement 23)
  const ws = (await pm.get(`/api/activities/${activityId}`)).data.worksheet;
  const def = ws.definition;
  def.sections[0].items.push({ id: 'extraQuestion', type: 'text', label: 'Anything else we should know?', required: true });
  def.sections[0].items.push({ id: 'rcpNote', type: 'text', label: 'Internal note', rcpOnly: true });
  assert.equal((await pm.put(`/api/worksheets/${worksheetId}/definition`, { definition: def })).status, 200);

  const client = await login('jane@bayougas.example');
  assert.equal((await client.get(`/api/activities/${activityId}`)).status, 404, 'drafts are not shown to clients');

  const contacts = (await pm.get(`/api/jobs/${JOB}/contacts`)).data;
  const sent = await pm.post(`/api/worksheets/${worksheetId}/send`, { contactNos: [contacts.find((x: any) => x.email === 'jane@bayougas.example').contactNo], extraEmails: ['helper@bayougas.example'], uniqueLinks: true, message: 'Thanks!' });
  assert.equal(sent.status, 200, JSON.stringify(sent.data));
  assert.equal((await pm.put(`/api/worksheets/${worksheetId}/definition`, { definition: def })).status, 409, 'no edits after sending');

  const link = (await pm.post(`/api/worksheets/${worksheetId}/links`, { email: 'other@bayougas.example' })).data;
  const token = link.url.split('/w/')[1];
  const anon = new Client(pm.base);
  const pub = await anon.get(`/api/public/w/${token}`);
  assert.equal(pub.status, 200);
  const ids = pub.data.definition.sections.flatMap((s: any) => s.items.map((i: any) => i.id));
  assert.ok(ids.includes('extraQuestion'));
  assert.ok(!ids.includes('rcpNote'), 'RCP-only items are never sent');

  const sub1 = await anon.post(`/api/public/w/${token}/submit`);
  assert.equal(sub1.status, 400, 'required answers are checked');
  const allReq = pub.data.definition.sections.flatMap((s: any) => s.items).filter((i: any) => i.required && i.type !== 'file' && i.type !== 'info');
  const answers: Record<string, any> = {};
  for (const i of allReq) answers[i.id] = i.type === 'select' ? i.options[0].value : i.type === 'yesno' ? true : i.type === 'date' ? '2026-12-31' : i.type === 'number' ? 1 : 'answer';
  answers.rcpNote = 'client tried to write this';
  assert.equal((await anon.put(`/api/public/w/${token}/answers`, { answers })).status, 200);
  const fileItems = pub.data.definition.sections.flatMap((s: any) => s.items).filter((i: any) => i.type === 'file' && i.required);
  for (const i of fileItems) assert.equal((await anon.req('POST', `/api/public/w/${token}/files/${i.id}`, fileForm('files', 'list.xlsx', 'data'))).status, 200);
  const sub = await anon.post(`/api/public/w/${token}/submit`);
  assert.equal(sub.status, 200, JSON.stringify(sub.data));
  assert.equal((await anon.get(`/api/public/w/${token}`)).status, 410, 'the link stops working once submitted');

  const after = (await pm.get(`/api/activities/${activityId}`)).data;
  assert.equal(after.worksheet.status, 'submitted');
  assert.equal(after.worksheet.answers.rcpNote, undefined, 'clients cannot answer RCP-only items');
  const appr = await pm.post(`/api/worksheets/${worksheetId}/approve`);
  assert.equal(appr.status, 200, JSON.stringify(appr.data));
  assert.equal((await pm.get(`/api/activities/${activityId}`)).data.activity.status, 'completed');
  const log = (await pm.get(`/api/activities/${activityId}`)).data.log.map((l: any) => l.action);
  for (const a of ['worksheet.create', 'worksheet.edit', 'worksheet.send', 'worksheet.linkOpen', 'worksheet.submit', 'worksheet.approve']) assert.ok(log.includes(a), `logged ${a}`);
});

test('workflows: XML export/import round trip, AI guide, publish versions', async () => {
  const admin = await login('admin@rcp.com');
  const list = (await admin.get('/api/workflows')).data;
  const ops = list.find((w: any) => w.key === 'rcportal-requirements-operations');
  assert.ok(ops, 'the operations requirements workflow is installed');
  const xml = await admin.req('GET', `/api/workflows/${ops.id}/xml`, undefined, { raw: true });
  const text = await xml.text();
  assert.match(text, /<workflow/);
  const imp = await admin.req('POST', '/api/workflows/import', text.replace(/rcportal-requirements-operations/g, 'ops-copy'), { headers: { 'Content-Type': 'application/xml' } });
  assert.equal(imp.status, 200, JSON.stringify(imp.data));
  const copy = (await admin.get(`/api/workflows/${imp.data.id}`)).data;
  const orig = (await admin.get(`/api/workflows/${ops.id}`)).data;
  assert.deepEqual(copy.definition, orig.definition);
  assert.equal((await admin.post(`/api/workflows/${imp.data.id}/publish`)).data.version, 1);
  const guide = await admin.req('POST', '/api/workflows/ai-guide', { workflowId: ops.id }, { raw: true });
  assert.match(await guide.text(), /rcportal\.workflow\/1/);

  const pm = await login('pm@rcp.com');
  assert.equal((await pm.post(`/api/workflows/${ops.id}/publish`)).status, 403, 'only administrators edit workflows');
});

test('ticklers remind the client every X days up to Y times and alert RCP', async () => {
  const { db } = await start();
  const { runTicklers } = await import('../src/services/ticklers.js');
  const pm = await login('pm@rcp.com');
  const wf = (await pm.get(`/api/jobs/${JOB}/workflow-choices`)).data.find((w: any) => w.key === 'document-request');
  const { worksheetId, activityId } = (await pm.post(`/api/jobs/${JOB}/worksheets`, { workflowId: wf.id })).data;
  const contacts = (await pm.get(`/api/jobs/${JOB}/contacts`)).data;
  assert.equal((await pm.post(`/api/worksheets/${worksheetId}/send`, { contactNos: [contacts.find((x: any) => x.email === 'jane@bayougas.example').contactNo] })).status, 200);
  const t = await db('ticklers').where({ activity_id: activityId, active: true }).first();
  assert.ok(t, 'sending a worksheet with a tickler starts it');
  const reminders = async () => Number((await db('email_log').where({ activity_id: activityId }).where('subject', 'like', '%Reminder:%').count({ n: '*' }).first()).n);
  assert.equal(await reminders(), 0);
  const DAY = 86_400_000;
  for (let d = 1; d <= 60; d++) await runTicklers(new Date(Date.now() + d * DAY));
  assert.equal(await reminders(), t.client_max, `exactly ${t.client_max} reminders`);
  assert.ok((await db('activity_log').where({ activity_id: activityId, action: 'tickler.rcpAlert' }).count({ n: '*' }).first()).n > 0, 'RCP alerted');
  // submitting stops the tickler
  const client = await login('jane@bayougas.example');
  const ws = (await client.get(`/api/activities/${activityId}`)).data.worksheet;
  const answers: Record<string, any> = {};
  for (const i of ws.definition.sections.flatMap((s: any) => s.items)) if (i.required && i.type !== 'file') answers[i.id] = 'x';
  await client.put(`/api/worksheets/${worksheetId}/answers`, { answers });
  for (const i of ws.definition.sections.flatMap((s: any) => s.items)) if (i.required && i.type === 'file') await client.req('POST', `/api/worksheets/${worksheetId}/files/${i.id}`, fileForm('files', 'a.pdf', 'x'));
  assert.equal((await client.post(`/api/worksheets/${worksheetId}/submit`)).status, 200);
  assert.equal((await db('ticklers').where({ id: t.id }).first()).active ? 1 : 0, 0);
});

test('PHMSA: CrawfishDimple routes through RCPortal, scoped to job operator IDs', async () => {
  const admin = await login('admin@rcp.com');
  const pm = await login('pm@rcp.com');
  assert.equal((await pm.get('/api/admin/phmsa/source')).status, 403, 'downloads are for administrators');
  const src = await admin.get('/api/admin/phmsa/source');
  assert.equal(src.status, 200, JSON.stringify(src.data));
  assert.equal((await admin.get('/api/admin/users')).status, 200, 'RCPortal admin routes still work');
  assert.ok(Array.isArray((await admin.get('/api/admin/users')).data) && (await admin.get('/api/admin/users')).data[0].kind, 'RCPortal users, not CrawfishDimple users');
  const cat = await pm.get('/api/admin/explorer/catalogue');
  assert.equal(cat.status, 200, 'explorer for RCP users');
  assert.equal((await pm.post(`/api/jobs/${JOB}/operator-ids`, { operatorId: '12345' })).status, 200);
  const r = await pm.get(`/api/operators/j-${JOB}`);
  assert.deepEqual(r.data.phmsaIds, [{ phmsa_operator_id: '12345' }]);
  assert.equal((await pm.get(`/api/operators/j-${JOB}/phmsa-reports`)).status, 200);
  const client = await login('jane@bayougas.example');
  assert.equal((await client.get(`/api/operators/j-${JOB}/phmsa-incidents`)).status, 200, 'job contacts see their operator\'s PHMSA data');
  assert.equal((await client.get('/api/operators/p-12345/phmsa-incidents')).status, 403, 'but not any operator');
  assert.equal((await client.get('/api/admin/explorer/catalogue')).status, 403);
});

test('malware-scan webhook requires its key and handles the Event Grid handshake', async () => {
  const { base } = await start();
  const r1 = await fetch(`${base}/api/hooks/malware-scan?key=wrong`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '[]' });
  assert.equal(r1.status, 401);
  const r2 = await fetch(`${base}/api/hooks/malware-scan?key=test-hook-key`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify([{ eventType: 'Microsoft.EventGrid.SubscriptionValidationEvent', data: { validationCode: 'abc' } }]) });
  assert.deepEqual(await r2.json(), { validationResponse: 'abc' });
});

test('Outlook add-in posts an e-mail to the job (dev token), attached or unattached', async () => {
  const { base } = await start();
  const pm = await login('pm@rcp.com');
  const act = (await pm.post(`/api/jobs/${JOB}/activities`, { type: 'request', title: 'Get the contract' })).data.id;
  const call = (body: any) => fetch(`${base}/api/outlook/post`, { method: 'POST', headers: { Authorization: 'Bearer dev:pm@rcp.com', 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, data: await r.json() }));
  const eml = Buffer.from('Subject: Contract\r\n\r\nAttached.').toString('base64');
  const a = await call({ jobNo: JOB, mode: 'both', devEml: eml, devSubject: 'Contract', devAttachments: [{ name: 'contract.pdf', base64: Buffer.from('%PDF').toString('base64') }], activityId: act, complete: true });
  assert.equal(a.status, 200, JSON.stringify(a.data));
  assert.equal(a.data.saved.length, 2);
  assert.equal((await pm.get(`/api/activities/${act}`)).data.activity.status, 'completed');
  const b = await call({ jobNo: JOB, mode: 'email', devEml: eml, devSubject: 'FYI' });
  assert.equal(b.data.unattached, true);
  const ext = await fetch(`${base}/api/outlook/jobs`, { headers: { Authorization: 'Bearer dev:jane@bayougas.example' } });
  assert.equal(ext.status, 403, 'RCP accounts only');
});

test('Navision: a resource\'s Windows user (DOMAIN\\name) matches the RCP sign-in e-mail', async () => {
  await start();
  const { emailFromUserId } = await import('../src/nav/navision.js');
  assert.equal(emailFromUserId('RCPINC\\JSmith'), 'jsmith@rcp.com');
  assert.equal(emailFromUserId('jdoe'), 'jdoe@rcp.com');
  assert.equal(emailFromUserId(''), '');
});

test('RCP staff are matched to Navision as in RCPTime: User ID first, else the resource an administrator linked', async () => {
  await start();
  const admin = await login('admin@rcp.com');
  // an alias sign-in address whose name is not a Navision User ID: no resource, no jobs
  const alias = await login('pat.manager@rcp.com');
  assert.equal((await alias.get('/api/jobs')).data.length, 0);
  const users = (await admin.get('/api/admin/users?q=pat.manager')).data;
  const u = users.find((x: any) => x.email === 'pat.manager@rcp.com');
  assert.equal(u.resourceNo, null);
  assert.equal((await admin.put(`/api/admin/users/${u.id}`, { resourceNo: 'R999' })).status, 400); // not in Navision
  assert.equal((await admin.put(`/api/admin/users/${u.id}`, { resourceNo: 'R001' })).status, 200);
  // next sign-in: the User ID lookup finds nothing, so the linked resource is kept (RCPTime's fallback)
  const again = await login('pat.manager@rcp.com');
  assert.ok((await again.get('/api/jobs')).data.some((j: any) => j.jobNo === JOB));
});

test('task line type = Sub-Service Code (with its name); client contacts have no access until turned on', async () => {
  await start();
  const pm = await login('pm@rcp.com');
  const types = (await pm.get('/api/workflows/task-types')).data;
  assert.deepEqual(types.find((t: any) => t.code === 'DATA'), { code: 'DATA', name: 'Data collection' });
  const admin = await login('admin@rcp.com');
  const contacts = (await admin.get('/api/jobs/26-2001/contacts')).data;
  assert.ok(Array.isArray(contacts) && contacts.length > 0 && contacts.every((c: any) => c.portalAccess === false));
});
