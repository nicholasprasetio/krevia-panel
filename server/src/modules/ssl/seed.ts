/** Demo data: certificates, history and service certificates so the UI looks alive in demo mode. */
import { all, get, run } from '../../core/db.ts';
import type { SeedContext } from '../../core/modules.ts';
import { sqlDate } from '../../core/util.ts';
import { simulateIssue } from './acme.ts';
import { buildChain } from './certs.ts';
import { installServiceCert } from './services.ts';
import { patchSslSettings, patchSslState, serverSettings, sslSettings } from './settings.ts';
import { installDomainCert, recordHistory, sitesOf, type CertKind } from './store.ts';
import type { AccountRow, DomainRow } from '../../core/types.ts';

const ago = (days: number, hours = 0) => sqlDate(new Date(Date.now() - days * 86400_000 - hours * 3600_000));

async function seedCert(account: AccountRow, site: DomainRow, o: { kind: CertKind; ageDays: number; validDays: number; names?: string[] }) {
  const names = o.names ?? (site.type === 'subdomain' ? [site.name] : [site.name, `www.${site.name}`]);
  const issued = await simulateIssue(names, { days: o.validDays, backdateDays: o.ageDays });
  const chain = buildChain(issued.certPem, issued.chainPems);
  const row = await installDomainCert({
    account,
    site,
    certPem: issued.certPem,
    chainPems: chain.chain,
    keyPem: (await import('./certs.ts')).normalizePrivateKey(issued.keyPem).pem,
    kind: o.kind,
    provider: o.kind === 'autossl' ? sslSettings().provider : o.kind === 'custom' ? 'custom' : 'self',
    simulated: true,
    autoRenew: o.kind === 'autossl',
    action: o.kind === 'autossl' ? 'issue' : o.kind === 'custom' ? 'install' : 'selfsigned',
    source: o.kind === 'autossl' ? 'timer' : 'user',
  });
  const when = ago(o.ageDays, 1);
  run('UPDATE ssl_certs SET created_at = ?, last_renewed_at = ? WHERE id = ?', when, o.kind === 'autossl' ? when : null, row.id);
  run('UPDATE ssl_history SET created_at = ? WHERE id = (SELECT MAX(id) FROM ssl_history WHERE domain_id = ?)', when, site.id);
  return row;
}

