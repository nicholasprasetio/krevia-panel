import { QueryClientProvider } from '@tanstack/react-query';
import { useEffect, type ReactNode } from 'react';
import { Toaster } from 'sonner';
import { ConfirmHost, TooltipProvider } from '@/components/ui';
import { useMeta } from '@/lib/auth';
import { hasStoredLocale, LocaleProvider, setLocale } from '@/lib/i18n';
import { queryClient } from '@/lib/query';
import { useTheme } from '@/lib/theme';

/** Applies panel branding: default language, favicon, document title. */
function BrandingEffects() {
  const meta = useMeta().data;
  useEffect(() => {
    if (!meta) return;
    const b = meta.branding;
    if (!hasStoredLocale() && (b.default_locale === 'id' || b.default_locale === 'en')) setLocale(b.default_locale, { persist: false });
    if (b.favicon_url) {
      const link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
      if (link) link.href = b.favicon_url;
    }
  }, [meta]);
  return null;
}

function ThemedToaster() {
  const { resolved } = useTheme();
  return (
    <Toaster
      theme={resolved}
      position="top-right"
      richColors
      closeButton
      offset={16}
      toastOptions={{ style: { fontFamily: 'var(--font-sans)', borderRadius: '10px' } }}
    />
  );
}

export function Providers({ children }: { children: ReactNode }) {
  return (
    <QueryClientProvider client={queryClient}>
      <LocaleProvider>
        <TooltipProvider delayDuration={300}>
          <BrandingEffects />
          {children}
          <ConfirmHost />
          <ThemedToaster />
        </TooltipProvider>
      </LocaleProvider>
    </QueryClientProvider>
  );
}
