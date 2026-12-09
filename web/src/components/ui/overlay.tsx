import { Dialog as RDialog, DropdownMenu as RMenu, Popover as RPopover, Tooltip as RTooltip } from 'radix-ui';
import { Check, Ellipsis, TriangleAlert, X, type LucideIcon } from 'lucide-react';
import { cloneElement, isValidElement, useState, useSyncExternalStore, type FormEvent, type ReactElement, type ReactNode } from 'react';
import { Link } from 'react-router';
import { t, tm, type Text } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { rs, rt, type Content } from './text';

// ------------------------------------------------------------------ Tooltip
export interface TooltipProps {
  content: Content;
  children: ReactElement;
  side?: 'top' | 'right' | 'bottom' | 'left';
  align?: 'start' | 'center' | 'end';
  delay?: number;
  /** Disable the tooltip (render children only). */
  disabled?: boolean;
}

/** <Tooltip content="Salin"><button…/></Tooltip> (needs TooltipProvider at the root — already in the app). */
export function Tooltip({ content, children, side = 'top', align = 'center', delay, disabled }: TooltipProps) {
  if (disabled || content == null || content === '') return children;
  return (
    <RTooltip.Root delayDuration={delay}>
      <RTooltip.Trigger asChild>{children}</RTooltip.Trigger>
      <RTooltip.Portal>
        <RTooltip.Content
          side={side}
          align={align}
          sideOffset={6}
          collisionPadding={8}
          className="z-[70] max-w-xs animate-pop-in rounded-md bg-[#0f1b2d] px-2.5 py-1.5 text-xs font-medium leading-snug text-white shadow-lg dark:bg-[#e6ecf5] dark:text-[#0f1828]"
        >
          {rt(content)}
        </RTooltip.Content>
      </RTooltip.Portal>
    </RTooltip.Root>
  );
}

export const TooltipProvider = RTooltip.Provider;

// ------------------------------------------------------------------ Popover
export const Popover = RPopover.Root;
export const PopoverTrigger = RPopover.Trigger;
export const PopoverClose = RPopover.Close;
export function PopoverContent({ className, children, align = 'center', side, sideOffset = 8, ...rest }: RPopover.PopoverContentProps) {
  return (
    <RPopover.Portal>
      <RPopover.Content
        align={align}
        side={side}
        sideOffset={sideOffset}
        collisionPadding={8}
        className={cn('z-[60] w-72 animate-pop-in rounded-lg border border-line bg-surface p-4 text-fg shadow-lg outline-none', className)}
        {...rest}
      >
        {children}
      </RPopover.Content>
    </RPopover.Portal>
  );
}

// ------------------------------------------------------------------ DropdownMenu
export const DropdownMenu = RMenu.Root;
export const DropdownMenuTrigger = RMenu.Trigger;
export const DropdownMenuGroup = RMenu.Group;

export function DropdownMenuContent({ className, align = 'end', sideOffset = 6, ...rest }: RMenu.DropdownMenuContentProps) {
  return (
    <RMenu.Portal>
      <RMenu.Content
        align={align}
        sideOffset={sideOffset}
        collisionPadding={8}
        className={cn('z-[60] min-w-48 animate-pop-in rounded-lg border border-line bg-surface p-1 text-fg shadow-lg outline-none', className)}
        {...rest}
      />
    </RMenu.Portal>
  );
}

const itemCls =
  'relative flex cursor-pointer select-none items-center gap-2.5 rounded-md px-2.5 py-2 text-sm outline-none transition-colors ' +
  'data-[highlighted]:bg-surface-3 data-[disabled]:pointer-events-none data-[disabled]:opacity-50 [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-fg-subtle';

export interface DropdownMenuItemProps extends RMenu.DropdownMenuItemProps {
  icon?: LucideIcon;
  danger?: boolean;
  shortcut?: string;
}
export function DropdownMenuItem({ className, icon: Icon, danger, shortcut, children, asChild, ...rest }: DropdownMenuItemProps) {
  const cls = cn(itemCls, danger && 'text-danger data-[highlighted]:bg-danger-soft [&_svg]:text-danger', className);
  const inner = (label: ReactNode) => (
    <>
      {Icon && <Icon aria-hidden />}
      <span className="flex-1 truncate">{label}</span>
      {shortcut && <span className="ml-4 text-xs text-fg-subtle">{shortcut}</span>}
    </>
  );
  // asChild (e.g. a <Link>): Radix Slot needs exactly one child, so the icon/label/shortcut go INSIDE that child.
  if (asChild && isValidElement<{ children?: ReactNode }>(children)) {
    return (
      <RMenu.Item asChild className={cls} {...rest}>
        {cloneElement(children, undefined, inner(children.props.children))}
      </RMenu.Item>
    );
  }
  return (
    <RMenu.Item className={cls} {...rest}>
      {inner(children)}
    </RMenu.Item>
  );
}

