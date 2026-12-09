/**
 * users — administrators, resellers (admins) and customers. Admin area only.
 *
 *   /api/admin/admins      super admins      (super admin)
 *   /api/admin/resellers   resellers + ACL + limits + usage (super admin; a reseller reads his own usage)
 *   /api/admin/customers   customers         (super admin: all, admin: own, perm customers.manage)
 *   /api/admin/users/:id/{contacts,notes}    internal contacts and staff notes
 *
 * Linux side effects: `/etc/krevia/resellers/<username>.json` (0600) registry of every reseller; everything
 * else lives in the panel database (hosting accounts are provisioned by core/provision.ts).
 */
import { hasPerm } from '../../core/auth.ts';
import { all } from '../../core/db.ts';
import { defineModule, readSchema } from '../../core/modules.ts';
import { registerSearchProvider } from '../../core/search.ts';
import type { UserRow } from '../../core/types.ts';
import { registerAdmins } from './admins.ts';
import { getUser, syncRegistry } from './common.ts';
import { registerCustomers } from './customers.ts';
import { registerNotes } from './notes.ts';
import { registerResellers, resellerTerminateJob } from './resellers.ts';
import { seedUsers } from './seed.ts';

registerSearchProvider('users', (user, q) => {
  const term = q.trim();
  if (term.length < 2 || user.role === 'customer' || !hasPerm(user, 'customers.manage')) return [];
  const like = `%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const scope = user.role === 'super_admin' ? '1 = 1' : "u.role = 'customer' AND u.parent_id = ?";
  const rows = all<UserRow>(
    `SELECT u.* FROM users u WHERE ${scope} AND (u.username LIKE ? ESCAPE '\\' OR u.name LIKE ? ESCAPE '\\' OR u.email LIKE ? ESCAPE '\\' OR u.company LIKE ? ESCAPE '\\')
     ORDER BY u.name LIMIT 8`,
    ...(user.role === 'super_admin' ? [] : [user.id]), like, like, like, like,
  );
  const base = { super_admin: '/admin/admins', admin: '/admin/resellers', customer: '/admin/customers' } as const;
  const kind = { super_admin: 'administrator', admin: 'reseller', customer: 'pelanggan' } as const;
  return rows.map((u) => ({
    type: 'user',
    title: u.name || u.username,
    subtitle: [u.username, kind[u.role], u.company, u.email, u.status === 'suspended' ? 'ditangguhkan' : null].filter(Boolean).join(' · '),
    url: `${base[u.role]}/${u.id}`,
  }));
});

/** Keep the reseller registry (account/customer counters) fresh when accounts come and go. */
async function refreshRegistry(resellerId: number | null) {
  const reseller = getUser(resellerId);
  if (!reseller || reseller.role !== 'admin') return;
  await syncRegistry([], reseller);
}

export default defineModule({
  name: 'users',
  order: 110,
  schema: readSchema(import.meta.url),
  async routes(app) {
    registerAdmins(app);
    registerResellers(app);
    registerCustomers(app);
    registerNotes(app);
  },
  hooks: {
    'account.created': ({ account }) => refreshRegistry(account.reseller_id),
    'account.deleted': ({ account }) => refreshRegistry(account.reseller_id),
    'account.updated': ({ account }) => refreshRegistry(account.reseller_id),
  },
  jobs: { 'users.reseller.terminate': resellerTerminateJob },
  seed: seedUsers,
});