export async function seedSsl(ctx: SeedContext) {
  const server = serverSettings();
  patchSslSettings({ account_email: server.admin_email || 'admin@krevia.id', mail_hostname: 'mail.krevia.id' });

  const accounts = ctx.accounts;
  for (const [i, account] of accounts.entries()) {
    const sites = sitesOf(account.id);
    const primary = sites.find((d) => d.type === 'primary') ?? sites[0];
    if (!primary) continue;
    const others = sites.filter((d) => d.id !== primary.id);
    const addon = others.find((d) => d.type === 'addon');
    const subs = others.filter((d) => d.type === 'subdomain');

    if (i === 0) {
      // kreviademo: the showcase account — a healthy AutoSSL cert, a custom cert and a self-signed subdomain.
      await seedCert(account, primary, { kind: 'autossl', ageDays: 52, validDays: 90 });
      if (addon) await seedCert(account, addon, { kind: 'custom', ageDays: 120, validDays: 365 });
      for (const sub of subs.slice(0, 1)) await seedCert(account, sub, { kind: 'selfsigned', ageDays: 9, validDays: 365 });
      recordHistory({ account_id: account.id, domain_id: primary.id, domain_name: primary.name, action: 'renew', kind: 'autossl', provider: 'letsencrypt', status: 'failed', message: { id: `www.${primary.name} belum mengarah ke server ini, sertifikat dibuat untuk domain utama saja.`, en: `www.${primary.name} does not point to this server yet; the certificate covers the main domain only.` }, source: 'timer' });
      run('UPDATE ssl_history SET created_at = ? WHERE id = (SELECT MAX(id) FROM ssl_history)', ago(53));
      recordHistory({ account_id: account.id, domain_id: primary.id, domain_name: primary.name, action: 'check', kind: 'autossl', status: 'skipped', message: { id: 'Sertifikat masih berlaku 38 hari lagi, belum perlu diperpanjang.', en: 'The certificate is valid for 38 more days; no renewal needed.' }, source: 'timer' });
      run('UPDATE ssl_history SET created_at = ? WHERE id = (SELECT MAX(id) FROM ssl_history)', ago(1));
    } else if (i === 1) {
      // renewal is failing and the certificate is about to expire -> shows the alert states
      await seedCert(account, primary, { kind: 'autossl', ageDays: 80, validDays: 90 });
      recordHistory({ account_id: account.id, domain_id: primary.id, domain_name: primary.name, action: 'renew', kind: 'autossl', provider: 'letsencrypt', status: 'failed', message: { id: 'Penyedia gagal memverifikasi domain lewat HTTP. Pastikan DNS mengarah ke server ini, port 80 terbuka, dan tidak ada pengalihan yang menghalangi /.well-known/acme-challenge/.', en: 'The provider could not verify the domain over HTTP. Make sure DNS points to this server, port 80 is open and nothing blocks /.well-known/acme-challenge/.' }, detail: 'Verify error detail: Fetching http://' + primary.name + '/.well-known/acme-challenge/XyZ: Timeout during connect (likely firewall problem)', source: 'timer' });
      run('UPDATE ssl_history SET created_at = ? WHERE id = (SELECT MAX(id) FROM ssl_history)', ago(0, 7));
      run('UPDATE ssl_certs SET last_error = ? WHERE domain_id = ?', 'Penyedia gagal memverifikasi domain lewat HTTP.', primary.id);
    } else if (i === 2) {
      // AutoSSL switched off by the admin, custom certificate already expired
      await seedCert(account, primary, { kind: 'custom', ageDays: 370, validDays: 365 });
      run('INSERT INTO ssl_account_prefs (account_id, autossl) VALUES (?, 0) ON CONFLICT(account_id) DO UPDATE SET autossl = 0', account.id);
    } else if (i === 5) {
      // no certificate yet, DNS not pointing here
      recordHistory({ account_id: account.id, domain_id: primary.id, domain_name: primary.name, action: 'issue', kind: 'autossl', provider: 'letsencrypt', status: 'failed', message: { id: `${primary.name} belum memiliki catatan DNS (A/AAAA) yang mengarah ke server ini.`, en: `${primary.name} has no DNS record (A/AAAA) pointing to this server.` }, source: 'timer' });
      run('UPDATE ssl_history SET created_at = ? WHERE id = (SELECT MAX(id) FROM ssl_history)', ago(2));
    } else {
      await seedCert(account, primary, { kind: 'autossl', ageDays: 3 + i * 7, validDays: 90 });
      for (const sub of subs.slice(0, 1)) await seedCert(account, sub, { kind: 'autossl', ageDays: 3 + i * 7, validDays: 90 });
    }
  }

  // service certificates (panel hostname + mail hostname)
  const panelHost = (server.hostname || 'server1.krevia.id').toLowerCase();
  for (const [service, hostname] of [['panel', panelHost], ['mail', sslSettings().mail_hostname || panelHost]] as const) {
    if (get('SELECT id FROM ssl_certs WHERE service = ?', service)) continue;
    const issued = await simulateIssue([hostname], { days: 90, backdateDays: service === 'panel' ? 31 : 12 });
    const { normalizePrivateKey } = await import('./certs.ts');
    const row = await installServiceCert({ service, hostname, certPem: issued.certPem, chainPems: issued.chainPems, keyPem: normalizePrivateKey(issued.keyPem).pem, kind: 'autossl', provider: 'letsencrypt', simulated: true, action: 'issue', source: 'admin' });
    const when = ago(service === 'panel' ? 31 : 12);
    run('UPDATE ssl_certs SET created_at = ?, last_renewed_at = ? WHERE id = ?', when, when, row.id);
    run('UPDATE ssl_history SET created_at = ? WHERE id = (SELECT MAX(id) FROM ssl_history)', when);
  }

  patchSslState({ last_run_at: ago(0, 6), last_run_summary: { issued: 0, renewed: 1, failed: 1, skipped: all('SELECT 1 FROM ssl_certs').length, notified: 1, services: 0 } });
  ctx.log(`ssl: ${all('SELECT 1 FROM ssl_certs').length} sertifikat contoh dibuat`);
}
