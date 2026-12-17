export type Mode = 'rcp' | 'client';

/** The signed-in person as every route sees them. */
export interface PortalUser {
  id: number;
  email: string;
  name: string;
  kind: 'rcp' | 'external';
  /** The mode the person is working in: an RCP user who is also a job contact can switch to client mode. */
  mode: Mode;
  isAdmin: boolean;
  resourceNo: string | null;
  canClientMode: boolean;
  impersonatedBy?: { id: number; email: string };
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request { user?: PortalUser }
  }
}
