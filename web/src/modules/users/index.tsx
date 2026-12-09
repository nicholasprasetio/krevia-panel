import { lazy } from 'react';
import { Gauge, ShieldCheck, Store, Users } from 'lucide-react';
import { defineModule } from '@/lib/modules';

export default defineModule({
  key: 'users',
  admin: [
    {
      path: 'customers',
      title: { id: 'Pelanggan', en: 'Customers' },
      description: { id: 'Lihat pemilik akun hosting, kontak dan catatannya, atau masuk sebagai mereka.', en: 'See hosting account owners, their contacts and notes, or log in as them.' },
      icon: Users,
      group: 'users',
      order: 10,
      permission: 'customers.manage',
      keywords: ['pelanggan', 'customer', 'klien', 'client', 'pengguna', 'user', 'login as', 'impersonate', 'masuk sebagai'],
      component: lazy(() => import('./pages/CustomersList')),
    },
    {
      path: 'customers/:id',
      title: { id: 'Detail Pelanggan', en: 'Customer Detail' },
      group: 'users',
      nav: false,
      permission: 'customers.manage',
      component: lazy(() => import('./pages/CustomerDetail')),
    },
    {
      path: 'resellers',
      title: { id: 'Reseller', en: 'Resellers' },
      description: { id: 'Atur mitra penjual hosting: batas sumber daya, hak akses, dan pemakaian.', en: 'Manage hosting resellers: resource limits, permissions and usage.' },
      icon: Store,
      group: 'users',
      order: 20,
      roles: ['super_admin'],
      keywords: ['reseller', 'admin', 'mitra', 'partner', 'batas', 'limit', 'hak akses', 'acl', 'privilege'],
      component: lazy(() => import('./pages/ResellersList')),
    },
    { path: 'resellers/new', title: { id: 'Tambah Reseller', en: 'Add Reseller' }, group: 'users', nav: false, roles: ['super_admin'], component: lazy(() => import('./pages/ResellerCreate')) },
    { path: 'resellers/:id', title: { id: 'Detail Reseller', en: 'Reseller Detail' }, group: 'users', nav: false, roles: ['super_admin'], component: lazy(() => import('./pages/ResellerDetail')) },
    {
      path: 'admins',
      title: { id: 'Administrator', en: 'Administrators' },
      description: { id: 'Kelola super admin yang punya akses penuh ke server.', en: 'Manage super admins who have full access to the server.' },
      icon: ShieldCheck,
      group: 'users',
      order: 30,
      roles: ['super_admin'],
      keywords: ['administrator', 'super admin', 'root', 'staf', 'staff'],
      component: lazy(() => import('./pages/AdminsList')),
    },
    { path: 'admins/:id', title: { id: 'Detail Administrator', en: 'Administrator Detail' }, group: 'users', nav: false, roles: ['super_admin'], component: lazy(() => import('./pages/AdminDetail')) },
    {
      path: 'my-quota',
      title: { id: 'Kuota Saya', en: 'My Quota' },
      description: { id: 'Lihat berapa banyak jatah akun, disk, dan bandwidth Anda yang sudah terpakai.', en: 'See how much of your account, disk and bandwidth allowance is used.' },
      icon: Gauge,
      group: 'users',
      order: 40,
      roles: ['admin'],
      keywords: ['kuota', 'quota', 'batas', 'limit', 'pemakaian', 'usage'],
      component: lazy(() => import('./pages/MyUsage')),
    },
  ],
});
