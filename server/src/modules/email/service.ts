/**
 * Email module service layer. The first four exports are a cross-module contract (docs/FEATURES.md)
 * used by `mailops` and `backups`: keep their names and signatures.
 */
import { all, get, insert, run } from '../../core/db.ts';
import { getSetting } from '../../core/settings.ts';
import type { ServerSettings } from '../../core/settings.ts';
import { sys } from '../../core/system.ts';
import type { AccountRow, DomainRow } from '../../core/types.ts';
import { sqlDate } from '../../core/util.ts';
import { accountMailDomains, maildirOf, mailRoot as mailRootOf, type EmailDomainRow, type MailboxRow } from './common.ts';
import { rebuildEverything, removeMaildir } from './provision.ts';

export function mailRoot(account: AccountRow): string {
  return mailRootOf(account);
}

/** Domains of the account that can host mail (primary + addon domains). */
export function listMailDomains(account: AccountRow): string[] {
  return accountMailDomains(account).map((d) => d.name);
}

export function listMailboxes(account: AccountRow): { id: number; address: string; local: string; domain: string; quota_mb: number; maildir: string }[] {
  return all<MailboxRow>('SELECT * FROM email_mailboxes WHERE account_id = ? ORDER BY address', account.id).map((m) => ({
    id: m.id,
    address: m.address,
    local: m.local,
    domain: m.domain,
    quota_mb: m.quota_mb,
    maildir: maildirOf(account, m.domain, m.local),
  }));
}

/** Re-render Postfix maps, the Dovecot user file and all Sieve scripts (call after restores). */
export async function rebuildMailConfig(): Promise<void> {
  await rebuildEverything();
}

// ---------------------------------------------------------------------------------------------

/** Settings row of a mail domain (created on first use with the defaults). */
export function ensureEmailDomain(domain: Pick<DomainRow, 'id' | 'account_id'>): EmailDomainRow {
  const row = get<EmailDomainRow>('SELECT * FROM email_domains WHERE domain_id = ?', domain.id);
  if (row) return row;
  insert('email_domains', { domain_id: domain.id, account_id: domain.account_id });
  return get<EmailDomainRow>('SELECT * FROM email_domains WHERE domain_id = ?', domain.id)!;
}

/** Hostname customers put in their mail client (the server hostname has the TLS certificate). */
export function mailServerHost(): string {
  return getSetting<ServerSettings>('server').hostname || 'localhost';
}

export function webmailBase(): string {
  const s = getSetting<ServerSettings>('server');
  return (s.webmail_url || `https://${s.hostname}/webmail/`).replace(/\/?$/, '/');
}

/** Delete every mailbox / forwarder / list / setting of a domain (DB rows + Maildirs). Caller rebuilds the maps. */
export async function purgeDomainMail(account: AccountRow, domain: Pick<DomainRow, 'id' | 'name'>): Promise<void> {
  for (const m of all<MailboxRow>('SELECT * FROM email_mailboxes WHERE domain_id = ?', domain.id)) {
    await removeMaildir(account, m.domain, m.local).catch(() => undefined);
  }
  for (const l of all<{ domain: string; local: string }>('SELECT domain, local FROM email_lists WHERE domain_id = ?', domain.id)) {
    await removeMaildir(account, l.domain, l.local).catch(() => undefined);
  }
  run('DELETE FROM email_mailboxes WHERE domain_id = ?', domain.id);
  run('DELETE FROM email_forwarders WHERE domain_id = ?', domain.id);
  run('DELETE FROM email_lists WHERE domain_id = ?', domain.id);
  run('DELETE FROM email_domains WHERE domain_id = ?', domain.id);
}

interface QuotaRow {
  user: string;
  storageKb: number | null;
  messages: number | null;
}

/** Parse `doveadm -f tab quota get -A` output. */
export function parseQuotaTable(stdout: string): QuotaRow[] {
  const lines = stdout.split(/\r?\n/).filter((l) => l.trim());
  if (lines.length < 2) return [];
  const head = lines[0]!.split('\t').map((h) => h.trim().toLowerCase());
  const iu = head.indexOf('username');
  const it = head.indexOf('type');
  const iv = head.indexOf('value');
  if (iu < 0 || it < 0 || iv < 0) return [];
  const map = new Map<string, QuotaRow>();
  for (const l of lines.slice(1)) {
    const c = l.split('\t');
    const user = c[iu]?.trim().toLowerCase();
    if (!user) continue;
    const row = map.get(user) ?? { user, storageKb: null, messages: null };
    const v = Number(c[iv]);
    if (Number.isFinite(v)) {
      if (c[it] === 'STORAGE') row.storageKb = v;
      else if (c[it] === 'MESSAGE') row.messages = v;
    }
    map.set(user, row);
  }
  return [...map.values()];
}

/** Ask Dovecot for the real usage of all mailboxes (or one account's) and store it. Returns the number of mailboxes updated. */
export async function refreshUsage(accountId?: number): Promise<number> {
  const mailboxes = accountId
    ? all<MailboxRow>('SELECT * FROM email_mailboxes WHERE account_id = ?', accountId)
    : all<MailboxRow>('SELECT * FROM email_mailboxes');
  if (!mailboxes.length) return 0;
  const res = await sys.exec('doveadm', ['-f', 'tab', 'quota', 'get', '-A'], {
    allowFail: true,
    simulate: () => ({
      stdout: `Username\tQuota name\tType\tValue\tLimit\t%\n${all<MailboxRow>('SELECT * FROM email_mailboxes')
        .map((m) => `${m.address}\tUser quota\tSTORAGE\t${Math.round(m.usage_bytes / 1024)}\t${m.quota_mb * 1024 || '-'}\t0\n${m.address}\tUser quota\tMESSAGE\t${m.message_count}\t-\t0`)
        .join('\n')}\n`,
    }),
  });
  if (res.code !== 0) return 0;
  const byUser = new Map(parseQuotaTable(res.stdout).map((r) => [r.user, r]));
  let n = 0;
  for (const m of mailboxes) {
    const r = byUser.get(m.address.toLowerCase());
    if (!r) continue;
    run('UPDATE email_mailboxes SET usage_bytes = ?, message_count = ?, usage_updated_at = ? WHERE id = ?', Math.round((r.storageKb ?? m.usage_bytes / 1024) * 1024), r.messages ?? m.message_count, sqlDate(), m.id);
    n++;
  }
  return n;
}
