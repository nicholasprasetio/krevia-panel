import { lazy } from 'react';
import { Boxes, LayoutGrid, PackageCheck } from 'lucide-react';
import { defineModule } from '@/lib/modules';

export default defineModule({
  key: 'apps',
  hosting: [
    {
      path: 'apps',
      title: { id: 'Pemasang Aplikasi', en: 'App Installer' },
      description: { id: 'Pasang WordPress, toko online, forum dan lainnya dalam beberapa klik.', en: 'Install WordPress, online stores, forums and more in a few clicks.' },
      icon: LayoutGrid,
      group: 'software',
      order: 20,
      feature: 'app_installer',
      keywords: ['wordpress', 'softaculous', 'installer', 'woocommerce', 'joomla', 'drupal', 'prestashop', 'opencart', 'phpbb', 'moodle', 'laravel', 'matomo', 'wiki', 'cms', 'blog', 'toko', 'pasang'],
      component: lazy(() => import('./pages/AppCatalog')),
    },
    {
      path: 'apps/installed',
      title: { id: 'Aplikasi Terpasang', en: 'Installed Apps' },
      description: { id: 'Kelola, perbarui dan masuk ke admin WordPress dan aplikasi lain dengan satu klik.', en: 'Manage, update and sign in to WordPress and other apps in one click.' },
      icon: PackageCheck,
      group: 'software',
      order: 21,
      feature: 'app_installer',
      keywords: ['wordpress manager', 'plugin', 'tema', 'theme', 'staging', 'update', 'login wordpress', 'wp-admin', 'maintenance'],
      component: lazy(() => import('./pages/InstalledApps')),
    },
    { path: 'apps/install/:key', title: { id: 'Pasang Aplikasi', en: 'Install App' }, group: 'software', feature: 'app_installer', nav: false, component: lazy(() => import('./pages/InstallWizard')) },
    { path: 'apps/installs/:installId', title: { id: 'Kelola Aplikasi', en: 'Manage App' }, group: 'software', feature: 'app_installer', nav: false, component: lazy(() => import('./pages/InstallDetail')) },
  ],
  admin: [
    {
      path: 'apps',
      title: { id: 'Instalasi Aplikasi', en: 'App Installations' },
      description: { id: 'Semua WordPress dan aplikasi yang dipasang pelanggan.', en: 'Every WordPress and app your customers installed.' },
      icon: Boxes,
      group: 'software',
      order: 20,
      permission: 'apps.manage',
      keywords: ['wordpress', 'installer', 'softaculous', 'instalasi'],
      component: lazy(() => import('./pages/AdminInstalls')),
    },
    {
      path: 'apps/catalog',
      title: { id: 'Katalog Aplikasi', en: 'App Catalog' },
      description: { id: 'Aktifkan aplikasi, kunci versi, dan atur mirror unduhan.', en: 'Enable apps, pin versions and set download mirrors.' },
      icon: LayoutGrid,
      group: 'software',
      order: 21,
      roles: ['super_admin'],
      keywords: ['katalog', 'mirror', 'versi', 'catalog'],
      component: lazy(() => import('./pages/AdminCatalog')),
    },
  ],
});
