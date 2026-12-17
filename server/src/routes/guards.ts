import { Request, Response, NextFunction } from 'express';
import { HttpError } from '../errors.js';

export function requireUser(req: Request, _res: Response, next: NextFunction) {
  if (!req.user) return next(new HttpError(401, 'Please sign in'));
  next();
}
/** An RCP user working in RCP mode. */
export function requireRcp(req: Request, _res: Response, next: NextFunction) {
  if (!req.user) return next(new HttpError(401, 'Please sign in'));
  if (req.user.kind !== 'rcp' || req.user.mode !== 'rcp') return next(new HttpError(403, 'RCP users only (switch to RCP mode)'));
  next();
}
export function requireAdmin(req: Request, _res: Response, next: NextFunction) {
  if (!req.user) return next(new HttpError(401, 'Please sign in'));
  if (!req.user.isAdmin || req.user.mode !== 'rcp') return next(new HttpError(403, 'Administrators only'));
  next();
}
