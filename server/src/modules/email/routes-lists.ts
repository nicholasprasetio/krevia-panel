/** Hosting-area routes: mailing lists and their members. */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { audit } from '../../core/audit.ts';
import { all, get, insert, paginate, run, scalar, tx } from '../../core/db.ts';
import { assertLimit } from '../../core/features.ts';
import { httpError, likeTerm, listQuery } from '../../core/http.ts';
import type { AccountRow } from '../../core/types.ts';
import { zDomain, zEmail, zEmailLocal } from '../../core/validators.ts';
import { MAX_LIST_MEMBERS, addressTaken, addressTakenError, mailDomainOrFail, maildirOf, type ListMemberRow, type ListRow } from './common.ts';
import { accountFor, commit, paramId, reinsert, zBoolish, parse } from './helpers.ts';
import { assertNoSymlinks, ensureMaildir, rebuildMaps, removeMaildir, syncListSieve } from './provision.ts';
import { ensureEmailDomain } from './service.ts';

const memberInput = z.union([zEmail.transform((email) => ({ email, name: '' })), z.object({ email: zEmail, name: z.string().trim().max(100).optional().default('') })]);

const listFields = {
  title: z.string().trim().max(100),
  description: z.string().trim().max(500),
  owner_email: zEmail,
  post_policy: z.enum(['members', 'anyone', 'owner']),
  reply_to: z.enum(['list', 'sender']),
  subject_prefix: z.string().trim().max(40).regex(/^[\p{L}\p{N} _\-.:]*$/u, 'Awalan subjek hanya huruf, angka, spasi dan - _ . : (tanda [ ] ditambahkan otomatis). / Prefix allows letters, digits, space and - _ . : (the [ ] brackets are added automatically).'),
  enabled: zBoolish,
};

const createSchema = z.object({
  local: zEmailLocal,
  domain: zDomain,
  title: listFields.title.default(''),
  description: listFields.description.default(''),
  owner_email: listFields.owner_email,
  post_policy: listFields.post_policy.default('members'),
  reply_to: listFields.reply_to.default('list'),
  subject_prefix: listFields.subject_prefix.default(''),
  members: z.array(memberInput).max(MAX_LIST_MEMBERS).default([]),
});

const patchSchema = z
  .object({
    title: listFields.title.optional(), description: listFields.description.optional(), owner_email: listFields.owner_email.optional(),
    post_policy: listFields.post_policy.optional(), reply_to: listFields.reply_to.optional(), subject_prefix: listFields.subject_prefix.optional(), enabled: listFields.enabled.optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: 'Tidak ada perubahan. / Nothing to change.' });

function view(l: ListRow) {
  return {
    id: l.id, address: l.address, local: l.local, domain: l.domain, domain_id: l.domain_id, title: l.title, description: l.description,
    owner_email: l.owner_email, post_policy: l.post_policy, reply_to: l.reply_to, subject_prefix: l.subject_prefix, enabled: !!l.enabled,
    members_count: Number(scalar('SELECT COUNT(*) FROM email_list_members WHERE list_id = ?', l.id)), created_at: l.created_at, updated_at: l.updated_at,
  };
}

