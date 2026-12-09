/**
 * Rendering and applying the live mail configuration:
 *   - Postfix lookup tables in /etc/postfix/krevia/ (postmap'd, `postfix check`, reload)
 *   - Dovecot passwd-file /etc/dovecot/krevia/passwd (users, quota, login flags)
 *   - per-mailbox / per-list Sieve scripts (<maildir>/.dovecot.sieve, compiled with sievec)
 * Everything is rendered from the panel database, so a rebuild is always idempotent. Files are only
 * rewritten when their content changed, and every change is rolled back if validation fails.
 */
import { lstat } from 'node:fs/promises';
import { all, json } from '../../core/db.ts';
import { httpError } from '../../core/http.ts';
import { getSetting } from '../../core/settings.ts';
import { allowCommands, sys } from '../../core/system.ts';
import type { AccountRow, DomainRow } from '../../core/types.ts';
import { sqlDate } from '../../core/util.ts';
import {
  DOVECOT_DIR, DOVECOT_PASSWD, MAP_DIR_MODE, MAP_GROUP, MAP_MODE, POSTFIX_DIR, POSTFIX_FILES, SIEVEC, SIEVE_FILE, destinationsOf, effectiveRouting, maildirOf, mailRoot,
  type EmailDomainRow, type FilterRow, type ForwarderRow, type ListMemberRow, type ListRow, type MailboxRow, type ResponderRow,
} from './common.ts';
import { buildListSieve, buildMailboxSieve } from './sieve.ts';

allowCommands([SIEVEC]);

export const rebuildState: { at: string | null; error: string | null; changed: string[]; runs: number } = { at: null, error: null, changed: [], runs: 0 };

let chain: Promise<unknown> = Promise.resolve();
/** Serialise all writers of the shared mail files. */
export function serial<T>(fn: () => Promise<T>): Promise<T> {
  const run = chain.then(fn);
  chain = run.catch(() => undefined);
  return run;
}

interface FileSpec {
  path: string;
  content: string;
  mode: number;
  postmap?: boolean;
  group?: string;
}

const ascii = (s: string, max = 200) => s.replace(/[^\x20-\x7e]/g, '').replace(/\s+/g, ' ').trim().slice(0, max);

