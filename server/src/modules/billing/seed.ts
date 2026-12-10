/** Demo data: payment profiles, a year of paid invoices for the revenue chart, plus unpaid / overdue / pending-proof samples. */
import { get, run } from '../../core/db.ts';
import type { SeedContext } from '../../core/modules.ts';
import type { AccountRow, PackageRow, UserRow } from '../../core/types.ts';
import { addPayment, createInvoice, recompute } from './invoices.ts';
import { newBankId, saveProfile, type ProfileData } from './profile.ts';
import { addDaysStr, addMonthsStr, CYCLES, cycleMonths, cyclePrice, diffDays, today } from './util.ts';
import type { ItemInput } from './view.ts';

interface Plan {
  customer: UserRow;
  account: AccountRow;
  kind: 'manual' | 'renewal';
  items: ItemInput[];
  issue: string;
  due: string;
  period?: { start: string; end: string };
  cycle?: string;
  state: 'paid' | 'unpaid' | 'pending_proof';
  paidDate?: string;
  method?: string;
  exempt?: boolean;
  notes?: string;
}

// Demo payment details are obviously fake (all-zero numbers, marked as examples): a public demo must never show a
// real-looking bank account or tax ID next to a real company name, because a visitor could transfer money to it.
const DEMO_BANK_NOTE = 'Rekening contoh, ganti di menu Tagihan > Rekening & QRIS.';
const bank = (b: string, number: string, holder: string, branch = ''): ProfileData['bank_accounts'][number] => ({ id: newBankId(), bank: b, account_number: number, account_name: holder, branch, note: DEMO_BANK_NOTE, active: true });

