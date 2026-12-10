/**
 * Non-interactive first super admin for server installs (called by deploy/install.sh).
 *
 *   cd /opt/krevia-panel && KP_ENV_FILE=/etc/krevia/krevia.env node server/src/cli/create-admin.ts --username admin
 *        --email you@example.com [--name "Administrator"] [--hostname panel.example.com] [--ip 203.0.113.20]
 *        [--password-file /root/krevia-initial-admin.txt]
 *
 * - Does nothing (exit 0, "exists") when a user already exists, so the installer can be re-run safely.
 * - The password is generated here and written ONLY to --password-file (mode 0600); it is never printed.
 * - KP_ENV_FILE gives it the panel's own configuration and database (install.sh passes it). On a server a run without
 *   it is refused (require-server-env.ts): the admin would land in a simulation database the panel never reads.
 */
import './require-server-env.ts';
import { randomInt } from 'node:crypto';
import { writeFileSync, chmodSync } from 'node:fs';
import { applyCoreSchema } from '../app.ts';
import { hashPassword } from '../core/auth.ts';
import { db, insert, scalar } from '../core/db.ts';
import { patchSetting } from '../core/settings.ts';
import { sqlDate } from '../core/util.ts';
import { zDomain, zEmail, zLoginUsername } from '../core/validators.ts';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

function generatePassword(): string {
  const sets = ['abcdefghijkmnopqrstuvwxyz', 'ABCDEFGHJKLMNPQRSTUVWXYZ', '23456789', '-_.@#'];
  const all = sets.join('');
  const chars = sets.map((s) => s[randomInt(s.length)]);
  while (chars.length < 20) chars.push(all[randomInt(all.length)]);
  for (let i = chars.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}

async function main() {
  applyCoreSchema();
  if (Number(scalar('SELECT COUNT(*) FROM users') ?? 0) > 0) {
    console.log('exists');
    return;
  }
  const username = zLoginUsername.parse(arg('username') ?? 'admin');
  const email = zEmail.parse(arg('email') ?? 'admin@localhost.localdomain');
  const name = arg('name') ?? 'Administrator';
  const passwordFile = arg('password-file');
  if (!passwordFile) throw new Error('--password-file is required (the generated password is never printed)');
  const password = generatePassword();
  insert('users', {
    role: 'super_admin',
    username,
    email,
    name,
    password_hash: await hashPassword(password),
    password_changed_at: sqlDate(),
  });
  const patch: Record<string, string> = { admin_email: email };
  const hostname = arg('hostname');
  if (hostname) patch.hostname = zDomain.parse(hostname);
  const ip = arg('ip');
  if (ip) {
    patch.ip_address = ip;
    patch.ns1_ip = ip;
    patch.ns2_ip = ip;
  }
  const ns1 = arg('ns1');
  const ns2 = arg('ns2');
  if (ns1) patch.ns1 = zDomain.parse(ns1);
  if (ns2) patch.ns2 = zDomain.parse(ns2);
  patchSetting('server', patch);
  writeFileSync(passwordFile, `Krevia Panel - akun super admin awal / initial super admin\nusername: ${username}\npassword: ${password}\n`, { mode: 0o600 });
  chmodSync(passwordFile, 0o600);
  console.log('created');
}

try {
  await main();
  db.close();
} catch (err) {
  console.error(`create-admin failed: ${(err as Error).message}`);
  process.exit(1);
}