/** Render every shared file from the database. */
export async function renderShared(): Promise<FileSpec[]> {
  const accounts = new Map(all<AccountRow>('SELECT * FROM accounts').map((a) => [a.id, a]));
  const domains = all<DomainRow>('SELECT * FROM domains');
  const eds = new Map(all<EmailDomainRow>('SELECT * FROM email_domains').map((e) => [e.domain_id, e]));
  const mailboxes = all<MailboxRow>('SELECT * FROM email_mailboxes ORDER BY address');
  const forwarders = all<ForwarderRow>('SELECT * FROM email_forwarders ORDER BY address');
  const lists = all<ListRow>('SELECT * FROM email_lists ORDER BY address');

  const mailDomains = domains.filter((d) => (d.type === 'primary' || d.type === 'addon') && accounts.has(d.account_id));
  const routingOf = new Map(mailDomains.map((d) => [d.id, effectiveRouting(eds.get(d.id))]));
  const local = new Set(mailDomains.filter((d) => routingOf.get(d.id) === 'local').map((d) => d.name.toLowerCase()));
  const byName = new Map(mailDomains.map((d) => [d.name.toLowerCase(), d]));

  const vdomains = new Set(local);
  const aliasLines = new Map<string, string[]>();
  const addAlias = (src: string, dest: string) => {
    const k = src.toLowerCase();
    const arr = aliasLines.get(k) ?? [];
    if (!arr.includes(dest)) arr.push(dest);
    aliasLines.set(k, arr);
  };
  for (const d of domains.filter((x) => x.type === 'alias' && x.parent_id)) {
    const parent = domains.find((p) => p.id === d.parent_id);
    if (parent && local.has(parent.name.toLowerCase())) {
      vdomains.add(d.name.toLowerCase());
      addAlias(`@${d.name}`, `@${parent.name}`);
    }
  }
  const relay = mailDomains.filter((d) => routingOf.get(d.id) === 'backup').map((d) => d.name.toLowerCase());

  const known = new Map<string, string[]>(); // domain -> addresses that exist locally (for catch-all / default action guards)
  const noteKnown = (domain: string, address: string) => known.set(domain, [...(known.get(domain) ?? []), address.toLowerCase()]);
  const wildcard = new Set<string>();
  const domainForwarded = new Set<string>(); // domains with a domain forwarder (@a -> @b): every address is valid

  const vmailboxes: string[] = [];
  const recipient = new Map<string, string>();
  const sender = new Map<string, string>();
  for (const m of mailboxes) {
    if (!local.has(m.domain.toLowerCase())) continue;
    vmailboxes.push(`${m.address}\t${m.domain}/${m.local}/`);
    noteKnown(m.domain.toLowerCase(), m.address);
    if (!m.incoming_enabled) recipient.set(m.address.toLowerCase(), 'REJECT Kotak surat ini sedang tidak menerima email.');
    if (!m.outgoing_enabled || accounts.get(m.account_id)?.status === 'suspended') {
      sender.set(m.address.toLowerCase(), 'REJECT Pengiriman email dari alamat ini sedang dinonaktifkan.');
    }
  }
  for (const l of lists) {
    if (!local.has(l.domain.toLowerCase())) continue;
    vmailboxes.push(`${l.address}\t${l.domain}/${l.local}/`);
    noteKnown(l.domain.toLowerCase(), l.address);
    addAlias(`${l.local}-owner@${l.domain}`, l.owner_email);
    noteKnown(l.domain.toLowerCase(), `${l.local}-owner@${l.domain}`);
  }
  for (const f of forwarders) {
    if (!local.has(f.domain.toLowerCase())) continue;
    const dests = destinationsOf(f);
    if (!dests.length) continue;
    for (const d of dests) addAlias(f.address, d);
    if (f.local === '') {
      wildcard.add(f.domain.toLowerCase());
      domainForwarded.add(f.domain.toLowerCase());
    }
    else noteKnown(f.domain.toLowerCase(), f.address);
  }
  for (const d of mailDomains) {
    const ed = eds.get(d.id);
    const name = d.name.toLowerCase();
    if (!local.has(name) || !ed) continue;
    if (ed.default_action === 'forward' && ed.default_target && !wildcard.has(name)) {
      addAlias(`@${name}`, ed.default_target);
      wildcard.add(name);
    }
  }
  // A catch-all alias would also swallow existing mailboxes: give each of them an alias to itself.
  for (const dom of wildcard) {
    for (const addr of known.get(dom) ?? []) if (!aliasLines.has(addr)) addAlias(addr, addr);
  }
  // Default address (reject with a message / discard) + guards against subdomain matching.
  for (const d of mailDomains) {
    const name = d.name.toLowerCase();
    if (!local.has(name)) continue;
    const ed = eds.get(d.id);
    const msg = ascii(ed?.default_message ?? '');
    // A domain forwarder accepts every address, so the default address never applies there.
    if (!domainForwarded.has(name) && (ed?.default_action === 'discard' || (ed?.default_action === 'reject' && msg))) {
      recipient.set(name, ed!.default_action === 'discard' ? 'DISCARD Dibuang oleh alamat bawaan.' : `REJECT ${msg}`);
      for (const addr of known.get(name) ?? []) if (!recipient.has(addr)) recipient.set(addr, 'DUNNO');
    } else if (!recipient.has(name)) recipient.set(name, 'DUNNO');
  }
  void byName;

  const senderLogin = mailboxes.filter((m) => local.has(m.domain.toLowerCase())).map((m) => `${m.address.toLowerCase()}\t${m.address.toLowerCase()}`);
  const mapText = (lines: string[]) => (lines.length ? `${lines.sort().join('\n')}\n` : '');
  const header = '# Dikelola otomatis oleh Krevia Panel (modul email). Jangan diedit manual.\n';
  const aliasOut = [...aliasLines.entries()].map(([k, v]) => `${k}\t${v.join(', ')}`);
  const specs: FileSpec[] = [
    { path: POSTFIX_FILES.virtualDomains, content: header + mapText([...vdomains].map((d) => `${d}\tOK`)), mode: MAP_MODE, group: MAP_GROUP, postmap: true },
    { path: POSTFIX_FILES.virtualMailboxes, content: header + mapText(vmailboxes), mode: MAP_MODE, group: MAP_GROUP, postmap: true },
    { path: POSTFIX_FILES.virtualAliases, content: header + mapText(aliasOut), mode: MAP_MODE, group: MAP_GROUP, postmap: true },
    { path: POSTFIX_FILES.relayDomains, content: header + mapText(relay.map((d) => `${d}\tOK`)), mode: MAP_MODE, group: MAP_GROUP, postmap: true },
    { path: POSTFIX_FILES.recipientAccess, content: header + mapText([...recipient.entries()].map(([k, v]) => `${k}\t${v}`)), mode: MAP_MODE, group: MAP_GROUP, postmap: true },
    { path: POSTFIX_FILES.senderAccess, content: header + mapText([...sender.entries()].map(([k, v]) => `${k}\t${v}`)), mode: MAP_MODE, group: MAP_GROUP, postmap: true },
    // smtpd_sender_login_maps: a mailbox may only be used as the envelope sender by its own SASL login
    // (reject_sender_login_mismatch on submission/smtps), so no customer can spoof another customer's address.
    { path: POSTFIX_FILES.senderLogin, content: header + mapText(senderLogin), mode: MAP_MODE, group: MAP_GROUP, postmap: true },
  ];

  // Dovecot passwd-file
  const lines: string[] = [];
  for (const m of mailboxes) {
    const a = accounts.get(m.account_id);
    if (!a) continue;
    const ids = a.uid && a.gid ? { uid: a.uid, gid: a.gid } : await sys.ids(a.username);
    const extra = [m.quota_mb > 0 ? `userdb_quota_storage_size=${m.quota_mb}M` : '', !m.login_enabled || a.status === 'suspended' ? 'nologin=y' : ''].filter(Boolean).join(' ');
    lines.push(`${m.address}:${m.password_hash}:${ids.uid}:${ids.gid}::${maildirOf(a, m.domain, m.local)}::${extra}`);
  }
  for (const l of lists) {
    const a = accounts.get(l.account_id);
    if (!a) continue;
    const ids = a.uid && a.gid ? { uid: a.uid, gid: a.gid } : await sys.ids(a.username);
    lines.push(`${l.address}:*:${ids.uid}:${ids.gid}::${maildirOf(a, l.domain, l.local)}::nologin=y`);
  }
  specs.push({ path: DOVECOT_PASSWD, content: `${lines.sort().join('\n')}${lines.length ? '\n' : ''}`, mode: 0o640, group: 'dovecot' });
  return specs;
}

