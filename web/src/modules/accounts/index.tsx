import { lazy } from 'react';
import { Info, Package, UserPlus, Users } from 'lucide-react';
import { defineModule } from '@/lib/modules';

export default defineModule({
  key: 'accounts',
  hosting: [
    {
      path: 'account-info',
      title: { id: 'Info Akun', en: 'Account Info' },
      description: { id: 'Lihat paket, pemakaian, dan ganti kata sandi hosting.', en: 'See your package and usage, and change the hosting password.' },
      icon: Info,
      group: 'advanced',
      order: 5,
      keywords: ['paket', 'kuota', 'kata sandi', 'password', 'ftp', 'package', 'usage', 'quota'],
      component: lazy(() => import('./pages/HostingAccount')),
    },
  ],
  admin: [
    {
      path: 'accounts',
      title: { id: 'Daftar Akun', en: 'List Accounts' },
      description: { id: 'Cari, tangguhkan, dan kelola semua akun hosting.', en: 'Search, suspend and manage every hosting account.' },
      icon: Users,
      group: 'accounts',
      order: 10,
      keywords: ['akun', 'hosting', 'account', 'suspend', 'tangguhkan', 'whm', 'domain', 'pelanggan'],
      component: lazy(() => import('./pages/AccountsList')),
    },
    {
      path: 'accounts/new',
      title: { id: 'Buat Akun', en: 'Create Account' },
      description: { id: 'Buat akun hosting baru dengan wizard tiga langkah.', en: 'Create a new hosting account with a three-step wizard.' },
      icon: UserPlus,
      group: 'accounts',
      order: 20,
      keywords: ['baru', 'tambah', 'new', 'add', 'wizard'],
      component: lazy(() => import('./pages/CreateAccount')),
    },
    { path: 'accounts/:id', title: { id: 'Detail Akun', en: 'Account Detail' }, group: 'accounts', nav: false, component: lazy(() => import('./pages/AccountDetail')) },
    {
      path: 'packages',
      title: { id: 'Paket Hosting', en: 'Hosting Packages' },
      description: { id: 'Atur batas dan fitur tiap paket hosting.', en: 'Set the limits and features of each hosting package.' },
      icon: Package,
      group: 'packages',
      order: 10,
      keywords: ['paket', 'plan', 'package', 'fitur', 'feature', 'harga', 'limit'],
      component: lazy(() => import('./pages/PackagesList')),
    },
    { path: 'packages/new', title: { id: 'Buat Paket', en: 'Create Package' }, group: 'packages', nav: false, component: lazy(() => import('./pages/PackageEditor')) },
    { path: 'packages/:id', title: { id: 'Ubah Paket', en: 'Edit Package' }, group: 'packages', nav: false, component: lazy(() => import('./pages/PackageEditor')) },
  ],
});
