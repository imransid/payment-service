import type { AuthenticatedClientApp } from '../../application/authenticated-client-app.js';

// Adds our fields to Express's Request type, so guards and decorators can share them type-safely.
declare module 'express-serve-static-core' {
  interface Request {
    /** Set by the API key guard. */
    clientApp?: AuthenticatedClientApp;
    /** Who performed an admin action, for the audit log. Set by the admin key guard. */
    adminActor?: string;
  }
}
