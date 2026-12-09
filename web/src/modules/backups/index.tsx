import { lazy } from 'react';
import { CalendarClock, CloudUpload, FileArchive, HardDrive, History, ListChecks, Settings } from 'lucide-react';
import { defineModule } from '@/lib/modules';

export default defineModule({
  key: 'backups',
  hosting: [
    {
      path: 'backups',
      title: { id: 'Cadangan', en: 'Backups' },
      description: { id: 'Buat, unduh, dan pulihkan cadangan website, email, dan database Anda.', en: 'Create, download and restore backups of your website, email and databases.' },
      icon: HardDrive,
      group: 'files',
      order: 40,
      feature: 'backups',
      keywords: ['backup', 'restore', 'pulihkan', 'cadangan', 'unduh', 'download', 'salinan'],
      component: lazy(() => import('./pages/Backups')),
    },
    { path: 'backups/:backupId', title: { id: 'Rincian Cadangan', en: 'Backup Details' }, group: 'files', feature: 'backups', nav: false, component: lazy(() => import('./pages/BackupDetail')) },
  ],
  admin: [
    {
      path: 'backups',
      title: { id: 'Cadangan', en: 'Backups' },
      description: { id: 'Semua cadangan akun, penyimpanan, dan akun terhapus yang bisa dipulihkan.', en: 'All account backups, storage use and restorable deleted accounts.' },
      icon: HardDrive, group: 'backups', order: 10, permission: 'backups.manage',
      keywords: ['backup', 'restore', 'cadangan', 'orphan', 'akun terhapus'],
      component: lazy(() => import('./pages/AdminBackups')),
    },
    {
      path: 'backups/policies',
      title: { id: 'Jadwal Cadangan', en: 'Backup Schedules' },
      description: { id: 'Cadangan otomatis harian, mingguan, atau bulanan.', en: 'Automatic daily, weekly or monthly backups.' },
      icon: CalendarClock, group: 'backups', order: 20, permission: 'backups.manage',
      keywords: ['schedule', 'policy', 'jadwal', 'cron', 'retensi'],
      component: lazy(() => import('./pages/AdminPolicies')),
    },
    {
      path: 'backups/runs',
      title: { id: 'Riwayat Jadwal', en: 'Run History' },
      description: { id: 'Log setiap kali jadwal cadangan berjalan.', en: 'Log of every scheduled backup run.' },
      icon: ListChecks, group: 'backups', order: 30, permission: 'backups.manage',
      keywords: ['runs', 'log', 'riwayat'],
      component: lazy(() => import('./pages/AdminRuns')),
    },
    {
      path: 'backups/restores',
      title: { id: 'Pemulihan', en: 'Restores' },
      description: { id: 'Riwayat pemulihan dan impor, termasuk kata sandi baru.', en: 'Restore and import history, including new passwords.' },
      icon: History, group: 'backups', order: 40, permission: 'backups.manage',
      keywords: ['restore', 'pemulihan', 'kredensial'],
      component: lazy(() => import('./pages/AdminRestores')),
    },
    {
      path: 'backups/destinations',
      title: { id: 'Tujuan Cadangan', en: 'Destinations' },
      description: { id: 'Simpan salinan cadangan di folder lain, SFTP, atau S3.', en: 'Keep backup copies in another folder, SFTP or S3.' },
      icon: CloudUpload, group: 'backups', order: 50, roles: ['super_admin'],
      keywords: ['sftp', 's3', 'wasabi', 'minio', 'remote', 'tujuan'],
      component: lazy(() => import('./pages/AdminDestinations')),
    },
    {
      path: 'backups/import',
      title: { id: 'Impor cPanel', en: 'cPanel Import' },
      description: { id: 'Pindahkan akun dari cPanel lewat file cpmove.', en: 'Move an account from cPanel using a cpmove file.' },
      icon: FileArchive, group: 'backups', order: 60, permission: 'backups.import',
      keywords: ['cpanel', 'cpmove', 'migrasi', 'pindah', 'migration'],
      component: lazy(() => import('./pages/AdminImport')),
    },
    {
      path: 'backups/settings',
      title: { id: 'Pengaturan Cadangan', en: 'Backup Settings' },
      description: { id: 'Aturan umum cadangan: ruang minimum, notifikasi, masa simpan.', en: 'General backup rules: minimum space, notifications, retention.' },
      icon: Settings, group: 'backups', order: 70, roles: ['super_admin'],
      keywords: ['settings', 'pengaturan', 'notifikasi'],
      component: lazy(() => import('./pages/AdminSettings')),
    },
    { path: 'backups/:backupId', title: { id: 'Rincian Cadangan', en: 'Backup Details' }, group: 'backups', permission: 'backups.manage', nav: false, component: lazy(() => import('./pages/AdminBackupDetail')) },
  ],
});
