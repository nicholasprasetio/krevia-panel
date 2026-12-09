import { lazy } from 'react';
import { ArrowRightLeft, Globe, ShieldAlert, Wrench } from 'lucide-react';
import { defineModule } from '@/lib/modules';

export default defineModule({
  key: 'domains',
  hosting: [
    {
      path: 'domains',
      title: { id: 'Domain', en: 'Domains' },
      description: { id: 'Domain tambahan, subdomain dan alias, lengkap dengan HTTPS dan folder website.', en: 'Addon domains, subdomains and aliases, with HTTPS and website folders.' },
      icon: Globe,
      group: 'domains',
      order: 10,
      keywords: ['domain', 'subdomain', 'addon', 'alias', 'parked', 'parkir', 'document root', 'https', 'www', 'php'],
      component: lazy(() => import('./pages/Domains')),
    },
    { path: 'domains/:domainId', title: { id: 'Detail Domain', en: 'Domain Details' }, group: 'domains', nav: false, component: lazy(() => import('./pages/DomainDetail')) },
    {
      path: 'redirects',
      title: { id: 'Pengalihan', en: 'Redirects' },
      description: { id: 'Arahkan alamat lama ke alamat baru (301/302), lengkap dengan tombol uji.', en: 'Send old addresses to new ones (301/302) with a test button.' },
      icon: ArrowRightLeft,
      group: 'domains',
      order: 20,
      feature: 'redirects',
      keywords: ['redirect', 'pengalihan', '301', '302', 'wildcard', 'pindah alamat'],
      component: lazy(() => import('./pages/Redirects')),
    },
    {
      path: 'maintenance',
      title: { id: 'Mode Perawatan', en: 'Maintenance Mode' },
      description: { id: 'Tampilkan halaman “sedang dirawat” saat memperbarui website.', en: 'Show a “back soon” page while updating a website.' },
      icon: Wrench,
      group: 'domains',
      order: 30,
      keywords: ['maintenance', 'perawatan', '503', 'sedang dirawat', 'offline'],
      component: lazy(() => import('./pages/Maintenance')),
    },
  ],
  admin: [
    {
      path: 'domains',
      title: { id: 'Semua Domain', en: 'All Domains' },
      description: { id: 'Semua domain di server, dengan filter dan pemindahan antar akun.', en: 'Every domain on the server, with filters and moving between accounts.' },
      icon: Globe,
      group: 'domains',
      order: 10,
      permission: 'domains.manage',
      keywords: ['domain', 'subdomain', 'alias', 'move', 'pindah'],
      component: lazy(() => import('./pages/AdminDomains')),
    },
    {
      path: 'domain-blocklist',
      title: { id: 'Daftar Blokir Domain', en: 'Domain Blocklist' },
      description: { id: 'Blokir nama domain yang meniru bank, instansi, atau merek.', en: 'Block domain names that imitate banks, government bodies or brands.' },
      icon: ShieldAlert,
      group: 'domains',
      order: 20,
      roles: ['super_admin'],
      keywords: ['blocklist', 'blokir', 'reserved', 'phishing'],
      component: lazy(() => import('./pages/Blocklist')),
    },
  ],
});
