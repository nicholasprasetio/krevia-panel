/** Spam filter model: settings per account / domain / mailbox, allow & deny lists, Rspamd settings + Sieve rendering. */
import { all } from '../../core/db.ts';
import { httpError } from '../../core/http.ts';
import { normalizeDomain, zEmail } from '../../core/validators.ts';
import type { AccountRow } from '../../core/types.ts';
import { listMailDomains } from '../email/service.ts';
import { HEADER, SIEVE_BEFORE_FILE, q } from './common.ts';

export interface SpamRow {
  id: number;
  account_id: number;
  target: string;
  enabled: number;
  threshold: number;
  move_to_junk: number;
  auto_delete: number;
  auto_delete_score: number;
  updated_at: string;
}
export interface ListRow { id: number; account_id: number; kind: 'allow' | 'deny'; pattern: string; note: string | null; created_at: string }
export interface SpamValues { enabled: boolean; threshold: number; move_to_junk: boolean; auto_delete: boolean; auto_delete_score: number }

export const SPAM_DEFAULTS: SpamValues = { enabled: true, threshold: 6, move_to_junk: true, auto_delete: false, auto_delete_score: 15 };
export const THRESHOLD_MIN = 1;
export const THRESHOLD_MAX = 30;
const OFF = 1000;

export const valuesOf = (r: SpamRow): SpamValues => ({
  enabled: !!r.enabled,
  threshold: r.threshold,
  move_to_junk: !!r.move_to_junk,
  auto_delete: !!r.auto_delete,
  auto_delete_score: r.auto_delete_score,
});

export function spamRows(accountId: number): SpamRow[] {
  return all<SpamRow>('SELECT * FROM mailops_spam_settings WHERE account_id = ? ORDER BY target', accountId);
}

/** Effective settings for an address: mailbox row, else its domain row, else the account row, else defaults. */
export function effectiveSpam(rows: SpamRow[], address: string): SpamValues & { source: 'mailbox' | 'domain' | 'account' | 'default' } {
  const a = address.toLowerCase();
  const domain = a.includes('@') ? a.slice(a.indexOf('@')) : '';
  const find = (t: string) => rows.find((r) => r.target.toLowerCase() === t);
  const m = find(a);
  if (m) return { ...valuesOf(m), source: 'mailbox' };
  const d = domain ? find(domain) : undefined;
  if (d) return { ...valuesOf(d), source: 'domain' };
  const acc = find('');
  if (acc) return { ...valuesOf(acc), source: 'account' };
  return { ...SPAM_DEFAULTS, source: 'default' };
}

/** Validate a settings target: '' (account), '@domain' or 'local@domain' that belongs to the account. */
export function normalizeTarget(account: AccountRow, input: string | undefined | null): string {
  const raw = (input ?? '').trim().toLowerCase();
  if (!raw) return '';
  const domains = listMailDomains(account).map((d) => d.toLowerCase());
  const bad = () =>
    httpError.badRequest({
      id: 'Target tidak valid. Pilih seluruh akun, salah satu domain, atau alamat email milik akun ini.',
      en: 'Invalid target. Pick the whole account, one of its domains, or one of its email addresses.',
    });
  if (raw.startsWith('@')) {
    const d = normalizeDomain(raw.slice(1));
    if (!d || !domains.includes(d)) throw bad();
    return `@${d}`;
  }
  const email = zEmail.safeParse(raw);
  if (!email.success) throw bad();
  const domain = email.data.slice(email.data.indexOf('@') + 1);
  if (!domains.includes(domain)) throw bad();
  return email.data;
}

/** Normalise an allow/deny list entry to `user@domain` or `@domain`. */
export function normalizePattern(input: string): string | null {
  let v = input.trim().toLowerCase();
  if (v.startsWith('*@')) v = v.slice(1);
  if (v.startsWith('@')) {
    const d = normalizeDomain(v.slice(1));
    return d ? `@${d}` : null;
  }
  if (v.includes('@')) {
    const e = zEmail.safeParse(v);
    return e.success ? e.data : null;
  }
  const d = normalizeDomain(v);
  return d ? `@${d}` : null;
}

export function matchList(entries: Pick<ListRow, 'kind' | 'pattern'>[], sender: string): { kind: 'allow' | 'deny'; pattern: string } | null {
  const s = sender.toLowerCase();
  const domain = s.slice(s.indexOf('@'));
  const hit = (p: string) => entries.filter((e) => e.pattern.toLowerCase() === p);
  const exact = hit(s);
  const dom = hit(domain);
  const all_ = [...exact, ...dom];
  const allow = all_.find((e) => e.kind === 'allow');
  if (allow) return { kind: 'allow', pattern: allow.pattern };
  const deny = all_.find((e) => e.kind === 'deny');
  return deny ? { kind: 'deny', pattern: deny.pattern } : null;
}

const SPAM_TEST = 'anyof (header :is "X-Spam" "Yes", header :is "X-Spam-Flag" "YES", header :matches "X-Spam-Status" "Yes*")';
const list = (items: string[]) => `[${items.map(q).join(', ')}]`;

