/** Demo data for the dns module: realistic Indonesian zones, extra records, a Dynamic DNS host and health history. */
import { all, get, insert, run } from '../../core/db.ts';
import { addRecord, applyZone, createZone, getZoneByName, type RecordInput } from '../../core/dns.ts';
import type { SeedContext } from '../../core/modules.ts';
import { getSetting, type ServerSettings } from '../../core/settings.ts';
import { randomToken, sha256 } from '../../core/util.ts';
import { TOKEN_PREFIX } from './ddns.ts';

const EXTRA: Record<string, (zone: string, ip: string) => RecordInput[]> = {
  default: (zone) => [
    { name: 'toko', type: 'CNAME', content: `${zone}.`, ttl: 3600 },
    { name: '_dmarc', type: 'TXT', content: `v=DMARC1; p=quarantine; rua=mailto:dmarc@${zone}; adkim=s; aspf=s`, ttl: 3600 },
    { name: '@', type: 'TXT', content: 'google-site-verification=Zm9yLWRlbW8tb25seS1kb25vdC11c2U', ttl: 3600 },
    { name: '@', type: 'CAA', content: '0 issuewild "letsencrypt.org"', ttl: 14400 },
    { name: 'blog', type: 'A', content: '103.150.10.45', ttl: 3600 },
    { name: '_sip._tcp', type: 'SRV', content: '10 5 5060 sip.' + zone + '.', ttl: 3600, priority: 10 },
  ],
};

function tryAdd(zoneId: number, rec: RecordInput) {
  return addRecord(zoneId, rec, { apply: false }).catch(() => null);
}

export async function seedDns(ctx: SeedContext) {
  const server = getSetting<ServerSettings>('server');
  let zones = 0;
  let records = 0;
  for (const account of ctx.accounts.slice(0, 5)) {
    const domains = all<{ name: string }>('SELECT name FROM domains WHERE account_id = ? ORDER BY id', account.id);
    for (const [i, d] of domains.entries()) {
      const ip = account.ip_address || server.ip_address;
      const existing = getZoneByName(d.name);
      const zone = existing ?? (await createZone(d.name, account.id, { ip, apply: false }));
      if (!existing) zones++;
      // extra records only for the main demo account and first domains, so other tenants stay minimal
      if (account.id === ctx.accounts[0].id || i === 0) {
        const extras = EXTRA.default(d.name, ip).slice(0, account.id === ctx.accounts[0].id ? 6 : 3);
        for (const rec of extras) {
          if (await tryAdd(zone.id, rec)) records++;
        }
      }
      await applyZone(zone.id, { newZone: !existing });
      const status = ctx.rand() < 0.75 ? 'ok' : 'warn';
      // same shape as a real health report (key, status, title, message, details)
      const c = (key: string, st: string, title: [string, string], message: [string, string], details: Record<string, unknown> = {}) =>
        ({ key, status: st, title: title[0], message: message[0], details, i18n: { title: { id: title[0], en: title[1] }, message: { id: message[0], en: message[1] } } });
      const checks = [
        c('delegation', 'ok', ['Delegasi nameserver', 'Nameserver delegation'], [`Nameserver sudah benar (${server.ns1}, ${server.ns2}).`, `Nameservers are correct (${server.ns1}, ${server.ns2}).`], { expected: [server.ns1, server.ns2], found: [server.ns1, server.ns2] }),
        c('soa', 'ok', ['Sinkronisasi zona (SOA)', 'Zone synchronisation (SOA)'], ['Serial zona terbaru sudah tersebar.', 'The latest zone serial is published.']),
        c('a_record', 'ok', ['Domain mengarah ke server', 'Domain points to this server'], [`Domain mengarah ke ${ip}, server ini.`, `The domain points to ${ip}, this server.`], { found: [ip], found_ipv6: [], server_ip: ip }),
        status === 'ok'
          ? c('spf', 'ok', ['SPF (anti pemalsuan email)', 'SPF (email anti-spoofing)'], ['Record SPF ditemukan.', 'An SPF record was found.'])
          : c('spf', 'warn', ['SPF (anti pemalsuan email)', 'SPF (email anti-spoofing)'], ['Belum ada record SPF. Email dari domain Anda lebih mudah masuk spam.', 'No SPF record yet. Email from your domain is more likely to land in spam.']),
      ];
      run(
        `INSERT INTO dns_health (zone_id, status, checks, simulated, checked_at) VALUES (?, ?, ?, 1, datetime('now', '-2 hours'))
         ON CONFLICT(zone_id) DO NOTHING`,
        zone.id, status, JSON.stringify(checks),
      );
    }
  }

  // dynamic DNS host for the main demo account (the token is demo-only and never shown again)
  const main = ctx.accounts[0];
  const zone = getZoneByName(all<{ name: string }>('SELECT name FROM domains WHERE account_id = ? ORDER BY id', main.id)[0]?.name ?? '');
  if (zone && !get('SELECT id FROM dns_ddns WHERE account_id = ?', main.id) && !get("SELECT id FROM dns_records WHERE zone_id = ? AND name = 'kantor'", zone.id)) {
    // random token: never derivable from public data, never shown (the demo user rotates it to get a usable one)
    const token = TOKEN_PREFIX + randomToken(24);
    const lastIp = '36.80.112.45';
    await addRecord(zone.id, { name: 'kantor', type: 'A', content: lastIp, ttl: 60, managed_by: 'ddns' }, { apply: false });
    await applyZone(zone.id);
    insert('dns_ddns', {
      account_id: main.id, zone_id: zone.id, name: 'kantor', type: 'A', ttl: 60,
      description: 'Router kantor Surabaya (IP dinamis)', token_hash: sha256(token), token_hint: token.slice(-4),
      last_ip: lastIp, last_client_ip: lastIp, update_count: 37,
      last_update_at: new Date(Date.now() - 3 * 3600_000).toISOString().replace('T', ' ').slice(0, 19),
    });
  }
  ctx.log(`  ✓ dns (${zones} zones, ${records} extra records, 1 ddns host)`);
}
