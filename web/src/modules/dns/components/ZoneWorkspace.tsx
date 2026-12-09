import { Activity, ListTree, Search, ShieldCheck } from 'lucide-react';
import { useState } from 'react';
import { Badge, Card, CardContent, KeyValueList, Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui';
import { formatRelative } from '@/lib/format';
import { t } from '@/lib/i18n';
import { dnssecLabel, healthLabel, healthTone, useDnsMeta, type DnsZone } from '../api';
import DnssecPanel from './DnssecPanel';
import HealthPanel from './HealthPanel';
import LookupPanel from './LookupPanel';
import ZoneEditor from './ZoneEditor';

/** Summary + tabs (records / health / lookup / DNSSEC) for one zone. Shared by the hosting and admin pages. */
export default function ZoneWorkspace({ zone, base, staff, extra }: { zone: DnsZone; base: string; staff: boolean; extra?: React.ReactNode }) {
  const [tab, setTab] = useState('records');
  const { data: meta } = useDnsMeta(base);
  const ns = zone.nameservers?.length ? zone.nameservers : meta ? [meta.nameservers.ns1, meta.nameservers.ns2] : [];

  return (
    <div className="grid min-w-0 grid-cols-1 gap-6">
      <Card>
        <CardContent>
          <KeyValueList
            columns={2}
            dense
            items={[
              { label: t('Nameserver', 'Nameservers'), value: ns.length ? <span className="inline-flex flex-wrap justify-end gap-x-2">{ns.map((n, i) => <span key={n} className="whitespace-nowrap">{n}{i < ns.length - 1 ? ',' : ''}</span>)}</span> : '—', mono: true, copy: ns.length ? ns.join('\n') : undefined },
              { label: t('IP server', 'Server IP'), value: meta?.server_ip ?? '—', mono: true },
              {
                label: t('Kesehatan', 'Health'),
                value: zone.health ? (
                  <span className="inline-flex flex-wrap items-center gap-2">
                    <Badge tone={healthTone(zone.health.status)} dot>
                      {healthLabel(zone.health.status)}
                    </Badge>
                    {zone.health.checked_at && <span className="text-xs text-fg-subtle">{formatRelative(zone.health.checked_at)}</span>}
                  </span>
                ) : (
                  t('Belum dicek', 'Not checked yet')
                ),
              },
              { label: 'DNSSEC', value: dnssecLabel(zone.dnssec?.state) },
              { label: t('Jumlah record', 'Records'), value: String(zone.records?.total ?? zone.record_count ?? 0) },
              { label: 'Serial', value: String(zone.serial), mono: true },
            ]}
          />
        </CardContent>
      </Card>
      {extra}
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="records" icon={ListTree}>
            {t('Record', 'Records')}
          </TabsTrigger>
          <TabsTrigger value="health" icon={Activity}>
            {t('Kesehatan', 'Health')}
          </TabsTrigger>
          <TabsTrigger value="lookup" icon={Search}>
            {t('Cek DNS', 'Lookup')}
          </TabsTrigger>
          <TabsTrigger value="dnssec" icon={ShieldCheck}>
            DNSSEC
          </TabsTrigger>
        </TabsList>
        <TabsContent value="records" className="pt-6">
          <ZoneEditor zone={zone} base={base} staff={staff} />
        </TabsContent>
        <TabsContent value="health" className="pt-6">
          {tab === 'health' && <HealthPanel zone={zone} base={base} />}
        </TabsContent>
        <TabsContent value="lookup" className="pt-6">
          {tab === 'lookup' && <LookupPanel base={base} defaultName={zone.name} staff={staff} />}
        </TabsContent>
        <TabsContent value="dnssec" className="pt-6">
          {tab === 'dnssec' && <DnssecPanel zone={zone} base={base} staff={staff} />}
        </TabsContent>
      </Tabs>
    </div>
  );
}