function actionsBlock(s: SpamValues, extra: { deny?: boolean; allow?: boolean } = {}): string {
  const lines: string[] = [];
  if (extra.allow || !s.enabled) {
    lines.push(`      "add header" = ${OFF};`, `      reject = ${OFF};`, `      greylist = ${OFF};`, `      "rewrite subject" = ${OFF};`);
  } else if (extra.deny) {
    lines.push(`      "add header" = -100;`, `      reject = ${s.auto_delete ? -100 : OFF};`, `      greylist = ${OFF};`, `      "rewrite subject" = ${OFF};`);
  } else {
    lines.push(`      "add header" = ${s.threshold};`, `      reject = ${s.auto_delete ? s.auto_delete_score : OFF};`, `      "rewrite subject" = ${OFF};`);
  }
  return lines.join('\n');
}

function block(name: string, priority: number, rcpt: string[], s: SpamValues, extra: { deny?: boolean; allow?: boolean; from?: string[] } = {}): string {
  return [
    `${name} {`,
    `  priority = ${priority};`,
    `  rcpt = ${list(rcpt)};`,
    extra.from ? `  from = ${list(extra.from)};` : '',
    '  apply {',
    '    actions {',
    actionsBlock(s, extra),
    '    }',
    '  }',
    '}',
  ].filter(Boolean).join('\n');
}

/** Content of /etc/rspamd/local.d/settings.conf (named blocks, merged into the `settings` section by Rspamd). */
export function renderSettingsConf(): string {
  const accounts = all<AccountRow>(
    'SELECT * FROM accounts WHERE id IN (SELECT account_id FROM mailops_spam_settings UNION SELECT account_id FROM mailops_spam_lists) ORDER BY id',
  );
  const out: string[] = [HEADER.trimEnd(), '# Per akun / domain / kotak surat. Prioritas: daftar izin 30 > daftar blokir 20 > kotak surat 14 > domain 12 > akun 10.'];
  for (const account of accounts) {
    const domains = listMailDomains(account).map((d) => `@${d.toLowerCase()}`);
    if (!domains.length) continue;
    const rows = spamRows(account.id);
    const accountValues = effectiveSpam(rows, '');
    const k = `kp_a${account.id}`;
    const acc = rows.find((r) => r.target === '');
    if (acc) out.push(block(k, 10, domains, valuesOf(acc)));
    for (const r of rows.filter((x) => x.target.startsWith('@') && domains.includes(x.target.toLowerCase()))) {
      out.push(block(`${k}_d_${r.target.slice(1).replace(/[^a-z0-9]/g, '_')}`, 12, [r.target], valuesOf(r)));
    }
    for (const r of rows.filter((x) => x.target.includes('@') && !x.target.startsWith('@'))) {
      out.push(block(`${k}_m_${r.target.replace(/[^a-z0-9]/g, '_')}`, 14, [r.target], valuesOf(r)));
    }
    if (!accountValues.enabled) continue;
    const lists = all<ListRow>('SELECT * FROM mailops_spam_lists WHERE account_id = ? ORDER BY pattern', account.id);
    const allow = lists.filter((l) => l.kind === 'allow').map((l) => l.pattern);
    const deny = lists.filter((l) => l.kind === 'deny').map((l) => l.pattern);
    if (allow.length) out.push(block(`${k}_allow`, 30, domains, accountValues, { allow: true, from: allow }));
    if (deny.length) out.push(block(`${k}_deny`, 20, domains, accountValues, { deny: true, from: deny }));
  }
  return out.join('\n\n') + '\n';
}

/** Global Sieve script (runs before every personal script): spam goes to Junk unless the user turned that off. */
export function renderSieve(): string {
  const skipDomains = new Set<string>();
  const skipAddrs = new Set<string>();
  const forceAddrs = new Set<string>();
  const accounts = all<AccountRow>('SELECT * FROM accounts WHERE id IN (SELECT account_id FROM mailops_spam_settings) ORDER BY id');
  for (const account of accounts) {
    const rows = spamRows(account.id);
    const domains = listMailDomains(account).map((d) => d.toLowerCase());
    const base = rows.find((r) => r.target === '');
    for (const d of domains) {
      const dr = rows.find((r) => r.target.toLowerCase() === `@${d}`);
      const dMove = dr ? !!dr.move_to_junk : base ? !!base.move_to_junk : true;
      if (!dMove) skipDomains.add(d);
      for (const m of rows.filter((r) => r.target.includes('@') && !r.target.startsWith('@') && r.target.toLowerCase().endsWith(`@${d}`))) {
        const mMove = !!m.move_to_junk;
        if (!mMove && dMove) skipAddrs.add(m.target.toLowerCase());
        if (mMove && !dMove) forceAddrs.add(m.target.toLowerCase());
      }
    }
  }
  const keep: string[] = [];
  if (skipAddrs.size) keep.push(`envelope :is "to" ${list([...skipAddrs].sort())}`);
  if (skipDomains.size) {
    const dom = `envelope :domain :is "to" ${list([...skipDomains].sort())}`;
    keep.push(forceAddrs.size ? `allof (${dom}, not envelope :is "to" ${list([...forceAddrs].sort())})` : dom);
  }
  const condition = keep.length ? `allof (${SPAM_TEST}, not anyof (${keep.join(', ')}))` : SPAM_TEST;
  return [
    HEADER.replace(/^#/gm, '#').trimEnd(),
    `# Berkas: ${SIEVE_BEFORE_FILE}`,
    'require ["fileinto", "mailbox", "envelope"];',
    '',
    `if ${condition} {`,
    '  fileinto :create "Junk";',
    '  stop;',
    '}',
    '',
  ].join('\n');
}
