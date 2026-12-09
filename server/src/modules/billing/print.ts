/** Printable invoice (self-contained HTML, no external assets). */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { escapeHtml as esc } from '../../core/notify.ts';
import { effectiveProfile } from './profile.ts';
import { QRIS_DIR } from './files.ts';
import { CYCLES, rp } from './util.ts';
import { getInvoice, toView, type InvoiceRow } from './view.ts';

type Lang = 'id' | 'en';
const L: Record<string, [string, string]> = {
  invoice: ['FAKTUR', 'INVOICE'],
  number: ['Nomor', 'Number'],
  issue: ['Tanggal terbit', 'Issue date'],
  due: ['Jatuh tempo', 'Due date'],
  billTo: ['Ditagihkan kepada', 'Bill to'],
  from: ['Dari', 'From'],
  description: ['Deskripsi', 'Description'],
  qty: ['Jml', 'Qty'],
  price: ['Harga', 'Price'],
  amount: ['Jumlah', 'Amount'],
  subtotal: ['Subtotal', 'Subtotal'],
  discount: ['Diskon', 'Discount'],
  total: ['Total', 'Total'],
  paid: ['Sudah dibayar', 'Paid'],
  refunded: ['Dikembalikan', 'Refunded'],
  balance: ['Sisa tagihan', 'Balance due'],
  period: ['Periode layanan', 'Service period'],
  account: ['Akun hosting', 'Hosting account'],
  notes: ['Catatan', 'Notes'],
  pay: ['Cara pembayaran', 'How to pay'],
  bank: ['Transfer bank', 'Bank transfer'],
  qris: ['Bayar dengan QRIS', 'Pay with QRIS'],
  print: ['Cetak', 'Print'],
  incl: ['sudah termasuk', 'included'],
  npwp: ['NPWP', 'Tax ID (NPWP)'],
  proofHint: ['Setelah transfer, unggah bukti pembayaran di panel agar tagihan segera kami proses.', 'After transferring, upload the proof of payment in the panel so we can process it quickly.'],
};
const STATUS: Record<string, [string, string]> = {
  draft: ['DRAF', 'DRAFT'],
  unpaid: ['BELUM DIBAYAR', 'UNPAID'],
  partial: ['DIBAYAR SEBAGIAN', 'PARTIALLY PAID'],
  overdue: ['JATUH TEMPO', 'OVERDUE'],
  paid: ['LUNAS', 'PAID'],
  cancelled: ['DIBATALKAN', 'CANCELLED'],
  refunded: ['DIKEMBALIKAN', 'REFUNDED'],
};

function qrisDataUri(profile: ReturnType<typeof effectiveProfile>): string | null {
  const q = profile.qris;
  if (!q) return null;
  try {
    return `data:${q.mime};base64,${readFileSync(path.join(QRIS_DIR, path.basename(q.stored))).toString('base64')}`;
  } catch {
    return null;
  }
}

