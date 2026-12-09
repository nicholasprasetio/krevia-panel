import { lazy } from 'react';
import { Activity, BarChart3, Cpu, FileText, Network, OctagonX, Settings2, Trophy, Users } from 'lucide-react';
import { defineModule } from '@/lib/modules';

export default defineModule({
  key: 'metrics',
  hosting: [
    {
      path: 'metrics',
      title: { id: 'Ringkasan Statistik', en: 'Statistics' },
      description: { id: 'Pengunjung, bandwidth, penyimpanan, dan pemakaian resource dalam satu tampilan.', en: 'Visitors, bandwidth, storage and resource use at a glance.' },
      icon: BarChart3, group: 'metrics', order: 10,
      keywords: ['statistik', 'stats', 'disk', 'penyimpanan', 'storage', 'kuota', 'quota', 'awstats', 'goaccess'],
      component: lazy(() => import('./pages/Overview')),
    },
    {
      path: 'metrics/visitors',
      title: { id: 'Pengunjung', en: 'Visitors' },
      description: { id: 'Siapa yang membuka situs Anda dan halaman apa yang dibaca.', en: 'Who visits your site and which pages they read.' },
      icon: Users, group: 'metrics', order: 20, feature: 'visitors',
      keywords: ['visitors', 'traffic', 'lalu lintas', 'halaman', 'referrer', 'browser', '404', 'awstats', 'goaccess', 'unique'],
      component: lazy(() => import('./pages/Visitors')),
    },
    {
      path: 'metrics/bandwidth',
      title: { id: 'Bandwidth', en: 'Bandwidth' },
      description: { id: 'Pemakaian transfer data per hari dan per domain.', en: 'Data transfer per day and per domain.' },
      icon: Network, group: 'metrics', order: 30, feature: 'bandwidth',
      keywords: ['transfer', 'kuota', 'quota', 'data'],
      component: lazy(() => import('./pages/Bandwidth')),
    },
    {
      path: 'metrics/logs',
      title: { id: 'Log Akses & Error', en: 'Access & Error Logs' },
      description: { id: 'Baca log akses dan error, atau unduh log mentah.', en: 'Read access and error logs, or download the raw logs.' },
      icon: FileText, group: 'metrics', order: 40, feature: 'logs',
      keywords: ['log', 'raw access', 'error log', 'unduh', 'download', 'nginx', 'error 500'],
      component: lazy(() => import('./pages/Logs')),
    },
    {
      path: 'metrics/resources',
      title: { id: 'Pemakaian Resource', en: 'Resource Usage' },
      description: { id: 'Grafik CPU, memori, dan I/O akun Anda.', en: 'CPU, memory and I/O charts for your account.' },
      icon: Cpu, group: 'metrics', order: 50, feature: 'resource_usage',
      keywords: ['cpu', 'ram', 'memori', 'memory', 'io', 'proses', 'process', 'lambat', 'slow', 'limit'],
      component: lazy(() => import('./pages/Resources')),
    },
  ],
  admin: [
    {
      path: 'metrics/server',
      title: { id: 'Beban Server', en: 'Server Load' },
      description: { id: 'CPU, load, memori, disk, jaringan, dan layanan server secara langsung.', en: 'Live CPU, load, memory, disks, network and services.' },
      icon: Activity, group: 'metrics', order: 10, roles: ['super_admin'],
      keywords: ['load', 'cpu', 'ram', 'uptime', 'server status', 'service status', 'monitor'],
      component: lazy(() => import('./pages/ServerLoad')),
    },
    {
      path: 'metrics/processes',
      title: { id: 'Manajer Proses', en: 'Process Manager' },
      description: { id: 'Lihat dan hentikan proses yang berjalan di server.', en: 'See and stop processes running on the server.' },
      icon: OctagonX, group: 'metrics', order: 20, roles: ['super_admin'],
      keywords: ['process', 'kill', 'ps', 'top', 'hentikan'],
      component: lazy(() => import('./pages/Processes')),
    },
    {
      path: 'metrics/accounts',
      title: { id: 'Pemakaian Akun', en: 'Account Usage' },
      description: { id: 'Akun dengan pemakaian disk, bandwidth, dan CPU terbesar.', en: 'Accounts with the highest disk, bandwidth and CPU use.' },
      icon: Trophy, group: 'metrics', order: 30, permission: 'metrics.view',
      keywords: ['top', 'bandwidth', 'disk', 'daily process log', 'log proses', 'resource'],
      component: lazy(() => import('./pages/AccountUsage')),
    },
    {
      path: 'metrics/settings',
      title: { id: 'Pengaturan Statistik', en: 'Statistics Settings' },
      description: { id: 'Retensi riwayat, pembacaan log, dan peringatan kuota.', en: 'History retention, log reading and quota warnings.' },
      icon: Settings2, group: 'metrics', order: 40, roles: ['super_admin'],
      keywords: ['retensi', 'retention', 'ingest', 'notifikasi'],
      component: lazy(() => import('./pages/MetricsSettings')),
    },
  ],
});
