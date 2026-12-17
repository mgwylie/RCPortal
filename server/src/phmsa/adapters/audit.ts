/** Replaces CrawfishDimple's audit.js: CrawfishDimple actions (PHMSA imports, explorer reports) go to RCPortal's log. */
import { logAction } from '../../log.js';

export interface Actor { id?: number; email?: string; impersonatedBy?: { id: number; email: string } }
export async function audit(actor: Actor | undefined, action: string, opts: { operatorId?: number | null; entity?: string; entityId?: unknown; details?: unknown } = {}) {
  await logAction(actor?.email ? ({ email: actor.email, mode: 'rcp', impersonatedBy: actor.impersonatedBy } as any) : null, {
    action: `phmsa:${action}`,
    details: { entity: opts.entity, entityId: opts.entityId, details: opts.details },
  });
}