export function renderInvoiceHtml(inv: InvoiceRow, opts: { lang: Lang; nonce?: string; autoPrint?: boolean; today?: string }): string {
  const idx = opts.lang === 'en' ? 1 : 0;
  const t = (k: string) => (L[k] as [string, string])[idx];
  const v = toView(inv, { staff: false, items: true, payments: false, today: opts.today });
  const profile = effectiveProfile(inv.reseller_id);
  const from = { ...profile, ...(v.bill_from as Record<string, string>) };
  const to = v.bill_to as Record<string, string>;
  const st = STATUS[v.display_status as string] ?? STATUS.unpaid!;
  const open = inv.status === 'unpaid';
  const cycle = inv.billing_cycle ? CYCLES[inv.billing_cycle]?.label[opts.lang] ?? inv.billing_cycle : '';
  const qris = open ? qrisDataUri(profile) : null;
  const rows = (v.items as any[])
    .map((i) => `<tr><td>${esc(i.description)}</td><td class="n">${i.quantity}</td><td class="n">${rp(i.unit_price)}</td><td class="n">${rp(i.amount)}</td></tr>`)
    .join('');
  const line = (label: string, value: string, cls = '') => `<tr class="${cls}"><td colspan="3" class="r">${esc(label)}</td><td class="n">${value}</td></tr>`;
  const taxLabel = `${inv.tax_label} ${inv.tax_rate_bp / 100}%${inv.tax_inclusive ? ` (${t('incl')})` : ''}`;
  const banks = open
    ? profile.bank_accounts
        .map((b) => `<div class="bank"><b>${esc(b.bank)}</b> ${esc(b.account_number)}<br><span>a.n. ${esc(b.account_name)}${b.branch ? ` — ${esc(b.branch)}` : ''}</span></div>`)
        .join('')
    : '';
  const script = opts.autoPrint && opts.nonce ? `<script nonce="${opts.nonce}">window.addEventListener('load',function(){window.print()})</script>` : '';
  return `<!doctype html>
<html lang="${opts.lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(inv.number)}</title>
<style>
*{box-sizing:border-box}body{font:14px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#1f2937;margin:0;background:#f3f4f6}
.sheet{max-width:820px;margin:24px auto;background:#fff;padding:40px;border-radius:8px;box-shadow:0 1px 6px rgba(0,0,0,.1);position:relative}
h1{font-size:26px;letter-spacing:.08em;margin:0}.top{display:flex;justify-content:space-between;gap:24px;align-items:flex-start}
.meta{text-align:right}.meta div{margin:2px 0}.stamp{display:inline-block;border:2px solid;padding:2px 10px;border-radius:4px;font-weight:700;letter-spacing:.05em;margin-top:6px}
.s-paid{color:#15803d}.s-overdue,.s-cancelled,.s-refunded{color:#b91c1c}.s-unpaid,.s-partial,.s-draft{color:#b45309}
.cols{display:flex;gap:32px;margin:28px 0}.cols>div{flex:1}.cols h4{margin:0 0 4px;font-size:11px;text-transform:uppercase;color:#6b7280;letter-spacing:.08em}
table{width:100%;border-collapse:collapse}th{background:#f3f4f6;text-align:left;padding:8px;font-size:12px;text-transform:uppercase;color:#4b5563}
td{padding:8px;border-bottom:1px solid #e5e7eb;vertical-align:top}.n{text-align:right;white-space:nowrap}.r{text-align:right;color:#4b5563}
tr.grand td{font-weight:700;font-size:16px;border-top:2px solid #111827}.pay{margin-top:28px;display:flex;gap:28px;flex-wrap:wrap}
.bank{margin:0 0 10px}.bank span{color:#6b7280}.qr{width:180px;height:180px;object-fit:contain;border:1px solid #e5e7eb;border-radius:6px}
.foot{margin-top:28px;font-size:12px;color:#6b7280;border-top:1px solid #e5e7eb;padding-top:12px}.btn{position:fixed;right:16px;top:16px;padding:8px 16px;border:0;border-radius:6px;background:#2f6bff;color:#fff;font:inherit;cursor:pointer}
@media print{body{background:#fff}.sheet{box-shadow:none;margin:0;padding:0;max-width:none}.btn{display:none}}
</style></head><body>
<div class="sheet">
<div class="top"><div><h1>${t('invoice')}</h1><div><b>${esc(from.company_name ?? '')}</b></div>
${from.legal_address ? `<div>${esc(from.legal_address).replace(/\n/g, '<br>')}</div>` : ''}
${from.npwp ? `<div>${t('npwp')}: ${esc(from.npwp)}</div>` : ''}
<div>${esc([from.email, from.phone].filter(Boolean).join(' · '))}</div></div>
<div class="meta"><div><b>${esc(inv.number)}</b></div><div>${t('issue')}: ${esc(inv.issue_date)}</div><div>${t('due')}: ${esc(inv.due_date)}</div>
<div class="stamp s-${esc(v.display_status)}">${st[idx]}</div></div></div>
<div class="cols"><div><h4>${t('billTo')}</h4><b>${esc(to.name ?? '')}</b>${to.company ? `<br>${esc(to.company)}` : ''}<br>${esc(to.email ?? '')}${to.address ? `<br>${esc(to.address).replace(/\n/g, '<br>')}` : ''}</div>
<div>${inv.account_username ? `<h4>${t('account')}</h4>${esc(inv.account_username)}${inv.account_domain ? ` — ${esc(inv.account_domain)}` : ''}<br>` : ''}
${inv.period_start && inv.period_end ? `<h4 style="margin-top:8px">${t('period')}</h4>${esc(inv.period_start)} → ${esc(inv.period_end)}${cycle ? ` (${esc(cycle)})` : ''}` : ''}</div></div>
<table><thead><tr><th>${t('description')}</th><th class="n">${t('qty')}</th><th class="n">${t('price')}</th><th class="n">${t('amount')}</th></tr></thead><tbody>${rows}
${line(t('subtotal'), rp(inv.subtotal))}${inv.discount ? line(t('discount'), `-${rp(inv.discount)}`) : ''}${inv.tax_rate_bp > 0 || inv.tax > 0 ? line(taxLabel, rp(inv.tax)) : ''}
${line(t('total'), rp(inv.total), 'grand')}${inv.amount_paid ? line(t('paid'), rp(inv.amount_paid)) : ''}${inv.refunded ? line(t('refunded'), rp(inv.refunded)) : ''}${open ? line(t('balance'), rp(v.balance), 'grand') : ''}
</tbody></table>
${inv.notes ? `<p><b>${t('notes')}:</b> ${esc(inv.notes).replace(/\n/g, '<br>')}</p>` : ''}
${open && (banks || qris || profile.instructions) ? `<div class="pay"><div style="flex:1;min-width:240px"><h4>${t('pay')}</h4>${banks ? `<div><b>${t('bank')}</b></div>${banks}` : ''}${profile.instructions ? `<p>${esc(profile.instructions).replace(/\n/g, '<br>')}</p>` : ''}<p style="color:#6b7280">${t('proofHint')}</p></div>${qris ? `<div><h4>${t('qris')}</h4><img class="qr" alt="QRIS" src="${qris}"></div>` : ''}</div>` : ''}
${profile.footer_note ? `<div class="foot">${esc(profile.footer_note).replace(/\n/g, '<br>')}</div>` : ''}
</div>${script}</body></html>`;
}

export function renderInvoiceById(id: number, opts: { lang: Lang; nonce?: string; autoPrint?: boolean }): string | null {
  const inv = getInvoice(id);
  return inv ? renderInvoiceHtml(inv, opts) : null;
}
