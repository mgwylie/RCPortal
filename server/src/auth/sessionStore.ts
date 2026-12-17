import session from 'express-session';
import { db } from '../db/knex.js';

/**
 * Server-side sessions in the database (the browser cookie holds only a random id). Needed because a session holds
 * the user's Microsoft token cache, which must never go to the browser – as RCPTime2026's SQL session store.
 */
export class KnexSessionStore extends session.Store {
  private timer: NodeJS.Timeout | null = null;
  constructor(private ttlMs: number) {
    super();
    this.timer = setInterval(() => { void db('sessions').where('expires', '<', new Date()).delete().catch(() => undefined); }, 15 * 60_000);
    this.timer.unref();
  }
  private exp(sess: session.SessionData) {
    const c: any = sess.cookie;
    return c?.expires ? new Date(c.expires) : new Date(Date.now() + this.ttlMs);
  }
  get(sid: string, cb: (err: any, s?: session.SessionData | null) => void) {
    db('sessions').where({ sid }).first()
      .then((r: any) => cb(null, r && new Date(r.expires) > new Date() ? JSON.parse(r.sess) : null))
      .catch((e) => cb(e));
  }
  set(sid: string, sess: session.SessionData, cb?: (err?: any) => void) {
    const row = { sess: JSON.stringify(sess), expires: this.exp(sess) };
    db.transaction(async (t) => {
      const n = await t('sessions').where({ sid }).update(row);
      if (!n) await t('sessions').insert({ sid, ...row });
    }).then(() => cb?.()).catch((e) => cb?.(e));
  }
  destroy(sid: string, cb?: (err?: any) => void) { db('sessions').where({ sid }).delete().then(() => cb?.()).catch((e) => cb?.(e)); }
  touch(sid: string, sess: session.SessionData, cb?: () => void) { db('sessions').where({ sid }).update({ expires: this.exp(sess) }).then(() => cb?.()).catch(() => cb?.()); }
}
