import { ArrowLeft, Compass } from 'lucide-react';
import { useNavigate } from 'react-router';
import { BrandLogo, Button } from '@/components/ui';
import { t } from '@/lib/i18n';

/** 404 — inside the shell, or full-screen (`standalone`) for unknown top-level URLs. */
export default function NotFound({ standalone }: { standalone?: boolean }) {
  const navigate = useNavigate();
  const body = (
    <div className="mx-auto max-w-md py-16 text-center">
      <div className="mx-auto mb-5 grid size-14 place-items-center rounded-2xl bg-primary-soft text-primary-text">
        <Compass className="size-7" aria-hidden />
      </div>
      <p className="text-sm font-semibold tracking-wider text-primary-text uppercase">404</p>
      <h1 className="mt-1 text-2xl font-bold tracking-tight text-fg">{t('Halaman tidak ditemukan', 'Page not found')}</h1>
      <p className="mt-2 text-[15px] text-fg-muted">
        {t('Alamat ini tidak ada atau fiturnya belum tersedia di panel Anda. Periksa kembali tautannya, atau kembali ke beranda.', 'This address does not exist or the feature is not available on your panel yet. Check the link, or head back home.')}
      </p>
      <div className="mt-6 flex justify-center gap-2">
        <Button variant="outline" icon={ArrowLeft} onClick={() => navigate(-1)}>
          {t('Kembali', 'Go back')}
        </Button>
        <Button to="/">{t('Ke beranda', 'Go home')}</Button>
      </div>
    </div>
  );
  if (!standalone) return body;
  return (
    <div className="grid min-h-dvh place-items-center bg-canvas px-4">
      <div>
        <div className="mb-4 flex justify-center">
          <BrandLogo />
        </div>
        {body}
      </div>
    </div>
  );
}
