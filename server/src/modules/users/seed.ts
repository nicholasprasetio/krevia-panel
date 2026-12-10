/** Demo data of the users module: contacts and staff notes for the demo customers + reseller registry files. */
import { all, get, insert } from '../../core/db.ts';
import type { SeedContext } from '../../core/modules.ts';
import { sqlDate } from '../../core/util.ts';
import { writeResellerRegistry } from './common.ts';

const daysAgo = (n: number) => sqlDate(new Date(Date.now() - n * 86_400_000));

export async function seedUsers(ctx: SeedContext): Promise<void> {
  const demoAccount = ctx.accounts[0];
  const demo = get<{ id: number; name: string }>('SELECT id, name FROM users WHERE id = ?', demoAccount?.owner_id ?? 0) ?? ctx.customers[0];
  const author = ctx.superAdmin;
  const authorName = author.name || author.username;

  const hasContacts = (userId: number) => !!get('SELECT 1 FROM user_contacts WHERE user_id = ?', userId);
  const hasNotes = (userId: number) => !!get('SELECT 1 FROM user_notes WHERE user_id = ?', userId);

  if (demo) {
    if (!hasContacts(demo.id)) {
      insert('user_contacts', { user_id: demo.id, name: demo.name, email: 'andi@krevia-demo.id', phone: '+62 812-0000-0001', role: 'owner', notes: 'Pemilik usaha. Lebih mudah dihubungi lewat WhatsApp pada jam kerja.' });
      insert('user_contacts', { user_id: demo.id, name: 'Rina Wulandari', email: 'keuangan@krevia-demo.id', phone: '+62 811-0000-0002', role: 'billing', notes: 'Bagian keuangan, penerima faktur setiap bulan.' });
      insert('user_contacts', { user_id: demo.id, name: 'Budi Santoso', email: 'budi@krevia-demo.id', phone: '+62 857-0000-0003', role: 'technical', notes: 'Pengembang web lepas yang mengelola WordPress toko online.' });
    }
    if (!hasNotes(demo.id)) {
      insert('user_notes', { user_id: demo.id, author_id: author.id, author_name: authorName, body: 'Pelanggan sejak 2023. Paket Bisnis, perpanjangan tahunan dibayar tepat waktu. Prioritaskan bila membuka tiket.', pinned: 1, created_at: daysAgo(120) });
      insert('user_notes', { user_id: demo.id, author_id: author.id, author_name: authorName, body: 'Meminta penambahan kuota email menjadi 50 kotak surat. Sudah disetujui, berlaku mulai siklus tagihan berikutnya.', pinned: 0, created_at: daysAgo(14) });
      insert('user_notes', { user_id: demo.id, author_id: author.id, author_name: authorName, body: 'Migrasi domain krevia-demo.id dari penyedia lama selesai tanpa downtime.', pinned: 0, created_at: daysAgo(60) });
    }
  }

  const others = ctx.customers.filter((c) => c.id !== demo?.id).slice(0, 3);
  const samples = [
    { role: 'billing' as const, name: 'Dewi Puspitasari', email: 'dewi.puspitasari@example.com', phone: '+62 813-0000-0004', notes: 'Penagihan dikirim ke email ini.' },
    { role: 'technical' as const, name: 'Agus Hartono', email: 'agus.hartono@example.net', phone: '+62 821-0000-0005', notes: 'Admin IT, tersedia pukul 09.00-17.00 WIB.' },
    { role: 'owner' as const, name: 'Siti Nurjanah', email: 'siti.nurjanah@example.org', phone: '+62 878-0000-0006', notes: null },
  ];
  others.forEach((c, i) => {
    if (!hasContacts(c.id)) insert('user_contacts', { user_id: c.id, ...samples[i % samples.length] });
    if (!hasNotes(c.id)) {
      insert('user_notes', {
        user_id: c.id, author_id: author.id, author_name: authorName, pinned: 0, created_at: daysAgo(7 + i * 11),
        body: ['Minta dihubungi sebelum jendela pemeliharaan server.', 'Tertarik upgrade ke paket yang lebih besar bulan depan.', 'Pernah komplain soal kecepatan email, sudah ditangani dan diverifikasi.'][i % 3],
      });
    }
  });

  // reseller registry files (ACL + limits snapshot) for the demo resellers
  for (const a of all<any>("SELECT * FROM users WHERE role = 'admin'")) await writeResellerRegistry(a);
}
