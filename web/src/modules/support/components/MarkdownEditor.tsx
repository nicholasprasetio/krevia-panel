import { useState } from 'react';
import { Tabs, TabsContent, TabsList, TabsTrigger, Textarea } from '@/components/ui';
import { t } from '@/lib/i18n';
import { Markdown } from './Markdown';

/** Textarea with a "Pratinjau" tab that renders the markdown exactly like readers will see it. */
export function MarkdownEditor({ value, onChange, rows = 10, id, placeholder, invalid }: {
  value: string; onChange: (v: string) => void; rows?: number; id?: string; placeholder?: string; invalid?: boolean;
}) {
  const [tab, setTab] = useState('write');
  return (
    <Tabs value={tab} onValueChange={setTab}>
      <TabsList variant="pills">
        <TabsTrigger value="write">{t('Tulis', 'Write')}</TabsTrigger>
        <TabsTrigger value="preview">{t('Pratinjau', 'Preview')}</TabsTrigger>
      </TabsList>
      <TabsContent value="write" className="pt-3">
        <Textarea id={id} rows={rows} value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} aria-invalid={invalid || undefined} />
      </TabsContent>
      <TabsContent value="preview" className="pt-3">
        <div className="min-h-24 rounded-lg border border-line bg-surface-2 p-4">
          {value.trim() ? <Markdown source={value} /> : <p className="text-sm text-fg-muted">{t('Belum ada isi untuk dipratinjau.', 'Nothing to preview yet.')}</p>}
        </div>
      </TabsContent>
    </Tabs>
  );
}