export function registerListRoutes(app: FastifyInstance) {
  const base = '/accounts/:accountId/email/lists';
  const listOf = (account: Pick<AccountRow, 'id'>, id: number) => {
    const l = get<ListRow>('SELECT * FROM email_lists WHERE id = ? AND account_id = ?', id, account.id);
    if (!l) throw httpError.notFound({ id: 'Milis tidak ditemukan.', en: 'Mailing list not found.' });
    return l;
  };

  app.get(base, async (req) => {
    const account = accountFor(req, 'mailing_lists');
    const q = listQuery(req);
    let sql = 'SELECT * FROM email_lists WHERE account_id = ?';
    const params: (string | number)[] = [account.id];
    if (q.search) {
      sql += " AND (address LIKE ? ESCAPE '\\' OR title LIKE ? ESCAPE '\\')";
      params.push(likeTerm(q.search), likeTerm(q.search));
    }
    const page = paginate<ListRow>(sql, params, { page: q.page, perPage: q.perPage, orderBy: `address ${q.order}` });
    return { ...page, items: page.items.map(view) };
  });

  app.post(base, async (req, reply) => {
    const account = accountFor(req, 'mailing_lists', true);
    const body = parse(createSchema, req.body, req);
    const domain = mailDomainOrFail(account, body.domain);
    assertLimit(account, 'max_mailing_lists', Number(scalar('SELECT COUNT(*) FROM email_lists WHERE account_id = ?', account.id)));
    const address = `${body.local}@${domain.name}`;
    if (addressTaken(address)) throw addressTakenError(address);
    if (addressTaken(`${body.local}-owner@${domain.name}`)) throw addressTakenError(`${body.local}-owner@${domain.name}`);
    const members = [...new Map(body.members.map((m) => [m.email, m])).values()];
    ensureEmailDomain(domain);
    const id = tx(() => {
      const listId = insert('email_lists', {
        account_id: account.id, domain_id: domain.id, domain: domain.name, local: body.local, address, title: body.title, description: body.description,
        owner_email: body.owner_email, post_policy: body.post_policy, reply_to: body.reply_to, subject_prefix: body.subject_prefix,
      });
      for (const m of members) insert('email_list_members', { list_id: listId, email: m.email, name: m.name });
      return listId;
    });
    // undo: drop the row and re-render the maps (they may already contain the list when the Sieve step failed)
    await commit(async () => { run('DELETE FROM email_lists WHERE id = ?', id); await rebuildMaps().catch(() => undefined); }, async () => {
      await ensureMaildir(account, domain.name, body.local);
      await rebuildMaps();
      await syncListSieve(account, listOf(account, id));
    });
    audit(req, 'email.list.create', { accountId: account.id, target: address, details: { members: members.length, post_policy: body.post_policy } });
    reply.code(201);
    return view(listOf(account, id));
  });

  app.get(`${base}/:id`, async (req) => view(listOf(accountFor(req, 'mailing_lists'), paramId(req))));

  app.patch(`${base}/:id`, async (req) => {
    const account = accountFor(req, 'mailing_lists', true);
    const l = listOf(account, paramId(req));
    const body = parse(patchSchema, req.body, req);
    const cols = Object.keys(body) as (keyof typeof body)[];
    run(`UPDATE email_lists SET ${cols.map((c) => `${c} = ?`).join(', ')}, updated_at = datetime('now') WHERE id = ?`, ...cols.map((c) => (typeof body[c] === 'boolean' ? (body[c] ? 1 : 0) : body[c]) as string | number), l.id);
    await commit(async () => { reinsert('email_lists', l as unknown as Record<string, unknown>); await rebuildMaps().catch(() => undefined); }, async () => {
      await rebuildMaps();
      await syncListSieve(account, listOf(account, l.id));
    });
    audit(req, 'email.list.update', { accountId: account.id, target: l.address, details: body });
    return view(listOf(account, l.id));
  });

  app.delete(`${base}/:id`, async (req) => {
    const account = accountFor(req, 'mailing_lists', true);
    const l = listOf(account, paramId(req));
    await assertNoSymlinks(account, maildirOf(account, l.domain, l.local)); // refuse before anything is deleted
    const members = all('SELECT * FROM email_list_members WHERE list_id = ?', l.id);
    run('DELETE FROM email_lists WHERE id = ?', l.id);
    await commit(() => tx(() => { reinsert('email_lists', l as unknown as Record<string, unknown>); for (const m of members) reinsert('email_list_members', m); }));
    await removeMaildir(account, l.domain, l.local);
    audit(req, 'email.list.delete', { accountId: account.id, target: l.address });
    return { ok: true };
  });

  // ----------------------------------------------------------------- members
  app.get(`${base}/:id/members`, async (req) => {
    const account = accountFor(req, 'mailing_lists');
    const l = listOf(account, paramId(req));
    const q = listQuery(req);
    let sql = 'SELECT * FROM email_list_members WHERE list_id = ?';
    const params: (string | number)[] = [l.id];
    if (q.search) {
      sql += " AND (email LIKE ? ESCAPE '\\' OR name LIKE ? ESCAPE '\\')";
      params.push(likeTerm(q.search), likeTerm(q.search));
    }
    return paginate<ListMemberRow>(sql, params, { page: q.page, perPage: q.perPage, orderBy: `email ${q.order}` });
  });

  app.post(`${base}/:id/members`, async (req, reply) => {
    const account = accountFor(req, 'mailing_lists', true);
    const l = listOf(account, paramId(req));
    const body = parse(z.object({ members: z.array(memberInput).min(1).max(MAX_LIST_MEMBERS) }), req.body, req);
    const existing = new Set(all<{ email: string }>('SELECT email FROM email_list_members WHERE list_id = ?', l.id).map((m) => m.email.toLowerCase()));
    const fresh = [...new Map(body.members.map((m) => [m.email, m])).values()].filter((m) => !existing.has(m.email));
    if (existing.size + fresh.length > MAX_LIST_MEMBERS) {
      throw httpError.limit({ id: `Milis dapat memiliki maksimal ${MAX_LIST_MEMBERS} anggota.`, en: `A mailing list can have at most ${MAX_LIST_MEMBERS} members.` });
    }
    const ids = tx(() => fresh.map((m) => insert('email_list_members', { list_id: l.id, email: m.email, name: m.name })));
    await commit(() => tx(() => { for (const i of ids) run('DELETE FROM email_list_members WHERE id = ?', i); }), async () => { await syncListSieve(account, l); });
    audit(req, 'email.list.members_add', { accountId: account.id, target: l.address, details: { added: fresh.length } });
    reply.code(201);
    return { added: fresh.length, skipped: body.members.length - fresh.length, total: existing.size + fresh.length };
  });

  app.delete(`${base}/:id/members/:memberId`, async (req) => {
    const account = accountFor(req, 'mailing_lists', true);
    const l = listOf(account, paramId(req));
    const member = get<ListMemberRow>('SELECT * FROM email_list_members WHERE id = ? AND list_id = ?', paramId(req, 'memberId'), l.id);
    if (!member) throw httpError.notFound({ id: 'Anggota tidak ditemukan.', en: 'Member not found.' });
    run('DELETE FROM email_list_members WHERE id = ?', member.id);
    await commit(() => { reinsert('email_list_members', member as unknown as Record<string, unknown>); }, async () => { await syncListSieve(account, l); });
    audit(req, 'email.list.member_remove', { accountId: account.id, target: l.address, details: { email: member.email } });
    return { ok: true };
  });
}
