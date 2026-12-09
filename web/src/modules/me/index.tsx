import { lazy } from 'react';
import { Bell, BellRing, Code, History, ShieldCheck, Smartphone, UserRound } from 'lucide-react';
import { defineModule } from '@/lib/modules';

export default defineModule({
  key: 'me',
  account: [
    {
      path: 'profile',
      title: { id: 'Profil', en: 'Profile' },
      description: { id: 'Nama, kontak, bahasa, dan tema akun Anda.', en: 'Your name, contact, language and theme.' },
      icon: UserRound, group: 'profile', order: 10,
      keywords: ['akun', 'nama', 'email', 'telepon', 'bahasa', 'tema', 'account', 'language', 'theme', 'phone'],
      component: lazy(() => import('./pages/Profile')),
    },
    {
      path: 'security',
      title: { id: 'Kata sandi & 2FA', en: 'Password & 2FA' },
      description: { id: 'Kata sandi dan verifikasi dua langkah (2FA).', en: 'Password and two-factor authentication (2FA).' },
      icon: ShieldCheck, group: 'security', order: 10,
      keywords: ['kata sandi', 'password', '2fa', 'otp', 'totp', 'autentikator', 'recovery'],
      component: lazy(() => import('./pages/Security')),
    },
    {
      path: 'sessions',
      title: { id: 'Perangkat & sesi', en: 'Devices & sessions' },
      description: { id: 'Perangkat yang sedang login; keluarkan yang tidak dikenal.', en: 'Signed-in devices; sign out unknown ones.' },
      icon: Smartphone, group: 'security', order: 20,
      keywords: ['sesi', 'session', 'perangkat', 'device', 'logout'],
      component: lazy(() => import('./pages/Sessions')),
    },
    {
      path: 'login-history',
      title: { id: 'Riwayat login', en: 'Sign-in history' },
      description: { id: 'Percobaan login dan aktivitas akun.', en: 'Sign-in attempts and account activity.' },
      icon: History, group: 'security', order: 30,
      keywords: ['login', 'riwayat', 'history', 'aktivitas', 'activity', 'audit'],
      component: lazy(() => import('./pages/LoginHistory')),
    },
    {
      path: 'api-tokens',
      title: { id: 'Token API', en: 'API tokens' },
      description: { id: 'Akses panel dari skrip dan aplikasi lain.', en: 'Access the panel from scripts and other apps.' },
      icon: Code, group: 'developer', order: 10,
      keywords: ['api', 'token', 'bearer', 'key', 'kunci', 'otomatisasi', 'automation'],
      component: lazy(() => import('./pages/ApiTokens')),
    },
    {
      path: 'notifications',
      title: { id: 'Notifikasi', en: 'Notifications' },
      description: { id: 'Kabar terbaru tentang akun Anda.', en: 'Latest news about your account.' },
      icon: Bell, group: 'notifications', order: 10,
      keywords: ['notifikasi', 'pemberitahuan', 'notification', 'inbox'],
      component: lazy(() => import('./pages/Notifications')),
    },
    {
      path: 'notification-settings',
      title: { id: 'Preferensi notifikasi', en: 'Notification preferences' },
      description: { id: 'Pilih kabar yang juga dikirim lewat email.', en: 'Choose which updates are also emailed.' },
      icon: BellRing, group: 'notifications', order: 20,
      keywords: ['email', 'preferensi', 'preferences', 'notifikasi'],
      component: lazy(() => import('./pages/NotificationSettings')),
    },
  ],
});
