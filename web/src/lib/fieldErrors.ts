/**
 * One place that turns server field messages into sentences the user can read.
 *
 * Server field errors are usually localized sentences already, but some are machine codes
 * (`required`, `current_ip_missing`, `invalid_path`) or bilingual "Indonesia / English" strings that
 * did not go through the server's parse(). useForm (applyApiError / setError) and FormField run every
 * error through fieldErrorText(), so modules no longer need their own `fe()` mappers.
 *
 *   fieldErrorText('required')                      → 'Wajib diisi' / 'Required'
 *   fieldErrorText('Isi nama / Enter a name')       → only the half for the current language
 *   fieldErrorText({ id: 'Salah', en: 'Wrong' })    → tm(...)
 *   registerFieldErrorCodes({ quota_exceeded: ['Kuota habis', 'Quota used up'] })  // module-specific codes
 */
import { getLocale, t, tm, type Text } from './i18n';

const CODES: Record<string, [id: string, en: string]> = {
  required: ['Wajib diisi', 'Required'],
  missing: ['Wajib diisi', 'Required'],
  invalid: ['Isian ini belum benar', 'This value is not valid'],
  invalid_format: ['Formatnya belum benar', 'The format is not valid'],
  invalid_value: ['Isian ini belum benar', 'This value is not valid'],
  invalid_type: ['Jenis isian tidak sesuai', 'Wrong kind of value'],
  invalid_email: ['Alamat email belum benar', 'Enter a valid email address'],
  invalid_domain: ['Nama domain belum benar, contoh: tokosaya.com', 'Enter a valid domain, e.g. example.com'],
  invalid_url: ['Alamat URL belum benar, contoh: https://tokosaya.com', 'Enter a valid URL, e.g. https://example.com'],
  invalid_ip: ['Alamat IP belum benar', 'Enter a valid IP address'],
  invalid_date: ['Tanggal belum benar', 'Enter a valid date'],
  invalid_json: ['Format JSON belum benar', 'The JSON is not valid'],
  invalid_path: ['Lokasi skrip tidak aman. Gunakan /etc/krevia/hooks atau /usr/local/sbin', 'Unsafe script location. Use /etc/krevia/hooks or /usr/local/sbin'],
  unsafe_script: ['Skrip tidak aman: harus milik root dan tidak bisa ditulis orang lain', 'Unsafe script: it must be owned by root and not writable by others'],
  unknown_event: ['Peristiwa ini tidak dikenal', 'Unknown event'],
  current_ip_missing: ['Tambahkan IP Anda sendiri ke daftar agar tidak terkunci', 'Add your own IP to the list so you do not lock yourself out'],
  too_short: ['Terlalu pendek', 'Too short'],
  too_long: ['Terlalu panjang', 'Too long'],
  too_small: ['Nilainya terlalu kecil', 'The value is too small'],
  too_big: ['Nilainya terlalu besar', 'The value is too large'],
  out_of_range: ['Di luar rentang yang diizinkan', 'Outside the allowed range'],
  duplicate: ['Sudah ada', 'Already exists'],
  conflict: ['Sudah ada', 'Already exists'],
  exists: ['Sudah ada', 'Already exists'],
  taken: ['Sudah dipakai', 'Already taken'],
  in_use: ['Sedang dipakai, tidak bisa diubah', 'In use, cannot be changed'],
  not_found: ['Tidak ditemukan', 'Not found'],
  not_allowed: ['Tidak diizinkan', 'Not allowed'],
  forbidden: ['Tidak diizinkan', 'Not allowed'],
  mismatch: ['Tidak cocok', 'Does not match'],
  weak_password: ['Kata sandi terlalu lemah', 'The password is too weak'],
  past_date: ['Tanggal tidak boleh di masa lalu', 'The date cannot be in the past'],
  limit_reached: ['Batas paket sudah tercapai', 'The package limit is reached'],
};

/** Add or override code → sentence pairs (e.g. from a module's manifest or api file). */
export function registerFieldErrorCodes(codes: Record<string, [id: string, en: string]>) {
  Object.assign(CODES, codes);
}

const MACHINE = /^[a-z][a-z0-9]*(?:[_.][a-z0-9]+)*$/;

/** Bilingual "Indonesia / English" → the half for the current language (same rule as the server). */
function oneLanguage(message: string): string {
  const parts = message.split(' / ');
  if (parts.length !== 2 || !parts[0]!.trim() || !parts[1]!.trim()) return message;
  return (getLocale() === 'en' ? parts[1]! : parts[0]!).trim();
}

/** Readable, single-language text for a field error (undefined for empty / false). */
export function fieldErrorText(message: Text | false): string | undefined {
  if (!message) return undefined;
  const text = tm(message).trim();
  if (!text) return undefined;
  const code = CODES[text];
  if (code) return t(code[0], code[1]);
  // An unknown machine code (snake_case, no spaces): never show it raw.
  if (MACHINE.test(text) && text.includes('_')) return t('Isian ini belum benar', 'This value is not valid');
  return oneLanguage(text);
}