async function restore(prev: Map<string, string | null>, specs: FileSpec[]) {
  for (const [path, old] of prev) {
    try {
      const spec = specs.find((s) => s.path === path);
      if (old === null) await sys.remove(path);
      else {
        await sys.writeFile(path, old, { mode: spec?.mode ?? 0o644 });
        // the atomic write leaves root:root; Dovecot must still be able to read its user file
        if (spec?.group) await sys.exec('chown', [`root:${spec.group}`, path], { allowFail: true });
      }
      if (spec?.postmap && old !== null) await sys.exec('postmap', [`hash:${path}`], { allowFail: true });
      if (spec?.postmap && old === null) await sys.remove(`${path}.db`).catch(() => undefined);
    } catch {
      /* best effort */
    }
  }
}

/** Write changed files, validate, reload. Rolls everything back when something fails. */
export async function applyShared(): Promise<string[]> {
  const specs = await renderShared();
  const prev = new Map<string, string | null>();
  const changed: FileSpec[] = [];
  for (const s of specs) {
    const cur = await sys.readFile(s.path);
    if (cur !== s.content) {
      prev.set(s.path, cur);
      changed.push(s);
    }
  }
  if (!changed.length) return [];
  try {
    await sys.mkdir(POSTFIX_DIR, { mode: MAP_DIR_MODE });
    await sys.exec('chown', [`root:${MAP_GROUP}`, POSTFIX_DIR], { allowFail: true });
    await sys.mkdir(DOVECOT_DIR, { mode: 0o750 });
    for (const s of changed) {
      await sys.writeFile(s.path, s.content, { mode: s.mode });
      if (s.group) await sys.exec('chown', [`root:${s.group}`, s.path]);
      if (s.postmap) await sys.exec('postmap', [`hash:${s.path}`]);
    }
    if (changed.some((s) => s.postmap)) {
      await sys.exec('postfix', ['check']);
      await sys.service('postfix', 'reload');
    }
    if (changed.some((s) => s.path === DOVECOT_PASSWD)) await sys.exec('doveadm', ['auth', 'cache', 'flush'], { allowFail: true });
  } catch (e) {
    await restore(prev, specs);
    rebuildState.error = (e as Error).message;
    throw httpError.server({
      id: 'Konfigurasi email gagal diterapkan, perubahan dibatalkan. Hubungi dukungan jika masalah berlanjut.',
      en: 'The mail configuration could not be applied; the change was rolled back. Contact support if this keeps happening.',
    }, { cause: (e as Error).message });
  }
  rebuildState.error = null;
  return changed.map((c) => c.path);
}

