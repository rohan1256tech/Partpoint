import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { parse } from '../../lib/validate.js';
import { currentUser, type Authenticate } from '../../plugins/auth.js';
import type { UsersService } from './users.service.js';

interface Deps {
  users: UsersService;
  authenticate: Authenticate;
}

/** Mounted at /v1. The signed-in user's own account. */
export const meRoutes: FastifyPluginAsync<Deps> = async (app, { users, authenticate }) => {
  // Pending users may see their own profile (to show "awaiting approval"), and an admin who has
  // not set up 2FA yet may too: the panel needs it to show the 2FA setup screen.
  app.get('/me', { preHandler: authenticate({ allowPending: true, allowWithoutMfa: true, allowUnapprovedLogin: true }) }, async (req) => {
    const { id, loginPending } = currentUser(req);
    const me = await users.getWithProfile(id);
    // Until this login is approved, show only the name.
    return loginPending ? { ...me, status: 'pending', phone: null, email: null, profile: null, loginPending } : { ...me, loginPending };
  });

  app.put('/me/shop-location', { preHandler: authenticate({ roles: ['wholesaler'] }) }, async (req) =>
    users.setShopLocation(
      currentUser(req).id,
      parse(z.object({ latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180) }), req.body),
    ),
  );
};

const idParams = z.object({ id: z.uuid() });
const loginParams = z.object({ id: z.uuid(), sessionId: z.uuid() });
const listQuery = z.object({
  status: z.enum(['pending', 'approved', 'blocked']).optional(),
  role: z.enum(['retailer', 'wholesaler', 'delivery']).optional(),
  q: z.string().trim().min(2).max(100).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: z.string().max(200).optional(),
});
const reasonBody = z.object({ reason: z.string().trim().min(1).max(500) });
const optionalReasonBody = z.object({ reason: z.string().trim().min(1).max(500).optional() }).default({});

/** Mounted at /v1/admin/users. User approval and blocking. */
export const adminUserRoutes: FastifyPluginAsync<Deps> = async (app, { users, authenticate }) => {
  app.addHook('preHandler', authenticate({ roles: ['admin'] }));

  app.get('/', async (req) => users.list(parse(listQuery, req.query)));

  app.get('/:id', async (req) => users.getForAdmin(parse(idParams, req.params).id));

  app.post('/:id/approve', async (req) => {
    const { id } = parse(idParams, req.params);
    const { reason } = parse(optionalReasonBody, req.body ?? {});
    return users.setStatus(currentUser(req).id, id, 'approved', reason ?? null, req.ip).then((u) => users.getForAdmin(u.id));
  });

  app.post('/:id/logins/:sessionId/approve', async (req) => {
    const { id, sessionId } = parse(loginParams, req.params);
    return users.decideLogin(currentUser(req).id, id, sessionId, true, req.ip);
  });

  app.post('/:id/logins/:sessionId/reject', async (req) => {
    const { id, sessionId } = parse(loginParams, req.params);
    return users.decideLogin(currentUser(req).id, id, sessionId, false, req.ip);
  });

  /** Returns a new temporary password once; it is stored only as a hash. */
  app.post('/:id/reset-password', async (req, reply) => {
    const { id } = parse(idParams, req.params);
    void reply.header('cache-control', 'no-store');
    return { password: await users.resetPassword(currentUser(req).id, id, req.ip) };
  });

  app.post('/:id/block', async (req) => {
    const { id } = parse(idParams, req.params);
    const { reason } = parse(reasonBody, req.body);
    return users.setStatus(currentUser(req).id, id, 'blocked', reason, req.ip).then((u) => users.getForAdmin(u.id));
  });
};
