/**
 * Replaces CrawfishDimple's middleware.js for CrawfishDimple code inside RCPortal. Its only route module RCPortal
 * mounts is the data explorer, whose "administrator" check becomes "RCP user working in RCP mode" (requirement 16:
 * the PHMSA tab is for RCP users). Errors are RCPortal's HttpError, so RCPortal's error handler reports them.
 */
import type { Request, Response, NextFunction } from 'express';
import { HttpError, ah } from '../../errors.js';

export { HttpError, ah };
export function requireUser(req: Request, _res: Response, next: NextFunction) {
  if (!req.user) return next(new HttpError(401, 'Sign in required'));
  next();
}
export function requireAdmin(req: Request, _res: Response, next: NextFunction) {
  if (!req.user) return next(new HttpError(401, 'Sign in required'));
  if (req.user.kind !== 'rcp' || req.user.mode !== 'rcp') return next(new HttpError(403, 'PHMSA data is available to RCP users'));
  next();
}
export const requireOperator = (_req: Request, _res: Response, next: NextFunction) => next(new HttpError(403, 'Not available in RCPortal'));
