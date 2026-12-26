import { lazy } from 'react';
import { Wrench } from 'lucide-react';
import { defineModule } from '@/lib/modules';

const page = {
  path: 'nicholai',
  title: { id: 'NicholAI Tools', en: 'NicholAI Tools' },
  description: { id: 'Alat NicholAI untuk cek domain, DNS, email, SSL, dan keamanan website.', en: 'NicholAI tools to check domains, DNS, email, SSL and website security.' },
  icon: Wrench,
  group: 'support',
  order: 5,
  nav: false,
  keywords: ['nicholai', 'dns', 'ssl', 'domain health', 'whois', 'spf', 'dkim', 'dmarc', 'tools', 'alat'],
  component: lazy(() => import('./pages/NicholaiTools')),
};

export default defineModule({
  key: 'nicholai',
  hosting: [page],
  admin: [page],
  account: [{ ...page, group: 'support' }],
});
