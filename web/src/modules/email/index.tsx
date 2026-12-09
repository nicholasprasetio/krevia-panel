import { lazy } from 'react';
import { CornerUpRight, Filter, HardDrive, Inbox, Mail, Reply, Route, Server, Users } from 'lucide-react';
import type { ModuleDef } from '@/lib/modules';

export default {
  key: 'email',
  hosting: [
    {
      path: 'email',
      title: { id: 'Akun Email', en: 'Email Accounts' },
      description: { id: 'Buat dan kelola kotak surat untuk domain Anda.', en: 'Create and manage mailboxes for your domains.' },
      icon: Mail, group: 'email', order: 10, feature: 'email',
      keywords: ['mailbox', 'webmail', 'kotak surat', 'imap', 'smtp', 'pop3', 'hubungkan perangkat', 'connect devices', 'outlook', 'thunderbird'],
      component: lazy(() => import('./pages/EmailAccounts')),
    },
    {
      path: 'email/forwarders',
      title: { id: 'Penerusan Email', en: 'Forwarders' },
      description: { id: 'Teruskan email ke alamat lain atau domain lain.', en: 'Forward mail to another address or domain.' },
      icon: CornerUpRight, group: 'email', order: 20, feature: 'email_forwarders',
      keywords: ['forwarder', 'teruskan', 'forward', 'alias'],
      component: lazy(() => import('./pages/Forwarders')),
    },
    {
      path: 'email/default-address',
      title: { id: 'Alamat Bawaan', en: 'Default Address' },
      description: { id: 'Atur email ke alamat yang tidak terdaftar (catch-all).', en: 'Handle mail to unknown addresses (catch-all).' },
      icon: Inbox, group: 'email', order: 30, feature: 'email_forwarders',
      keywords: ['catch-all', 'catchall', 'default address', 'semua alamat'],
      component: lazy(() => import('./pages/DefaultAddress')),
    },
    {
      path: 'email/routing',
      title: { id: 'Perutean Email', en: 'Email Routing' },
      description: { id: 'Pilih email domain diterima di server ini atau tempat lain.', en: 'Choose whether mail is received here or elsewhere.' },
      icon: Route, group: 'email', order: 40, feature: 'email_routing',
      keywords: ['mx', 'routing', 'remote', 'backup mx', 'google workspace'],
      component: lazy(() => import('./pages/Routing')),
    },
    {
      path: 'email/autoresponders',
      title: { id: 'Balasan Otomatis', en: 'Autoresponders' },
      description: { id: 'Balas email masuk otomatis saat Anda libur.', en: 'Automatically reply while you are away.' },
      icon: Reply, group: 'email', order: 50, feature: 'autoresponders',
      keywords: ['autoresponder', 'vacation', 'cuti', 'libur', 'auto reply'],
      component: lazy(() => import('./pages/Autoresponders')),
    },
    {
      path: 'email/filters',
      title: { id: 'Filter Email', en: 'Email Filters' },
      description: { id: 'Atur email masuk otomatis dengan aturan.', en: 'Sort incoming mail automatically with rules.' },
      icon: Filter, group: 'email', order: 60, feature: 'email_filters',
      keywords: ['filter', 'sieve', 'aturan', 'rule', 'folder'],
      component: lazy(() => import('./pages/Filters')),
    },
    {
      path: 'email/lists',
      title: { id: 'Milis', en: 'Mailing Lists' },
      description: { id: 'Satu alamat untuk banyak penerima.', en: 'One address for many recipients.' },
      icon: Users, group: 'email', order: 70, feature: 'mailing_lists',
      keywords: ['mailing list', 'milis', 'newsletter', 'anggota', 'members'],
      component: lazy(() => import('./pages/MailingLists')),
    },
    { path: 'email/lists/:listId', title: { id: 'Detail Milis', en: 'Mailing List' }, group: 'email', feature: 'mailing_lists', nav: false, component: lazy(() => import('./pages/ListDetail')) },
    {
      path: 'email/usage',
      title: { id: 'Ruang Email', en: 'Email Disk Usage' },
      description: { id: 'Lihat pemakaian penyimpanan tiap akun email.', en: 'See storage used by each mailbox.' },
      icon: HardDrive, group: 'email', order: 80, feature: 'email',
      keywords: ['disk usage', 'kuota', 'quota', 'penyimpanan', 'storage'],
      component: lazy(() => import('./pages/DiskUsage')),
    },
  ],
  admin: [
    {
      path: 'email',
      title: { id: 'Email Pelanggan', en: 'Customer Email' },
      description: { id: 'Cari semua kotak surat dan pemakaian email per akun.', en: 'Search all mailboxes and email usage per account.' },
      icon: Mail, group: 'email', order: 10, permission: 'email.manage',
      keywords: ['mailbox', 'kotak surat', 'email'],
      component: lazy(() => import('./pages/AdminMailboxes')),
    },
    {
      path: 'email/server',
      title: { id: 'Server Email', en: 'Mail Server' },
      description: { id: 'Status Postfix/Dovecot dan bangun ulang konfigurasi.', en: 'Postfix/Dovecot status and config rebuild.' },
      icon: Server, group: 'email', order: 20, roles: ['super_admin'],
      keywords: ['postfix', 'dovecot', 'rebuild', 'bangun ulang'],
      component: lazy(() => import('./pages/MailServer')),
    },
  ],
} satisfies ModuleDef;
