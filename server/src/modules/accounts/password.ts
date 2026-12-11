/** Change the hosting (system / FTP / SSH) password of an account — shared by the customer and admin routes. */
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import { audit } from '../../core/audit.ts';
import { hasPerm, requireUser, verifyPassword } from '../../core/auth.ts';
import { httpError } from '../../core/http.ts';
import { setSystemPassword } from '../../core/provision.ts';
import type { AccountRow } from '../../core/types.ts';
import { randomPassword } from '../../core/util.ts';
import { applyPassword } from '../users/common.ts';
import { zBool, zPassword } from '../../core/validators.ts';
import { fieldError, getUserRow, minPasswordLength, parse } from './service.ts';

const schema = z.object({
  password: zPassword.optional(),
  generate: zBool.optional(),
  current_password: z.string().max(200).optional(),
  /** staff only: also make it the owner's panel login password (one password, as in cPanel) */
  panel_too: zBool.optional(),
});

/**
 * Customers must confirm with their own panel password (unless a staff member is "logged in as" them);
 * staff need the `accounts.password` privilege. The new password is only ever returned when it was generated.
 */
export async function changeSystemPassword(req: FastifyRequest, account: AccountRow): Promise<{ ok: true; password?: string; panel_too: boolean; warnings: unknown[] }> {
  const user = requireUser(req);
  const body = parse(schema, req.body, req);
  const generate = body.generate === true;
  if (user.role !== 'customer') {
    if (!hasPerm(user, 'accounts.password')) throw httpError.forbidden();
  } else if (!(req as any).session?.impersonator_id) {
    const row = getUserRow(user.id);
    if (!body.current_password) fieldError(req, 'current_password', { id: 'Masukkan kata sandi login Anda saat ini untuk konfirmasi.', en: 'Enter your current login password to confirm.' });
    if (!row || !(await verifyPassword(body.current_password!, row.password_hash))) {
      fieldError(req, 'current_password', { id: 'Kata sandi saat ini salah.', en: 'Your current password is incorrect.' });
    }
  }
  if (!body.password && !generate) fieldError(req, 'password', { id: 'Isi kata sandi baru atau pilih buat otomatis.', en: 'Enter a new password or choose to generate one.' });
  const password = body.password ?? randomPassword(Math.max(16, minPasswordLength()));
  if (password.length < minPasswordLength()) {
    fieldError(req, 'password', { id: `Kata sandi minimal ${minPasswordLength()} karakter.`, en: `Password must be at least ${minPasswordLength()} characters.` });
  }
  if (password.includes(account.username) && password.length < 14) {
    fieldError(req, 'password', { id: 'Kata sandi tidak boleh memuat nama pengguna hosting.', en: 'The password must not contain the hosting username.' });
  }
  let panelToo = false;
  if (body.panel_too === true && user.role !== 'customer') {
    const owner = getUserRow(account.owner_id);
    // a reseller may only set the panel password of its own customers; staff and admins are never touched
    if (!owner || owner.role !== 'customer' || (user.role === 'admin' && owner.parent_id !== user.id)) {
      fieldError(req, 'panel_too', { id: 'Kata sandi login panel pemilik akun ini tidak dapat Anda ubah.', en: 'You cannot change the panel login password of this account owner.' });
    }
  }
  const warnings = await setSystemPassword(account, password);
  if (body.panel_too === true && user.role !== 'customer') {
    await applyPassword(getUserRow(account.owner_id)!, password); // ends the owner's sessions and API tokens
    panelToo = true;
  }
  audit(req, 'accounts.password', { accountId: account.id, target: account.username, details: { generated: !body.password, panel_too: panelToo } });
  return { ok: true, ...(body.password ? {} : { password }), panel_too: panelToo, warnings };
}