export function seedBilling(ctx: SeedContext) {
  const t = today();
  const oldest = addMonthsStr(t, -12);
  saveProfile(0, {
    company_name: 'PT Prasetio Kreasi Digital',
    legal_address: 'Jl. Contoh Raya No. 1, Jakarta Selatan (alamat contoh)',
    npwp: '00.000.000.0-000.000',
    email: 'billing@krevia.id',
    phone: '+62 21 0000 0000',
    instructions: 'Transfer sesuai nominal tagihan sampai digit terakhir, lalu unggah bukti transfer di halaman tagihan. Pembayaran dikonfirmasi maksimal 1 x 24 jam kerja.',
    footer_note: 'Terima kasih telah mempercayakan website Anda kepada Krevia Hosting.',
    bank_accounts: [bank('BCA', '000 000 0001', 'PT Prasetio Kreasi Digital'), bank('Bank Mandiri', '000-00-0000000-2', 'PT Prasetio Kreasi Digital'), bank('BRI', '0000-00-000000-00-3', 'PT Prasetio Kreasi Digital')],
    qris: null,
  });
  const reseller = ctx.admins[0];
  if (reseller) {
    saveProfile(reseller.id, {
      company_name: reseller.company || 'Nusantara Web Studio',
      legal_address: 'Jl. Ahmad Yani No. 18, Surabaya 60234',
      npwp: '',
      email: reseller.email,
      phone: '+62 31 0000 0001',
      instructions: 'Mohon konfirmasi lewat tiket setelah transfer.',
      footer_note: '',
      bank_accounts: [bank('BNI', '000 000 0004', reseller.company || 'Nusantara Web Studio')],
      qris: null,
    });
  }

  const plans: Plan[] = [];
  const live = ctx.accounts.filter((a) => get('SELECT 1 FROM accounts WHERE id = ?', a.id));
  live.forEach((a, idx) => {
    const customer = get<UserRow>('SELECT * FROM users WHERE id = ?', a.owner_id);
    const pkg = a.package_id ? get<PackageRow>('SELECT * FROM packages WHERE id = ?', a.package_id) : undefined;
    if (!customer || !pkg || !a.next_due_date) return;
    const months = cycleMonths(a.billing_cycle) ?? 1;
    const price = cyclePrice(pkg, a.billing_cycle) ?? 0;
    if (price <= 0) return;
    const label = CYCLES[a.billing_cycle.toLowerCase()]?.label.id ?? a.billing_cycle;
    const history = months === 1 ? 8 : months <= 3 ? 4 : 2;
    for (let k = history; k >= 1; k--) {
      const start = addMonthsStr(a.next_due_date, -k * months);
      const end = addMonthsStr(start, months);
      const issue = addDaysStr(start, -14);
      if (issue < oldest || issue > t) continue;
      const paidDate = addDaysStr(issue, 1 + Math.floor(ctx.rand() * 9));
      plans.push({
        customer, account: a, kind: 'renewal', issue, due: start, period: { start, end }, cycle: a.billing_cycle, state: 'paid', paidDate: paidDate > t ? t : paidDate,
        method: ctx.rand() < 0.35 ? 'qris' : 'bank_transfer',
        items: [{ description: `Hosting ${pkg.name} — ${a.primary_domain} (${label}) ${start} s/d ${end}`, quantity: 1, unit_price: price }],
      });
    }
    if (idx % 3 === 0 && diffDays(a.next_due_date, t) <= 14) {
      const end = addMonthsStr(a.next_due_date, months);
      plans.push({
        customer, account: a, kind: 'renewal', issue: t, due: a.next_due_date, period: { start: a.next_due_date, end }, cycle: a.billing_cycle, state: 'unpaid',
        items: [{ description: `Hosting ${pkg.name} — ${a.primary_domain} (${label}) ${a.next_due_date} s/d ${end}`, quantity: 1, unit_price: price }],
      });
    }
  });

  // extra manual invoices for the main demo account so the list and the chart look alive
  const main = live[0];
  const demo = main ? get<UserRow>('SELECT * FROM users WHERE id = ?', main.owner_id) : undefined;
  if (main && demo) {
    const catalog: [string, number][] = [
      ['Registrasi domain .id (1 tahun)', 250_000],
      ['Paket Backup Harian Tambahan (6 bulan)', 180_000],
      ['Perpanjangan domain krevia-demo.id (1 tahun)', 215_000],
      ['Tambahan kapasitas disk 10 GB (3 bulan)', 90_000],
      ['Instalasi & konfigurasi WordPress', 350_000],
      ['SSL Premium (1 tahun)', 450_000],
      ['Optimasi kecepatan website', 275_000],
    ];
    const extras: [number, string, number, number][] = Array.from({ length: 12 }, (_, k) => {
      const [description, price] = catalog[k % catalog.length]!;
      return [-(335 - 30 * k), description, 1, price] as [number, string, number, number];
    });
    for (const [offset, description, quantity, unit_price] of extras) {
      const issue = addDaysStr(t, offset);
      if (issue < oldest) continue;
      plans.push({ customer: demo, account: main, kind: 'manual', issue, due: addDaysStr(issue, 7), state: 'paid', paidDate: addDaysStr(issue, 2), method: 'bank_transfer', items: [{ description, quantity, unit_price }] });
    }
    plans.push({
      customer: demo, account: main, kind: 'manual', issue: addDaysStr(t, -2), due: addDaysStr(t, 5), state: 'pending_proof',
      items: [{ description: 'Perpanjangan domain krevia-demo.id (1 tahun)', quantity: 1, unit_price: 215_000 }, { description: 'Privasi WHOIS', quantity: 1, unit_price: 50_000 }],
      notes: 'Terima kasih! Domain akan diperpanjang otomatis setelah pembayaran dikonfirmasi.',
    });
    plans.push({
      customer: demo, account: main, kind: 'manual', issue: addDaysStr(t, -8), due: addDaysStr(t, -1), state: 'unpaid', exempt: true,
      items: [{ description: 'Tambahan kapasitas disk 20 GB (3 bulan)', quantity: 1, unit_price: 150_000 }],
    });
  }

  plans.sort((x, y) => (x.issue < y.issue ? -1 : x.issue > y.issue ? 1 : 0));
  for (const p of plans) {
    const account = p.account;
    if (p.kind === 'renewal' && get('SELECT 1 FROM billing_invoices WHERE account_id = ? AND kind = ? AND period_start = ?', account.id, 'renewal', p.period!.start)) continue;
    const id = createInvoice({
      customer: p.customer, account, kind: p.kind, items: p.items, issue_date: p.issue, due_date: p.due, period: p.period, cycle: p.cycle,
      notes: p.notes, suspend_exempt: p.exempt, createdBy: ctx.superAdmin.id,
    });
    if (p.state === 'paid') {
      const inv = recompute(id)!;
      addPayment(id, { status: 'confirmed', amount: inv.total, method: p.method ?? 'bank_transfer', paid_date: p.paidDate, reference: `TRX${String(1_000_000 + id * 137).slice(-7)}`, sender_name: p.customer.name, bank: p.method === 'qris' ? 'QRIS' : 'BCA', submitted_by: p.customer.id, reviewed_by: ctx.superAdmin.id });
      recompute(id);
      run("UPDATE billing_invoices SET status = 'paid', paid_at = ?, applied_at = ? WHERE id = ?", `${p.paidDate} 10:15:00`, `${p.paidDate} 10:15:00`, id);
    } else if (p.state === 'pending_proof') {
      const inv = recompute(id)!;
      addPayment(id, { status: 'pending', amount: inv.total, method: 'bank_transfer', paid_date: addDaysStr(t, -1), reference: 'TRX2026120801', sender_name: p.customer.name, bank: 'BCA', note: 'Transfer dari rekening BCA atas nama saya.', submitted_by: p.customer.id });
    }
  }
  ctx.log(`billing: ${plans.length} invoices`);
}
