import { Knex } from 'knex';

/**
 * RCPortal's own schema (Azure SQL in Azure, SQLite locally and in tests – the same Knex migrations for both).
 *
 * What is NOT stored here (Navision is authoritative): job and task details, the job team, the opportunity team,
 * job contacts and their e-mail addresses, the job's SharePoint folder. nav_jobs / nav_job_tasks / nav_job_team are
 * a read-only cache refreshed from Navision (as RCPTime2026 does) so access checks and lists do not call Navision on
 * every request; they are never edited here. Files live in SharePoint (job folder); this database holds links.
 */
export const migrations: { name: string; up: (k: Knex) => Promise<void> }[] = [
  {
    name: '001_initial',
    up: async (k) => {
      await k.schema.createTable('users', (t) => {
        t.increments('id');
        t.string('email', 320).notNullable().unique();
        t.string('display_name', 200);
        t.string('kind', 10).notNullable(); // rcp | external
        t.string('entra_oid', 64);
        t.string('entra_tid', 64);
        t.string('nav_resource_no', 20);
        t.boolean('is_admin').notNullable().defaultTo(false);
        t.boolean('is_active').notNullable().defaultTo(true);
        t.dateTime('created_at').notNullable();
        t.dateTime('last_login_at');
      });
      await k.schema.createTable('sessions', (t) => {
        t.string('sid', 128).primary();
        t.text('sess').notNullable();
        t.dateTime('expires').notNullable().index();
      });
      await k.schema.createTable('app_settings', (t) => {
        t.string('key', 100).primary();
        t.text('value');
        t.integer('updated_by');
        t.dateTime('updated_at');
      });

      // ---- Navision cache (read-only copy; Navision is authoritative)
      await k.schema.createTable('nav_jobs', (t) => {
        t.string('job_no', 20).primary();
        t.string('description', 250);
        t.string('status', 30);
        t.boolean('is_active').notNullable().defaultTo(true);
        t.string('customer_no', 20);
        t.string('customer_name', 250);
        t.string('corporation_no', 20).index();
        t.string('corporation_name', 250);
        t.string('opportunity_no', 20);
        t.string('job_folder', 400);
        t.dateTime('synced_at').notNullable();
      });
      await k.schema.createTable('nav_job_tasks', (t) => {
        t.string('job_no', 20).notNullable();
        t.string('task_no', 20).notNullable();
        t.string('description', 250);
        t.string('task_type', 60);        // the task line's Sub-Service Code (Navision Job Task field 50008)
        t.string('task_type_name', 120);  // its name (SUBSERV dimension value)
        t.boolean('is_active').notNullable().defaultTo(true);
        t.primary(['job_no', 'task_no']);
      });
      await k.schema.createTable('nav_job_team', (t) => {
        t.string('job_no', 20).notNullable();
        t.string('resource_no', 20).notNullable().index();
        t.string('role', 30).notNullable(); // executive | director | project_manager | opportunity_team
        t.string('resource_name', 120);
        t.string('email', 320);
        t.primary(['job_no', 'resource_no', 'role']);
      });
      await k.schema.createTable('nav_sync_runs', (t) => {
        t.increments('id');
        t.dateTime('started_at').notNullable();
        t.dateTime('finished_at');
        t.string('status', 20).notNullable();
        t.text('log');
        t.integer('started_by');
      });

      // ---- portal settings per job (not in Navision)
      await k.schema.createTable('job_contact_access', (t) => {
        t.increments('id');
        t.string('job_no', 20).notNullable();
        t.string('contact_no', 20).notNullable();
        /** The contact's e-mail when access was enabled; access also requires Navision to still show it on the job. */
        t.string('email', 320).notNullable().index();
        t.boolean('enabled').notNullable().defaultTo(false);
        t.integer('changed_by');
        t.dateTime('changed_at').notNullable();
        t.unique(['job_no', 'contact_no']);
      });
      await k.schema.createTable('job_operator_ids', (t) => {
        t.increments('id');
        t.string('job_no', 20).notNullable();
        t.string('phmsa_operator_id', 20).notNullable();
        t.integer('added_by');
        t.dateTime('added_at').notNullable();
        t.unique(['job_no', 'phmsa_operator_id']);
      });

      // ---- workflows
      await k.schema.createTable('workflows', (t) => {
        t.increments('id');
        t.string('key', 80).notNullable().unique();
        t.string('name', 200).notNullable();
        t.string('kind', 30).notNullable(); // worksheet | file_request | review | deliverable | checklist
        t.text('description');
        t.boolean('archived').notNullable().defaultTo(false);
        t.integer('created_by');
        t.dateTime('created_at').notNullable();
      });
      await k.schema.createTable('workflow_versions', (t) => {
        t.increments('id');
        t.integer('workflow_id').notNullable().references('workflows.id');
        t.integer('version_no'); // null while draft
        t.string('status', 20).notNullable(); // draft | published | retired
        t.text('definition_json').notNullable();
        t.text('change_note');
        t.integer('saved_by');
        t.dateTime('saved_at').notNullable();
        t.integer('published_by');
        t.dateTime('published_at');
        t.index(['workflow_id', 'status']);
      });
      await k.schema.createTable('workflow_task_types', (t) => {
        t.increments('id');
        t.integer('workflow_id').notNullable().references('workflows.id');
        t.string('task_type', 60).notNullable();
        t.unique(['workflow_id', 'task_type']);
      });

      // ---- activities
      await k.schema.createTable('activities', (t) => {
        t.increments('id');
        t.string('job_no', 20).notNullable().index(); // the job it was created on
        t.string('task_no', 20);                       // null = general to the job
        /** job | task | customer (general to several jobs of the same parent customer: activity_jobs) */
        t.string('scope', 10).notNullable().defaultTo('job');
        t.string('corporation_no', 20);
        t.string('type', 30).notNullable();
        t.string('title', 300).notNullable();
        t.text('body');
        t.string('status', 30).notNullable();
        t.boolean('rcp_only').notNullable().defaultTo(false);
        t.date('due_date');
        t.integer('workflow_version_id');
        t.integer('created_by');
        t.dateTime('created_at').notNullable();
        t.integer('completed_by');
        t.dateTime('completed_at');
        t.dateTime('updated_at').notNullable();
      });
      await k.schema.createTable('activity_jobs', (t) => {
        t.integer('activity_id').notNullable().references('activities.id');
        t.string('job_no', 20).notNullable().index();
        t.primary(['activity_id', 'job_no']);
      });
      await k.schema.createTable('activity_links', (t) => {
        t.increments('id');
        t.integer('activity_id').notNullable().references('activities.id');
        t.integer('target_activity_id');
        t.integer('target_job_file_id');
        t.string('url', 1000);
        t.string('label', 300);
        t.boolean('rcp_only').notNullable().defaultTo(false);
        t.integer('created_by');
        t.dateTime('created_at').notNullable();
      });

      // ---- files (the file stays in SharePoint; these are links to it)
      await k.schema.createTable('job_files', (t) => {
        t.increments('id');
        t.string('job_no', 20).notNullable().index();
        t.string('drive_id', 200).notNullable();
        t.string('item_id', 200).notNullable();
        t.string('web_url', 1000);
        t.string('name', 400).notNullable();
        t.string('folder_path', 1000);
        t.bigInteger('size');
        /** client_upload | outlook | rcp_upload | workflow_output | existing | copy */
        t.string('source', 30).notNullable();
        t.integer('created_by');
        t.dateTime('created_at').notNullable();
        t.unique(['drive_id', 'item_id']);
      });
      await k.schema.createTable('activity_files', (t) => {
        t.increments('id');
        t.integer('activity_id').notNullable().references('activities.id');
        t.integer('job_file_id').notNullable().references('job_files.id');
        /** from_client | to_client_review | change_from_client | change_to_client | deliverable | prior_version | reference | email | output */
        t.string('role', 30).notNullable();
        t.boolean('rcp_only').notNullable().defaultTo(false);
        t.integer('attached_by');
        t.dateTime('attached_at').notNullable();
        t.unique(['activity_id', 'job_file_id']);
      });
      /** Read-only copies shared with clients (clients have no SharePoint access): one row per version. */
      await k.schema.createTable('shared_files', (t) => {
        t.increments('id');
        t.string('series_key', 40).notNullable().index();
        t.integer('version_no').notNullable();
        t.string('job_no', 20).notNullable().index();
        t.integer('activity_id').notNullable().references('activities.id');
        t.integer('job_file_id');
        t.string('direction', 12).notNullable(); // to_client | from_client
        t.string('blob_path', 600).notNullable();
        t.string('name', 400).notNullable();
        t.string('content_type', 200);
        t.bigInteger('size');
        t.string('sha256', 64);
        t.text('note');
        t.boolean('withdrawn').notNullable().defaultTo(false);
        t.integer('created_by');
        t.dateTime('created_at').notNullable();
        t.unique(['series_key', 'version_no']);
      });
      /** Files from outside RCP wait here (blob, malware scan) until an RCP user approves posting them to the job. */
      await k.schema.createTable('staged_uploads', (t) => {
        t.increments('id');
        t.string('job_no', 20).notNullable().index();
        t.integer('activity_id');
        t.integer('worksheet_id');
        t.string('worksheet_item', 80);
        t.string('series_key', 40); // a changed version of a shared file
        t.string('blob_path', 600).notNullable();
        t.string('name', 400).notNullable();
        t.string('content_type', 200);
        t.bigInteger('size');
        t.string('sha256', 64);
        t.string('scan_status', 20).notNullable(); // pending | clean | malicious | error
        t.text('scan_detail');
        t.string('status', 20).notNullable(); // pending | approved | rejected
        t.text('note');
        t.integer('uploaded_by');
        t.string('uploaded_by_email', 320);
        t.dateTime('uploaded_at').notNullable();
        t.integer('decided_by');
        t.dateTime('decided_at');
        t.text('decision_note');
        t.integer('job_file_id');
      });

      // ---- worksheets
      await k.schema.createTable('worksheets', (t) => {
        t.increments('id');
        t.integer('activity_id').notNullable().references('activities.id');
        t.integer('workflow_version_id');
        t.string('title', 300).notNullable();
        t.text('definition_json').notNullable();
        t.text('responses_json');
        t.text('prefill_json');
        t.string('status', 20).notNullable(); // draft | sent | in_progress | submitted | returned | approved
        t.text('recipients_json');
        t.text('message');
        t.integer('sent_by');
        t.dateTime('sent_at');
        t.date('due_date');
        t.dateTime('submitted_at');
        t.string('submitted_by_email', 320);
        t.integer('approved_by');
        t.dateTime('approved_at');
        t.text('return_note');
        t.dateTime('updated_at').notNullable();
      });
      await k.schema.createTable('worksheet_links', (t) => {
        t.increments('id');
        t.integer('worksheet_id').notNullable().references('worksheets.id');
        t.string('token_hash', 64).notNullable().unique();
        t.string('email', 320);
        t.dateTime('expires_at').notNullable();
        t.boolean('revoked').notNullable().defaultTo(false);
        t.integer('created_by');
        t.dateTime('created_at').notNullable();
        t.dateTime('last_used_at');
      });
      await k.schema.createTable('magic_links', (t) => {
        t.increments('id');
        t.string('token_hash', 64).notNullable().unique();
        t.string('email', 320).notNullable();
        t.string('return_to', 400);
        t.dateTime('expires_at').notNullable();
        t.dateTime('used_at');
        t.dateTime('created_at').notNullable();
      });

      // ---- reminders
      await k.schema.createTable('ticklers', (t) => {
        t.increments('id');
        t.integer('activity_id').notNullable().references('activities.id');
        t.integer('worksheet_id');
        t.boolean('active').notNullable().defaultTo(true);
        t.integer('client_every_days');
        t.integer('client_max');
        t.integer('client_sent').notNullable().defaultTo(0);
        t.dateTime('next_client_at');
        t.integer('rcp_after_days');
        t.integer('rcp_every_days');
        t.integer('rcp_sent').notNullable().defaultTo(0);
        t.dateTime('next_rcp_at');
        t.text('rcp_roles_json');
        t.text('recipients_json');
        t.string('stopped_reason', 200);
        t.dateTime('created_at').notNullable();
        t.index(['active']);
      });
      await k.schema.createTable('notifications', (t) => {
        t.increments('id');
        t.integer('user_id').notNullable().index();
        t.string('job_no', 20);
        t.integer('activity_id');
        t.string('text', 500).notNullable();
        t.dateTime('created_at').notNullable();
        t.dateTime('read_at');
      });

      // ---- log of everything (requirement 11)
      await k.schema.createTable('activity_log', (t) => {
        t.increments('id');
        t.dateTime('at').notNullable().index();
        t.integer('user_id');
        t.string('user_email', 320);
        t.string('mode', 10); // rcp | client | link | system
        t.string('impersonator_email', 320);
        t.string('job_no', 20).index();
        t.integer('activity_id').index();
        t.string('action', 80).notNullable();
        t.boolean('client_visible').notNullable().defaultTo(false);
        t.text('details');
      });
      /** Every e-mail the portal sent (or, with MAIL_PROVIDER=log, would have sent). */
      await k.schema.createTable('email_log', (t) => {
        t.increments('id');
        t.dateTime('at').notNullable();
        t.string('via', 30).notNullable(); // user | graph-mailbox | acs | log
        t.string('from_address', 320);
        t.text('to_json').notNullable();
        t.string('subject', 500);
        t.text('body_html');
        t.string('job_no', 20);
        t.integer('activity_id');
        t.string('status', 20).notNullable();
        t.text('error');
      });
    },
  },
];

export async function runMigrations(k: Knex) {
  if (!(await k.schema.hasTable('schema_migrations'))) {
    await k.schema.createTable('schema_migrations', (t) => { t.string('name', 100).primary(); t.dateTime('applied_at').notNullable(); });
  }
  const done = new Set((await k('schema_migrations').select('name')).map((r: any) => r.name));
  for (const m of migrations) {
    if (done.has(m.name)) continue;
    await m.up(k);
    await k('schema_migrations').insert({ name: m.name, applied_at: new Date() });
    console.log(`[migrate] applied ${m.name}`);
  }
}
