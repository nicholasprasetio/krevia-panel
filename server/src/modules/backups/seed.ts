/** Demo data (Indonesian small businesses) so the backup pages look alive in demo mode. */
import { get, insert, update } from '../../core/db.ts';
import type { SeedContext } from '../../core/modules.ts';
import { reserveBackup, executeBackup, uploadBackup } from './engine.ts';
import { getBackup, getDestination, getPolicy, seal } from './lib.ts';
import { scheduleNext } from './scheduler.ts';
import { sqlDate } from '../../core/util.ts';

const daysAgo = (d: number, h = 2, min = 0) => sqlDate(new Date(Date.now() - d * 86_400_000 - (new Date().getUTCHours() - h) * 3_600_000 + min * 60_000));

export async function seedBackups(ctx: SeedContext) {
  if (get('SELECT id FROM backup_destinations LIMIT 1')) return;
  const demo = ctx.accounts[0];
  if (!demo) return;
  const admin = ctx.superAdmin;

  const local = insert('backup_destinations', { name: 'Disk Backup Lokal', type: 'local', config: { path: '/mnt/backup-harian' }, secrets: '', enabled: 1, reseller_visible: 1, last_test_at: daysAgo(1), last_test_ok: 1, last_test_message: 'Folder lokal dapat ditulis.', created_by: admin.id });
  const s3 = insert('backup_destinations', {
    name: 'Wasabi Singapura', type: 's3', enabled: 1, reseller_visible: 0, last_test_at: daysAgo(2), last_test_ok: 1, last_test_message: 'Koneksi S3 berhasil: bucket dapat dibaca dan ditulis.', created_by: admin.id,
    config: { endpoint: 'https://s3.ap-southeast-1.wasabisys.com', region: 'ap-southeast-1', bucket: 'krevia-backup-prasetio', prefix: 'server1', access_key: 'KREVIADEMOKEY0001', path_style: true },
    secrets: seal({ secret_key: 'demo-secret-not-real' }),
  });
  insert('backup_destinations', {
    name: 'NAS Kantor (SFTP)', type: 'sftp', enabled: 0, reseller_visible: 0, last_test_at: daysAgo(6), last_test_ok: 0, last_test_message: 'Login SSH ditolak. Pasang kunci publik pada authorized_keys server tujuan.', created_by: admin.id,
    config: { host: 'nas.prasetiokreasi.id', port: 22, username: 'backup', remote_dir: '/volume1/krevia', use_rsync: true, public_key: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIDemoKeyOnlyForTheDemoNotARealKey krevia-backup-nas' },
    secrets: seal({ private_key: '-----BEGIN PRIVATE KEY-----\nDEMO\n-----END PRIVATE KEY-----' }),
  });

  const daily = insert('backup_policies', { name: 'Backup harian semua akun', owner_id: admin.id, scope: 'all', type: 'full', schedule: 'daily', time: '02:00', retention: 7, destination_id: local, keep_local: 1, allow_customer_restore: 1, last_run_at: daysAgo(0), last_status: 'done' });
  const weekly = insert('backup_policies', { name: 'Arsip mingguan ke cloud', owner_id: admin.id, scope: 'all', type: 'full', schedule: 'weekly', weekday: 0, time: '03:30', retention: 4, destination_id: s3, keep_local: 0, allow_customer_restore: 0, last_run_at: daysAgo(3), last_status: 'partial' });
  const resellerPolicy = ctx.admins[0] ? insert('backup_policies', { name: 'Backup klien reseller', owner_id: ctx.admins[0].id, scope: 'all', type: 'files', schedule: 'weekly', weekday: 6, time: '01:00', retention: 3, destination_id: local, keep_local: 1, allow_customer_restore: 1, last_status: null }) : 0;
  for (const id of [daily, weekly, resellerPolicy]) if (id) scheduleNext(getPolicy(id)!);

  // real archives in the sandbox for the demo account (+ a few other accounts)
  const plan: { acc: typeof demo; type: any; kind: any; ago: number; note?: string; policy?: number; keepLocal?: boolean }[] = [
    { acc: demo, type: 'full', kind: 'manual', ago: 12, note: 'Sebelum update WordPress dan tema' },
    { acc: demo, type: 'databases', kind: 'manual', ago: 6, note: 'Database toko sebelum promo Harbolnas' },
    { acc: demo, type: 'full', kind: 'scheduled', ago: 3, policy: weekly, keepLocal: false },
    { acc: demo, type: 'full', kind: 'scheduled', ago: 2, policy: daily },
    { acc: demo, type: 'full', kind: 'scheduled', ago: 1, policy: daily },
    { acc: demo, type: 'full', kind: 'scheduled', ago: 0, policy: daily },
  ];
  for (const acc of ctx.accounts.slice(1, 4)) plan.push({ acc, type: 'full', kind: 'scheduled', ago: 0, policy: daily });
  const s3dest = getDestination(s3)!;
  for (const p of plan) {
    try {
      const b = reserveBackup(p.acc, { type: p.type, kind: p.kind, note: p.note, policyId: p.policy, createdBy: admin.id, customerVisible: p.policy === weekly ? false : true });
      await executeBackup(b.id, {});
      update('backups', b.id, { created_at: daysAgo(p.ago), finished_at: daysAgo(p.ago, 2, 1) });
      if (p.keepLocal === false) await uploadBackup(getBackup(b.id)!, s3dest, { keepLocal: false });
    } catch (e: any) {
      ctx.log(`backups seed: ${e?.message ?? e}`);
    }
  }

  // run history
  const runs: [number, string, number, number, number, number, string][] = [
    [0, 'done', ctx.accounts.length, ctx.accounts.length, 0, 41_200_000, 'Semua akun berhasil dibackup.'],
    [1, 'done', ctx.accounts.length, ctx.accounts.length, 0, 40_800_000, 'Semua akun berhasil dibackup.'],
    [2, 'partial', ctx.accounts.length, ctx.accounts.length - 1, 1, 39_900_000, 'kreviaepsilon: GAGAL - Ruang disk tidak cukup.'],
    [3, 'done', ctx.accounts.length, ctx.accounts.length, 0, 39_100_000, 'Semua akun berhasil dibackup.'],
  ];
  for (const [ago, status, total, ok, failed, bytes, line] of runs) {
    insert('backup_runs', {
      policy_id: daily, policy_name: 'Backup harian semua akun', owner_id: admin.id, trigger: 'scheduled', status, total, ok_count: ok, failed_count: failed, bytes,
      log: `[02:00:01] Memulai kebijakan "Backup harian semua akun" untuk ${total} akun\n[02:0${ago + 3}:12] ${line}\n`, created_at: daysAgo(ago), started_at: daysAgo(ago), finished_at: daysAgo(ago, 2, 6),
    });
  }
  const first = get<{ id: number }>('SELECT id FROM backups WHERE account_id = ? ORDER BY id LIMIT 1', demo.id);
  if (first) {
    insert('backup_restores', {
      backup_id: first.id, account_id: demo.id, username: demo.username, kind: 'file', items: { paths: ['public_html/wp-content/themes'], overwrite: true }, status: 'done',
      log: 'Menyiapkan arsip backup…\nMengekstrak file dari arsip…\n1 item dipulihkan ke folder home\n', result: { files: { copied: 1, skipped: 0 }, warnings: [] }, requested_by: ctx.customers[0]?.id ?? null, created_at: daysAgo(10), started_at: daysAgo(10), finished_at: daysAgo(10, 2, 1),
    });
  }
}
