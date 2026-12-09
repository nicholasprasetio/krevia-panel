import { FileUp } from 'lucide-react';
import { useRef } from 'react';
import { Button, FormField, Textarea } from '@/components/ui';
import { t } from '@/lib/i18n';

/** Textarea for PEM text with a "load from file" helper. */
export function PemField({
  label,
  hint,
  value,
  onChange,
  error,
  required,
  optional,
  placeholder,
  rows = 6,
}: {
  label: string;
  hint?: string;
  value: string;
  onChange: (v: string) => void;
  error?: any;
  required?: boolean;
  optional?: boolean;
  placeholder?: string;
  rows?: number;
}) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <FormField label={label} hint={hint} error={error} required={required} optional={optional}
      labelAside={
        <>
          <input
            ref={input}
            type="file"
            accept=".pem,.crt,.cer,.key,.txt,.ca-bundle"
            className="sr-only"
            tabIndex={-1}
            aria-hidden
            onChange={async (e) => {
              const f = e.target.files?.[0];
              if (f) onChange(await f.text());
              e.target.value = '';
            }}
          />
          <Button type="button" size="xs" variant="ghost" icon={FileUp} onClick={() => input.current?.click()}>{t('Muat dari file', 'Load from file')}</Button>
        </>
      }
    >
      <Textarea mono rows={rows} spellCheck={false} placeholder={placeholder ?? '-----BEGIN CERTIFICATE-----'} value={value} onChange={(e) => onChange(e.target.value)} />
    </FormField>
  );
}