export function DropdownMenuCheckboxItem({ className, children, ...rest }: RMenu.DropdownMenuCheckboxItemProps) {
  return (
    <RMenu.CheckboxItem className={cn(itemCls, 'pl-8', className)} {...rest}>
      <span className="absolute left-2.5 grid size-4 place-items-center">
        <RMenu.ItemIndicator>
          <Check className="text-primary!" />
        </RMenu.ItemIndicator>
      </span>
      {children}
    </RMenu.CheckboxItem>
  );
}

export function DropdownMenuLabel({ className, ...rest }: RMenu.DropdownMenuLabelProps) {
  return <RMenu.Label className={cn('px-2.5 pb-1 pt-2 text-xs font-semibold uppercase tracking-wide text-fg-subtle', className)} {...rest} />;
}

export function DropdownMenuSeparator({ className, ...rest }: RMenu.DropdownMenuSeparatorProps) {
  return <RMenu.Separator className={cn('-mx-1 my-1 h-px bg-line', className)} {...rest} />;
}

/** Item definition for ActionMenu / DataTable row actions. */
export interface ActionItem {
  label: Text;
  icon?: LucideIcon;
  onSelect?: () => void;
  /** Navigate instead of onSelect. */
  to?: string;
  danger?: boolean;
  disabled?: boolean;
  /** Hide the item entirely. */
  hidden?: boolean;
  /** Render a separator before this item. */
  separator?: boolean;
}

