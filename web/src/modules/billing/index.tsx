import { lazy } from 'react';
import { Banknote, BarChart3, CalendarClock, CreditCard, Landmark, Plus, Receipt, SlidersHorizontal, Wallet } from 'lucide-react';
import { defineModule } from '@/lib/modules';

export default defineModule({
  key: 'billing',
  account: [
    {
      path: 'billing', title: { id: 'Tagihan', en: 'Billing' }, icon: CreditCard, group: 'billing', order: 10,
      description: { id: 'Tagihan layanan hosting Anda dan cara membayarnya.', en: 'Invoices for your hosting services and how to pay.' },
      keywords: ['invoice', 'tagihan', 'bayar', 'pembayaran', 'payment', 'faktur'],
      component: lazy(() => import('./pages/AccountBilling')),
    },
    {
      path: 'billing/payments', title: { id: 'Riwayat pembayaran', en: 'Payment history' }, icon: Banknote, group: 'billing', order: 20,
      keywords: ['bukti', 'transfer', 'proof', 'payment'],
      component: lazy(() => import('./pages/MyPayments')),
    },
    {
      path: 'billing/instructions', title: { id: 'Cara pembayaran', en: 'How to pay' }, icon: Landmark, group: 'billing', order: 30,
      keywords: ['rekening', 'bank', 'qris', 'transfer'],
      component: lazy(() => import('./pages/PaymentInstructions')),
    },
    { path: 'billing/:invoiceId', title: { id: 'Detail tagihan', en: 'Invoice' }, group: 'billing', nav: false, component: lazy(() => import('./pages/CustomerInvoice')) },
  ],
  admin: [
    {
      path: 'billing', title: { id: 'Tagihan', en: 'Invoices' }, icon: Receipt, group: 'billing', order: 10, permission: 'billing.manage',
      description: { id: 'Buat tagihan, catat pembayaran, dan pantau yang belum dibayar.', en: 'Create invoices, record payments and track what is unpaid.' },
      keywords: ['invoice', 'tagihan', 'faktur', 'bayar', 'lunas', 'billing'],
      component: lazy(() => import('./pages/AdminInvoices')),
    },
    {
      path: 'billing/new', title: { id: 'Buat tagihan', en: 'Create invoice' }, icon: Plus, group: 'billing', order: 20, permission: 'billing.manage', nav: false,
      keywords: ['invoice baru', 'new invoice'],
      component: lazy(() => import('./pages/AdminInvoiceCreate')),
    },
    {
      path: 'billing/payments', title: { id: 'Pembayaran', en: 'Payments' }, icon: Wallet, group: 'billing', order: 30, permission: 'billing.manage',
      description: { id: 'Periksa bukti transfer dan setujui pembayaran.', en: 'Review transfer proofs and approve payments.' },
      keywords: ['bukti transfer', 'proof', 'verifikasi', 'approve'],
      component: lazy(() => import('./pages/AdminPayments')),
    },
    {
      path: 'billing/renewals', title: { id: 'Perpanjangan', en: 'Renewals' }, icon: CalendarClock, group: 'billing', order: 40, permission: 'billing.manage',
      description: { id: 'Akun yang akan jatuh tempo, penangguhan, dan otomatisasi.', en: 'Accounts coming due, suspensions and automation.' },
      keywords: ['jatuh tempo', 'overdue', 'tunggakan', 'suspend', 'otomatisasi', 'automation', 'renewal'],
      component: lazy(() => import('./pages/AdminRenewals')),
    },
    {
      path: 'billing/reports', title: { id: 'Laporan pendapatan', en: 'Revenue report' }, icon: BarChart3, group: 'billing', order: 50, permission: 'billing.manage',
      description: { id: 'Grafik pendapatan bulanan dan pelanggan teratas.', en: 'Monthly revenue charts and top customers.' },
      keywords: ['pendapatan', 'revenue', 'laporan', 'report', 'grafik', 'csv'],
      component: lazy(() => import('./pages/AdminReports')),
    },
    {
      path: 'billing/profile', title: { id: 'Rekening & QRIS', en: 'Bank accounts & QRIS' }, icon: Landmark, group: 'billing', order: 60, permission: 'billing.manage',
      description: { id: 'Data penjual, rekening bank, dan QRIS untuk pembayaran.', en: 'Seller details, bank accounts and QRIS for payments.' },
      keywords: ['bank', 'rekening', 'qris', 'npwp', 'perusahaan'],
      component: lazy(() => import('./pages/AdminProfile')),
    },
    {
      path: 'billing/settings', title: { id: 'Aturan penagihan', en: 'Billing rules' }, icon: SlidersHorizontal, group: 'billing', order: 70, permission: 'billing.manage',
      description: { id: 'Pajak, penomoran, pengingat, dan penangguhan otomatis.', en: 'Tax, numbering, reminders and automatic suspension.' },
      keywords: ['ppn', 'pajak', 'tax', 'prefix', 'pengingat', 'reminder', 'suspend', 'terminate'],
      component: lazy(() => import('./pages/AdminSettings')),
    },
    { path: 'billing/:invoiceId', title: { id: 'Detail tagihan', en: 'Invoice' }, group: 'billing', permission: 'billing.manage', nav: false, component: lazy(() => import('./pages/AdminInvoiceDetail')) },
  ],
  hosting: [
    {
      path: 'billing', title: { id: 'Tagihan', en: 'Billing' }, icon: CreditCard, group: 'billing', order: 10,
      description: { id: 'Lihat tagihan, bayar, dan cek masa aktif layanan.', en: 'See invoices, pay, and check your renewal date.' },
      keywords: ['invoice', 'tagihan', 'bayar', 'perpanjang', 'renew', 'payment'],
      component: lazy(() => import('./pages/HostingBilling')),
    },
    {
      path: 'billing/instructions', title: { id: 'Cara pembayaran', en: 'How to pay' }, icon: Landmark, group: 'billing', order: 20,
      keywords: ['rekening', 'bank', 'qris', 'transfer'],
      component: lazy(() => import('./pages/PaymentInstructions')),
    },
    { path: 'billing/:invoiceId', title: { id: 'Detail tagihan', en: 'Invoice' }, group: 'billing', nav: false, component: lazy(() => import('./pages/CustomerInvoice')) },
  ],
});
