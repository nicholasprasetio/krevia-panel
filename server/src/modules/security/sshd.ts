/** Admin: SSH server settings (sshd drop-in /etc/ssh/sshd_config.d/00-krevia.conf, validated with `sshd -t`). */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { audit } from '../../core/audit.ts';
import { requireRole } from '../../core/auth.ts';
import { get } from '../../core/db.ts';
import { httpError, parse } from '../../core/http.ts';
import { patchSetting } from '../../core/settings.ts';
import { sys } from '../../core/system.ts';
import { sshSettings, type SshSettings } from './catalog.ts';
import { applyFail2banConfig, fail2banInstalled } from './fail2ban.ts';
import { applyAdd, firewallStatus, panelPort } from './firewall.ts';

export const SSHD_DROPIN = '/etc/ssh/sshd_config.d/00-krevia.conf';
/** Ports used by other services that sshd must never take over. */
const RESERVED_PORTS = new Set([21, 25, 53, 80, 110, 143, 443, 465, 587, 993, 995, 3306, 4190, 5432]);

export function renderSshdConf(s: SshSettings): string {
  return [
    '# Dikelola oleh Krevia Panel (modul security). Jangan diedit manual - perubahan akan ditimpa.',
    `Port ${s.port}`,
    `PermitRootLogin ${s.permit_root_login}`,
    `PasswordAuthentication ${s.password_authentication ? 'yes' : 'no'}`,
    `MaxAuthTries ${s.max_auth_tries}`,
    '',
  ].join('\n');
}

async function rootHasKey(): Promise<boolean> {
  const text = await sys.readFile('/root/.ssh/authorized_keys');
  return !!text && text.split('\n').some((l) => /^(ssh-|ecdsa-|sk-)/.test(l.trim()));
}

async function sshdInstalled() {
  return sys.which('sshd');
}