/** "⋯" menu from a list of actions: <ActionMenu items={[{ label: 'Hapus', icon: Trash2, danger: true, onSelect }]} /> */
export function ActionMenu({ items, label, trigger, align = 'end' }: { items: ActionItem[]; label?: string; trigger?: ReactElement; align?: 'start' | 'end' }) {
  const visible = items.filter((i) => !i.hidden);
  if (!visible.length) return null;
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        {trigger ?? (
          <button
            type="button"
            onClick={(e) => e.stopPropagation()}
            className="kp-focus grid size-8 place-items-center rounded-md text-fg-subtle transition-colors hover:bg-surface-3 hover:text-fg data-[state=open]:bg-surface-3 data-[state=open]:text-fg"
            aria-label={label ?? t('Tindakan', 'Actions')}
          >
            <Ellipsis className="size-[18px]" />
          </button>
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent align={align} onClick={(e) => e.stopPropagation()}>
        {visible.map((item, i) => (
          <div key={i} className="contents">
            {item.separator && i > 0 && <DropdownMenuSeparator />}
            {item.to ? (
              <DropdownMenuItem asChild icon={item.icon} danger={item.danger} disabled={item.disabled}>
                <Link to={item.to}>{tm(item.label)}</Link>
              </DropdownMenuItem>
            ) : (
              <DropdownMenuItem icon={item.icon} danger={item.danger} disabled={item.disabled} onSelect={() => item.onSelect?.()}>
                {tm(item.label)}
              </DropdownMenuItem>
            )}
          </div>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

// ------------------------------------------------------------------ Dialog
export type DialogSize = 'sm' | 'md' | 'lg' | 'xl' | '2xl';
const dialogSizes: Record<DialogSize, string> = { sm: 'sm:max-w-sm', md: 'sm:max-w-lg', lg: 'sm:max-w-2xl', xl: 'sm:max-w-4xl', '2xl': 'sm:max-w-6xl' };

export interface DialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: Content;
  description?: Content;
  /** Icon shown in a soft circle next to the title. */
  icon?: LucideIcon;
  tone?: 'default' | 'danger' | 'warning';
  size?: DialogSize;
  footer?: ReactNode;
  children?: ReactNode;
  /** Prevent closing on outside click / Escape (e.g. while submitting). */
  dismissable?: boolean;
  className?: string;
  /** Element that opens the dialog (optional, for uncontrolled triggers). */
  trigger?: ReactElement;
}

/**
 * Modal dialog. Body scrolls; header & footer stay visible. On phones it becomes a bottom sheet.
 * <Dialog open={open} onOpenChange={setOpen} title="Detail" footer={<Button onClick={…}>OK</Button>}>…</Dialog>
 */
export function Dialog({ open, onOpenChange, title, description, icon: Icon, tone = 'default', size = 'md', footer, children, dismissable = true, className, trigger }: DialogProps) {
  return (
    <RDialog.Root open={open} onOpenChange={(o) => (dismissable || o ? onOpenChange(o) : undefined)}>
      {trigger && <RDialog.Trigger asChild>{trigger}</RDialog.Trigger>}
      <RDialog.Portal>
        <RDialog.Overlay className="fixed inset-0 z-50 bg-overlay backdrop-blur-[2px] data-[state=closed]:animate-fade-out data-[state=open]:animate-fade-in" />
        <RDialog.Content
          onPointerDownOutside={(e) => !dismissable && e.preventDefault()}
          onEscapeKeyDown={(e) => !dismissable && e.preventDefault()}
          className={cn(
            'fixed inset-x-0 bottom-0 z-50 flex max-h-[92dvh] w-full flex-col rounded-t-2xl border border-line bg-surface text-fg shadow-xl outline-none',
            'sm:inset-x-auto sm:bottom-auto sm:left-1/2 sm:top-[8vh] sm:max-h-[84vh] sm:-translate-x-1/2 sm:rounded-xl',
            'data-[state=closed]:animate-scale-out data-[state=open]:animate-scale-in',
            dialogSizes[size],
            className,
          )}
        >
          <div className="flex items-start gap-3.5 px-5 pb-1 pt-5 sm:px-6">
            {Icon && (
              <span
                className={cn(
                  'grid size-10 shrink-0 place-items-center rounded-full',
                  tone === 'danger' ? 'bg-danger-soft text-danger' : tone === 'warning' ? 'bg-warning-soft text-warning' : 'bg-primary-soft text-primary-text',
                )}
              >
                <Icon className="size-5" aria-hidden />
              </span>
            )}
            <div className="min-w-0 flex-1 pt-0.5">
              <RDialog.Title className="text-[17px] font-bold leading-snug tracking-tight text-fg">{rt(title)}</RDialog.Title>
              {description ? (
                <RDialog.Description className="mt-1 text-sm text-fg-muted">{rt(description)}</RDialog.Description>
              ) : (
                <RDialog.Description className="sr-only">{rs(title)}</RDialog.Description>
              )}
            </div>
            {dismissable && (
              <RDialog.Close className="kp-focus -mr-1.5 -mt-1 grid size-8 shrink-0 place-items-center rounded-md text-fg-subtle hover:bg-surface-3 hover:text-fg" aria-label={t('Tutup', 'Close')}>
                <X className="size-[18px]" />
              </RDialog.Close>
            )}
          </div>
          {children !== undefined && children !== null && <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4 sm:px-6">{children}</div>}
          {footer && <div className="flex flex-col-reverse gap-2 border-t border-line bg-surface-2/60 px-5 py-3.5 sm:flex-row sm:justify-end sm:rounded-b-xl sm:px-6">{footer}</div>}
        </RDialog.Content>
      </RDialog.Portal>
    </RDialog.Root>
  );
}
/** Alias: Modal = Dialog. */
export const Modal = Dialog;

// ------------------------------------------------------------------ FormDialog
export interface FormDialogProps extends Omit<DialogProps, 'footer'> {
  onSubmit: (e: FormEvent<HTMLFormElement>) => void | Promise<unknown>;
  submitting?: boolean;
  submitLabel?: Text;
  cancelLabel?: Text;
  submitDisabled?: boolean;
  danger?: boolean;
  /** Extra element at the left of the footer. */
  footerStart?: ReactNode;
}

/**
 * Dialog wrapping a <form>: Enter submits, footer has Batal + submit.
 * <FormDialog open={open} onOpenChange={setOpen} title="Buat akun email" submitLabel="Buat" submitting={form.submitting}
 *   onSubmit={form.handleSubmit(async (v) => { await create.mutateAsync(v); setOpen(false); })}>…fields…</FormDialog>
 */
export function FormDialog({ onSubmit, submitting, submitLabel, cancelLabel, submitDisabled, danger, footerStart, children, onOpenChange, ...rest }: FormDialogProps) {
  const formId = `fd-${Math.random().toString(36).slice(2, 9)}`;
  const [id] = useState(formId);
  return (
    <Dialog
      {...rest}
      onOpenChange={onOpenChange}
      dismissable={!submitting}
      footer={
        <>
          {footerStart && <div className="mr-auto flex items-center">{footerStart}</div>}
          <button
            type="button"
            onClick={() => onOpenChange(false)}
            disabled={submitting}
            className="kp-focus inline-flex h-9 items-center justify-center rounded-md border border-line-strong bg-surface px-3.5 text-sm font-semibold text-fg shadow-xs hover:bg-surface-2 disabled:opacity-55"
          >
            {tm(cancelLabel ?? { id: 'Batal', en: 'Cancel' })}
          </button>
          <button
            type="submit"
            form={id}
            disabled={submitting || submitDisabled}
            className={cn(
              'kp-focus inline-flex h-9 items-center justify-center gap-2 rounded-md px-4 text-sm font-semibold text-white shadow-xs disabled:opacity-55',
              danger ? 'bg-danger-solid hover:bg-danger-hover' : 'bg-primary hover:bg-primary-hover',
            )}
          >
            {submitting && <span className="size-4 animate-spin rounded-full border-2 border-white/40 border-t-white" aria-hidden />}
            {tm(submitLabel ?? { id: 'Simpan', en: 'Save' })}
          </button>
        </>
      }
    >
      <form
        id={id}
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void onSubmit(e);
        }}
        className="grid grid-cols-[minmax(0,1fr)] gap-4"
      >
        {children}
        <button type="submit" hidden aria-hidden tabIndex={-1} />
      </form>
    </Dialog>
  );
}

// ------------------------------------------------------------------ Sheet / Drawer
export interface SheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title?: Content;
  description?: Content;
  side?: 'right' | 'left';
  size?: 'sm' | 'md' | 'lg' | 'xl';
  footer?: ReactNode;
  children?: ReactNode;
  className?: string;
  /** Hide the default header (render your own). */
  bare?: boolean;
}
const sheetSizes = { sm: 'sm:max-w-sm', md: 'sm:max-w-md', lg: 'sm:max-w-xl', xl: 'sm:max-w-3xl' };

/** Side panel for details / secondary forms: <Sheet open onOpenChange title="Detail log">…</Sheet> */
export function Sheet({ open, onOpenChange, title, description, side = 'right', size = 'md', footer, children, className, bare }: SheetProps) {
  return (
    <RDialog.Root open={open} onOpenChange={onOpenChange}>
      <RDialog.Portal>
        <RDialog.Overlay className="fixed inset-0 z-50 bg-overlay data-[state=closed]:animate-fade-out data-[state=open]:animate-fade-in" />
        <RDialog.Content
          className={cn(
            'fixed inset-y-0 z-50 flex w-full flex-col bg-surface text-fg shadow-xl outline-none',
            side === 'right'
              ? 'right-0 border-l border-line data-[state=closed]:animate-slide-out-right data-[state=open]:animate-slide-in-right'
              : 'left-0 border-r border-line data-[state=closed]:animate-slide-out-left data-[state=open]:animate-slide-in-left',
            bare ? 'max-w-[86vw] sm:max-w-xs' : sheetSizes[size],
            className,
          )}
        >
          {bare ? (
            <>
              <RDialog.Title className="sr-only">{rs(title) || t('Panel', 'Panel')}</RDialog.Title>
              <RDialog.Description className="sr-only">{rs(description) || rs(title)}</RDialog.Description>
              {children}
            </>
          ) : (
            <>
              <div className="flex items-start gap-3 border-b border-line px-5 py-4">
                <div className="min-w-0 flex-1">
                  <RDialog.Title className="text-base font-bold text-fg">{rt(title)}</RDialog.Title>
                  {description ? <RDialog.Description className="mt-0.5 text-sm text-fg-muted">{rt(description)}</RDialog.Description> : <RDialog.Description className="sr-only">{rs(title)}</RDialog.Description>}
                </div>
                <RDialog.Close className="kp-focus grid size-8 place-items-center rounded-md text-fg-subtle hover:bg-surface-3 hover:text-fg" aria-label={t('Tutup', 'Close')}>
                  <X className="size-[18px]" />
                </RDialog.Close>
              </div>
              <div className="min-h-0 flex-1 overflow-y-auto px-5 py-5">{children}</div>
              {footer && <div className="flex justify-end gap-2 border-t border-line bg-surface-2/60 px-5 py-3.5">{footer}</div>}
            </>
          )}
        </RDialog.Content>
      </RDialog.Portal>
    </RDialog.Root>
  );
}
export const Drawer = Sheet;

// ------------------------------------------------------------------ confirm()
export interface ConfirmOptions {
  title: Content;
  description?: Content;
  confirmLabel?: Text;
  cancelLabel?: Text;
  /** Red confirm button + warning icon. */
  danger?: boolean;
  icon?: LucideIcon;
  /** The user must type this exact text to enable the confirm button (for destructive actions). */
  typeToConfirm?: string;
  /** Run the action inside the dialog (spinner on the button; the dialog stays open if it throws). */
  onConfirm?: () => unknown | Promise<unknown>;
}

interface ConfirmState extends ConfirmOptions {
  resolve: (v: boolean) => void;
}
let confirmState: ConfirmState | null = null;
const confirmListeners = new Set<() => void>();
function setConfirm(s: ConfirmState | null) {
  confirmState = s;
  confirmListeners.forEach((l) => l());
}

/**
 * Imperative confirmation. Resolves true when confirmed.
 *   if (await confirm({ title: 'Hapus akun email?', description: 'Semua email ikut terhapus.', danger: true, confirmLabel: 'Hapus' })) …
 *   await confirm({ title: …, danger: true, typeToConfirm: account.username, onConfirm: () => del.mutateAsync(id) });
 */
export function confirm(opts: ConfirmOptions): Promise<boolean> {
  return new Promise((resolve) => {
    confirmState?.resolve(false);
    setConfirm({ ...opts, resolve });
  });
}

/** Mounted once at the app root (already done in app/providers). */
export function ConfirmHost() {
  const state = useSyncExternalStore(
    (cb) => {
      confirmListeners.add(cb);
      return () => confirmListeners.delete(cb);
    },
    () => confirmState,
  );
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const close = (v: boolean) => {
    if (busy) return;
    state?.resolve(v);
    setConfirm(null);
    setTyped('');
  };
  const ok = async () => {
    if (!state) return;
    if (state.onConfirm) {
      setBusy(true);
      try {
        await state.onConfirm();
      } catch {
        setBusy(false);
        return;
      }
      setBusy(false);
    }
    state.resolve(true);
    setConfirm(null);
    setTyped('');
  };
  const locked = !!state?.typeToConfirm && typed.trim() !== state.typeToConfirm;
  const Icon = state?.icon ?? (state?.danger ? TriangleAlert : undefined);
  return (
    <Dialog
      open={!!state}
      onOpenChange={(o) => !o && close(false)}
      title={state?.title ?? ''}
      description={state?.description}
      icon={Icon}
      tone={state?.danger ? 'danger' : 'default'}
      size="sm"
      dismissable={!busy}
      footer={
        <>
          <button
            type="button"
            onClick={() => close(false)}
            disabled={busy}
            className="kp-focus inline-flex h-9 items-center justify-center rounded-md border border-line-strong bg-surface px-3.5 text-sm font-semibold text-fg shadow-xs hover:bg-surface-2 disabled:opacity-55"
          >
            {tm(state?.cancelLabel ?? { id: 'Batal', en: 'Cancel' })}
          </button>
          <button
            type="button"
            onClick={ok}
            disabled={locked || busy}
            autoFocus={!state?.typeToConfirm}
            className={cn(
              'kp-focus inline-flex h-9 items-center justify-center gap-2 rounded-md px-4 text-sm font-semibold text-white shadow-xs disabled:opacity-55',
              state?.danger ? 'bg-danger-solid hover:bg-danger-hover' : 'bg-primary hover:bg-primary-hover',
            )}
          >
            {busy && <span className="size-4 animate-spin rounded-full border-2 border-white/40 border-t-white" aria-hidden />}
            {tm(state?.confirmLabel ?? (state?.danger ? { id: 'Ya, hapus', en: 'Yes, delete' } : { id: 'Lanjutkan', en: 'Continue' }))}
          </button>
        </>
      }
    >
      {state?.typeToConfirm ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!locked) void ok();
          }}
          className="grid gap-2"
        >
          <label htmlFor="kp-confirm-type" className="text-sm text-fg-muted">
            {t('Ketik', 'Type')} <code className="rounded bg-surface-3 px-1.5 py-0.5 font-mono text-[13px] font-semibold text-fg">{state.typeToConfirm}</code>{' '}
            {t('untuk melanjutkan.', 'to continue.')}
          </label>
          <input
            id="kp-confirm-type"
            autoFocus
            autoComplete="off"
            spellCheck={false}
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            className="kp-field h-9 px-3 font-mono text-sm"
          />
        </form>
      ) : null}
    </Dialog>
  );
}
