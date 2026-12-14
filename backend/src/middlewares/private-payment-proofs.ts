import type { Core } from '@strapi/strapi';
import path from 'node:path';

/** The existing Railway uploads volume remains usable, but proof files are never public. */
export default (_config: unknown, _context: { strapi: Core.Strapi }) =>
  async (ctx: { path: string; status: number }, next: () => Promise<unknown>) => {
    let pathname = ctx.path;
    try { pathname = decodeURIComponent(pathname); } catch { /* Keep the raw path. */ }
    pathname = path.posix.normalize(pathname).toLowerCase();
    if (pathname === '/uploads/payment-proofs' || pathname.startsWith('/uploads/payment-proofs/')) {
      ctx.status = 404;
      return;
    }
    await next();
  };
