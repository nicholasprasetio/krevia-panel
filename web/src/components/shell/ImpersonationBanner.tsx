import { ArrowLeft, VenetianMask } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { errorMessage } from '@/lib/api';
import { stopImpersonation, useMe } from '@/lib/auth';
import { t } from '@/lib/i18n';

/** Amber bar shown while a staff member is logged in as another user. */
export function ImpersonationBanner() {
  const me = useMe();
  const [busy, setBusy] = useState(false);
  if (!me.impersonator) return null;
  const name = me.user.name || me.user.username;
  const back = async () => {
    setBusy(true);
    try {
      await stopImpersonation();
    } catch (e) {
      toast.error(errorMessage(e));
      setBusy(false);
    }
  };
  return (
    <div role="status" className="relative z-40 flex flex-wrap items-center justify-center gap-x-3 gap-y-1 bg-warning-solid px-4 py-2 text-center text-[13px] font-medium text-[#3b1d00]">
      <VenetianMask className="size-4 shrink-0" aria-hidden />
      <span>
        {t('Anda masuk sebagai', 'You are signed in as')} <b className="font-bold">{name}</b>
        <span className="hidden sm:inline"> ({me.user.username})</span>
      </span>
      <button
        type="button"
        onClick={back}
        disabled={busy}
        className="inline-flex items-center gap-1 rounded-md bg-[#3b1d00]/10 px-2.5 py-1 font-semibold underline-offset-2 transition-colors hover:bg-[#3b1d00]/20 focus-visible:outline-2 focus-visible:outline-[#3b1d00] disabled:opacity-60"
      >
        <ArrowLeft className="size-3.5" aria-hidden />
        {t('Kembali ke akun Anda', 'Back to your account')}
        {me.impersonator.username ? ` (${me.impersonator.username})` : ''}
      </button>
    </div>
  );
}