export function registerSshdRoutes(app: FastifyInstance) {
  const S = '/admin/security/ssh-server';

  async function state(ip: string) {
    const settings = sshSettings();
    const fw = await firewallStatus();
    const portOpen = !fw.enabled || get("SELECT 1 FROM sec_fw_rules WHERE action = 'allow' AND source = 'any' AND proto != 'udp' AND (port = ? OR port IS NULL)", String(settings.port)) != null;
    const warnings: { id: string; en: string }[] = [];
    if (settings.permit_root_login === 'yes') warnings.push({ id: 'Login root dengan kata sandi diizinkan. Ini sangat berisiko; gunakan "prohibit-password" atau "no".', en: 'Root login with a password is allowed. This is very risky; use "prohibit-password" or "no".' });
    if (settings.password_authentication) warnings.push({ id: 'Login SSH dengan kata sandi aktif. Kunci SSH lebih aman dari serangan tebak kata sandi.', en: 'SSH password login is on. SSH keys are safer against password guessing.' });
    if (settings.port === 22) warnings.push({ id: 'SSH memakai port bawaan 22 yang paling sering diserang. Fail2ban sangat disarankan.', en: 'SSH uses the default port 22, the most attacked one. Fail2ban is strongly recommended.' });
    if (!portOpen) warnings.push({ id: `Port SSH ${settings.port} belum dibuka di firewall.`, en: `SSH port ${settings.port} is not open in the firewall.` });
    return {
      installed: await sshdInstalled(),
      settings,
      config_file: SSHD_DROPIN,
      your_ip: ip,
      root_key_present: await rootHasKey(),
      firewall_enabled: fw.enabled,
      warnings,
      options: { permit_root_login: ['yes', 'prohibit-password', 'no'], port_range: [1024, 65535], max_auth_tries: [1, 10] },
    };
  }

  app.get(S, async (req) => {
    requireRole(req, 'super_admin');
    return state(req.ip);
  });

  app.put(S, async (req) => {
    requireRole(req, 'super_admin');
    const body = parse(
      z.object({
        port: z.number().int().min(1).max(65535).optional(),
        permit_root_login: z.enum(['yes', 'prohibit-password', 'no']).optional(),
        password_authentication: z.boolean().optional(),
        max_auth_tries: z.number().int().min(1).max(10).optional(),
        /** acknowledge a change that may lock the admin out of SSH */
        confirm: z.boolean().default(false),
      }),
      req.body,
      req,
    );
    const { confirm, ...patch } = body;
    const prev = sshSettings();
    const next: SshSettings = { ...prev, ...patch };
    if (JSON.stringify(prev) === JSON.stringify(next)) return state(req.ip);

    if (next.port === panelPort() || RESERVED_PORTS.has(next.port)) {
      throw httpError.conflict({ id: `Port ${next.port} dipakai layanan lain di server ini. Pilih port lain.`, en: `Port ${next.port} is used by another service on this server. Choose another port.` });
    }
    if (next.port !== 22 && next.port < 1024) {
      throw httpError.badRequest({ id: 'Gunakan port 22 atau port 1024-65535 untuk SSH.', en: 'Use port 22 or a port between 1024 and 65535 for SSH.' }, { port: 'invalid' });
    }
    if (!(await sshdInstalled())) {
      throw httpError.conflict({ id: 'Server SSH (openssh-server) belum terpasang.', en: 'The SSH server (openssh-server) is not installed.' });
    }
    if (prev.password_authentication && !next.password_authentication && !confirm && !(await rootHasKey())) {
      throw httpError.conflict({ id: 'Mematikan login kata sandi tanpa satu pun kunci SSH di /root/.ssh/authorized_keys akan mengunci Anda dari server. Tambahkan kunci terlebih dulu, atau kirim ulang dengan confirm.', en: 'Disabling password login with no SSH key in /root/.ssh/authorized_keys will lock you out of the server. Add a key first, or resend with confirm.' });
    }
    if (next.permit_root_login === 'no' && !confirm && prev.permit_root_login !== 'no') {
      throw httpError.conflict({ id: 'Login root akan dimatikan total. Pastikan ada pengguna sudo lain agar Anda tidak terkunci. Kirim ulang dengan confirm bila yakin.', en: 'Root login will be disabled completely. Make sure another sudo user exists so you are not locked out. Resend with confirm if you are sure.' });
    }

    const old = await sys.readFile(SSHD_DROPIN);
    const restore = async () => {
      if (old === null) await sys.remove(SSHD_DROPIN).catch(() => undefined);
      else await sys.writeFile(SSHD_DROPIN, old, { mode: 0o644 });
    };
    await sys.writeFile(SSHD_DROPIN, renderSshdConf(next), { mode: 0o644, mkdir: true });
    try {
      const test = await sys.exec('sshd', ['-t'], { allowFail: true, simulate: () => ({ stdout: '' }) });
      if (test.code !== 0) {
        throw httpError.badRequest({ id: 'Konfigurasi SSH ditolak oleh sshd -t, perubahan dibatalkan.', en: 'sshd -t rejected the SSH configuration; the change was rolled back.' }, { output: (test.stderr || test.stdout).slice(0, 1000) });
      }
      // keep the new port reachable BEFORE sshd starts listening on it
      if (next.port !== prev.port && (await firewallStatus()).enabled) {
        await applyAdd({ action: 'allow', proto: 'tcp', port: String(next.port), source: 'any', comment: 'krevia:ssh', preset: 'ssh' });
      }
      if (next.port !== prev.port) {
        // Ubuntu starts sshd through ssh.socket, which owns the listening port
        await sys.exec('systemctl', ['daemon-reload'], { allowFail: true });
        await sys.service('ssh.socket', 'restart', { allowFail: true });
        await sys.service('ssh', 'restart');
      } else {
        await sys.service('ssh', 'reload');
      }
      patchSetting('security_ssh', next);
    } catch (e) {
      await restore();
      patchSetting('security_ssh', prev);
      await sys.service('ssh', 'reload', { allowFail: true }).catch(() => undefined);
      throw e;
    }
    if (next.port !== prev.port && (await fail2banInstalled())) await applyFail2banConfig().catch(() => undefined);
    audit(req, 'security.ssh_server.update', { target: 'sshd', details: { before: prev, after: next } });
    return state(req.ip);
  });
}