let sievecOk: boolean | null = null;
async function hasSievec(): Promise<boolean> {
  if (sievecOk === null) sievecOk = (await sys.exec('test', ['-x', SIEVEC], { allowFail: true })).code === 0;
  return sievecOk;
}

/**
 * The account user owns everything below its home directory and could replace a directory with a
 * symlink (e.g. ~/mail/example.com -> /etc). The panel works as root, so before creating, chowning,
 * writing or deleting anything in a Maildir every existing path component below the home must be a
 * real directory, never a symlink.
 */
export async function assertNoSymlinks(account: Pick<AccountRow, 'home_dir'>, target: string): Promise<void> {
  const home = account.home_dir.replace(/\/+$/, '');
  if (!target.startsWith(home + '/')) throw unsafePath();
  const segs = target.slice(home.length + 1).split('/');
  let cur = home;
  for (const seg of segs) {
    if (!seg || seg === '.' || seg === '..' || seg.includes('\0')) throw unsafePath();
    cur += '/' + seg;
    let st;
    try {
      st = await lstat(sys.path(cur));
    } catch {
      return; // the rest does not exist yet
    }
    if (st.isSymbolicLink()) throw unsafePath();
  }
}

function unsafePath() {
  return httpError.conflict({
    id: 'Folder email di akun ini berisi tautan (symlink) yang tidak diizinkan. Hapus tautan tersebut atau hubungi dukungan.',
    en: 'The mail folder of this account contains a symbolic link, which is not allowed. Remove it or contact support.',
  });
}

/** Create the Maildir skeleton owned by the account user (idempotent). */
export async function ensureMaildir(account: AccountRow, domain: string, local: string) {
  const owner = account.uid && account.gid ? { uid: account.uid, gid: account.gid } : account.username;
  const root = mailRoot(account);
  const dir = maildirOf(account, domain, local);
  await assertNoSymlinks(account, dir);
  for (const d of [root, `${root}/${domain}`, dir]) await sys.mkdir(d, { mode: 0o700, owner });
  for (const sub of ['cur', 'new', 'tmp']) {
    await assertNoSymlinks(account, `${dir}/${sub}`);
    await sys.mkdir(`${dir}/${sub}`, { mode: 0o700, owner });
  }
}

export async function removeMaildir(account: AccountRow, domain: string, local: string) {
  const dir = maildirOf(account, domain, local);
  const root = `${mailRoot(account)}/`;
  const rel = dir.slice(root.length).split('/');
  if (!dir.startsWith(root) || rel.length !== 2) throw httpError.server({ id: 'Lokasi kotak surat tidak valid.', en: 'Invalid mailbox location.' });
  await assertNoSymlinks(account, dir);
  await sys.remove(dir, { recursive: true });
}

