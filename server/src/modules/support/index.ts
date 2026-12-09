/**
 * support — tickets, departments, announcements and knowledge base. See docs/api/support.md.
 *
 * Panel-private data only: no system users or daemons are touched. Attachments live under <dataDir>/attachments/
 * (mode 0700, served only through GET /api/support/attachments/:id/download) and are scanned with ClamAV when installed.
 */
import { mkdirSync } from 'node:fs';
import { all, scalar } from '../../core/db.ts';
import { registerUsageProvider } from '../../core/features.ts';
import { defineModule, readSchema } from '../../core/modules.ts';
import { registerSearchProvider } from '../../core/search.ts';
import { registerSettingDefaults } from '../../core/settings.ts';
import { auditSystem } from '../../core/audit.ts';
import { likeTerm } from '../../core/http.ts';
import { registerAnnouncementRoutes } from './announcements.ts';
import { ATTACH_DIR, cleanupOrphans, registerAttachmentRoutes, removeAttachmentFiles, type AttachmentRow } from './attachments.ts';
import { ensureDefaultDepartments, registerDepartmentRoutes } from './departments.ts';
import { registerKbRoutes } from './kb.ts';
import { seedSupport } from './seed.ts';
import { autoCloseTickets, registerTicketRoutes } from './tickets.ts';
import { customerSupportBase, PERM_MANAGE, SUPPORT_DEFAULTS, TICKET_FROM, ticketLink, ticketNumber, ticketScope } from './util.ts';

export { autoCloseTickets } from './tickets.ts';
export { cleanupOrphans } from './attachments.ts';

registerSettingDefaults('support', SUPPORT_DEFAULTS);
registerUsageProvider('support_tickets', (a) => Number(scalar(`SELECT COUNT(*) FROM support_tickets WHERE account_id = ? AND status != 'closed'`, a.id)));

registerSearchProvider('support', (user, q) => {
  const term = q.trim();
  if (term.length < 2) return [];
  const like = likeTerm(term);
  const scope = ticketScope(user);
  const tickets = all<{ id: number; subject: string; status: string; requester_name: string }>(
    `SELECT t.id, t.subject, t.status, tu.name AS requester_name ${TICKET_FROM} WHERE ${scope.where} AND (t.subject LIKE ? ESCAPE '\\' OR t.id = ?) ORDER BY t.last_reply_at DESC LIMIT 8`,
    ...scope.params, like, Number(term.replace(/^kp-?0*/i, '')) || -1,
  );
  const articles = all<{ title: string; slug: string; summary: string }>(
    `SELECT title, slug, summary FROM support_kb_articles WHERE is_published = 1 AND (title LIKE ? ESCAPE '\\' OR summary LIKE ? ESCAPE '\\') ORDER BY views DESC LIMIT 5`,
    like, like,
  );
  // Customers read the help center inside a hosting account; without any account there is no KB route for them.
  const kbBase = user.role === 'customer' ? customerSupportBase(user.id) : '/admin/support';
  return [
    ...tickets.map((t) => ({ type: 'ticket', title: `${ticketNumber(t.id)} ${t.subject}`, subtitle: `${t.status} - ${t.requester_name}`, url: ticketLink(user, t.id) })),
    ...(kbBase ? articles.map((a) => ({ type: 'kb', title: a.title, subtitle: a.summary.slice(0, 120), url: `${kbBase}/kb/${a.slug}` })) : []),
  ];
});

export default defineModule({
  name: 'support',
  order: 800,
  schema: readSchema(import.meta.url),
  features: [{ key: 'support', group: 'support', label: { id: 'Tiket dukungan', en: 'Support tickets' }, description: { id: 'Pelanggan dapat membuka tiket terkait akun hosting ini.', en: 'Customers can open tickets related to this hosting account.' } }],
  permissions: [
    {
      key: PERM_MANAGE,
      group: 'support',
      label: { id: 'Kelola tiket & pengumuman pelanggan', en: 'Manage customer tickets & announcements' },
      description: { id: 'Menjawab tiket pelanggan sendiri, membuat balasan tersimpan, dan mengumumkan kepada pelanggan.', en: 'Answer own customers\' tickets, keep canned replies and announce to customers.' },
      default: true,
    },
  ],
  init() {
    ensureDefaultDepartments();
    mkdirSync(ATTACH_DIR, { recursive: true, mode: 0o700 });
  },
  routes(app) {
    registerTicketRoutes(app);
    registerAttachmentRoutes(app);
    registerDepartmentRoutes(app);
    registerAnnouncementRoutes(app);
    registerKbRoutes(app);
  },
  hooks: {
    // Rows cascade through foreign keys; only the files on disk need explicit removal.
    'user.deleting': ({ user }) => {
      const files = all<AttachmentRow>(
        'SELECT * FROM support_attachments WHERE user_id = ? OR ticket_id IN (SELECT id FROM support_tickets WHERE user_id = ?)',
        user.id, user.id,
      );
      removeAttachmentFiles(files);
    },
  },
  timers: [
    {
      name: 'maintenance',
      everyMs: 30 * 60_000,
      run() {
        const closed = autoCloseTickets();
        const removed = cleanupOrphans(24);
        if (closed || removed) auditSystem('support.maintenance', { details: { auto_closed: closed, orphan_files_removed: removed } });
      },
    },
  ],
  seed: seedSupport,
});