/** Write (or remove) a Sieve script. Returns true when the file changed. Restores the old script when it does not compile. */
export async function writeSieve(account: AccountRow, domain: string, local: string, content: string | null): Promise<boolean> {
  const dir = maildirOf(account, domain, local);
  const path = `${dir}/${SIEVE_FILE}`;
  await assertNoSymlinks(account, path);
  const old = await sys.readFile(path);
  if (old === content) return false;
  if (content === null) {
    await sys.remove(path);
    await sys.remove(path.replace(/\.sieve$/, '.svbin')).catch(() => undefined);
    return true;
  }
  await ensureMaildir(account, domain, local);
  const owner = account.uid && account.gid ? { uid: account.uid, gid: account.gid } : account.username;
  await sys.writeFile(path, content, { mode: 0o600, owner });
  if (await hasSievec()) {
    const r = await sys.exec(SIEVEC, [path], { allowFail: true, accountId: account.id, ...(account.uid && account.gid ? { uid: account.uid, gid: account.gid } : {}) });
    if (r.code !== 0) {
      if (old === null) await sys.remove(path).catch(() => undefined);
      else await sys.writeFile(path, old, { mode: 0o600, owner });
      throw httpError.badRequest({
        id: 'Aturan email tidak dapat dipakai oleh server (skrip Sieve tidak valid). Periksa kembali isian filter atau autoresponder.',
        en: 'The mail server rejected these rules (invalid Sieve script). Check the filter or autoresponder fields.',
      }, { detail: r.stderr.slice(0, 300) });
    }
  }
  return true;
}

export function loadServerTimezone(): string {
  return getSetting<{ timezone?: string }>('server', {}).timezone || 'Asia/Jakarta';
}

/** Regenerate the Sieve script of one mailbox from filters + autoresponder. */
export async function syncMailboxSieve(account: AccountRow, mailbox: Pick<MailboxRow, 'id' | 'domain' | 'local' | 'address'>): Promise<boolean> {
  const filters = all<FilterRow>('SELECT * FROM email_filters WHERE mailbox_id = ? ORDER BY position, id', mailbox.id);
  const responder = all<ResponderRow>('SELECT * FROM email_autoresponders WHERE mailbox_id = ?', mailbox.id)[0];
  const script = buildMailboxSieve({ address: mailbox.address, filters, responder, timezone: loadServerTimezone() });
  return writeSieve(account, mailbox.domain, mailbox.local, script);
}

export async function syncListSieve(account: AccountRow, list: ListRow): Promise<boolean> {
  const members = all<ListMemberRow>('SELECT * FROM email_list_members WHERE list_id = ? ORDER BY email', list.id).map((m) => m.email.toLowerCase());
  return writeSieve(account, list.domain, list.local, buildListSieve({ list, members }));
}

/** Rebuild shared files only (fast path used by most mutations). */
export function rebuildMaps(): Promise<string[]> {
  return serial(async () => {
    const changed = await applyShared();
    rebuildState.at = sqlDate();
    rebuildState.changed = changed;
    rebuildState.runs++;
    return changed;
  });
}

/** Full rebuild: shared files + every Sieve script + Maildir skeletons. Used after restores and by the admin "rebuild" action. */
export function rebuildEverything(): Promise<{ files: string[]; sieve: number; failed: string[] }> {
  return serial(async () => {
    const files = await applyShared();
    let sieve = 0;
    const accounts = new Map(all<AccountRow>('SELECT * FROM accounts').map((a) => [a.id, a]));
    const failed: string[] = [];
    // One broken home directory (e.g. a symlinked mail folder) must not stop the rebuild of everybody else.
    for (const m of all<MailboxRow>('SELECT * FROM email_mailboxes ORDER BY id')) {
      const a = accounts.get(m.account_id);
      if (!a) continue;
      try {
        await ensureMaildir(a, m.domain, m.local);
        if (await syncMailboxSieve(a, m)) sieve++;
      } catch (e) {
        failed.push(`${m.address}: ${(e as Error).message}`);
      }
    }
    for (const l of all<ListRow>('SELECT * FROM email_lists ORDER BY id')) {
      const a = accounts.get(l.account_id);
      if (!a) continue;
      try {
        await ensureMaildir(a, l.domain, l.local);
        if (await syncListSieve(a, l)) sieve++;
      } catch (e) {
        failed.push(`${l.address}: ${(e as Error).message}`);
      }
    }
    if (failed.length) rebuildState.error = `Maildir/Sieve: ${failed.slice(0, 5).join('; ')}`;
    rebuildState.at = sqlDate();
    rebuildState.changed = files;
    rebuildState.runs++;
    return { files, sieve, failed };
  });
}

void json;
