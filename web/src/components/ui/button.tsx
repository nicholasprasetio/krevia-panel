import { LoaderCircle, type LucideIcon } from 'lucide-react';
import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { Link } from 'react-router';
import { cn } from '@/lib/utils';
import { Tooltip } from './overlay';

export type ButtonVariant = 'primary' | 'secondary' | 'outline' | 'ghost' | 'danger' | 'danger-outline' | 'link';
export type ButtonSize = 'xs' | 'sm' | 'md' | 'lg';

const base =
  'kp-focus relative inline-flex shrink-0 select-none items-center justify-center gap-2 whitespace-nowrap rounded-md font-semibold ' +
  'transition-[background-color,border-color,color,box-shadow] duration-150 ' +
  'disabled:pointer-events-none disabled:opacity-55 aria-disabled:pointer-events-none aria-disabled:opacity-55';

export const buttonVariants: Record<ButtonVariant, string> = {
  primary: 'bg-primary text-primary-fg shadow-xs hover:bg-primary-hover',
  secondary: 'bg-surface-3 text-fg hover:bg-line',
  outline: 'border border-line-strong bg-surface text-fg shadow-xs hover:bg-surface-2 hover:border-fg-subtle/50',
  ghost: 'text-fg-muted hover:bg-surface-3/70 hover:text-fg',
  danger: 'bg-danger-solid text-white shadow-xs hover:bg-danger-hover',
  'danger-outline': 'border border-danger-solid/40 bg-surface text-danger shadow-xs hover:bg-danger-soft',
  link: 'h-auto! px-0! text-primary-text underline-offset-4 hover:underline',
};

export const buttonSizes: Record<ButtonSize, string> = {
  xs: 'h-7 px-2.5 text-xs gap-1.5 [&_svg]:size-3.5',
  sm: 'h-8 px-3 text-[13px] [&_svg]:size-4',
  md: 'h-9 px-3.5 text-sm [&_svg]:size-4',
  lg: 'h-11 px-5 text-[15px] [&_svg]:size-[18px]',
};

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** Shows a spinner and disables the button. */
  loading?: boolean;
  /** Lucide icon shown before the label. */
  icon?: LucideIcon;
  /** Lucide icon shown after the label. */
  iconRight?: LucideIcon;
  /** Full width. */
  block?: boolean;
  /** Render as a router link. */
  to?: string;
  /** Render as an external link (opens in a new tab). */
  href?: string;
  replace?: boolean;
}

/**
 * <Button variant="primary" icon={Plus} onClick={…}>Tambah</Button>
 * <Button to="/hosting/1/email" variant="outline">Buka</Button>
 */
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'primary', size = 'md', loading, icon: Icon, iconRight: IconRight, block, to, href, replace, className, children, disabled, type = 'button', ...rest },
  ref,
) {
  const cls = cn(base, buttonVariants[variant], buttonSizes[size], block && 'w-full', className);
  const content = (
    <>
      {loading ? <LoaderCircle className="animate-spin" aria-hidden /> : Icon ? <Icon aria-hidden /> : null}
      {children}
      {IconRight && !loading ? <IconRight aria-hidden /> : null}
    </>
  );
  if (to && !disabled) {
    return (
      <Link to={to} replace={replace} className={cls} onClick={rest.onClick as any} aria-label={rest['aria-label']} title={rest.title}>
        {content}
      </Link>
    );
  }
  if (href && !disabled) {
    return (
      <a href={href} target="_blank" rel="noreferrer noopener" className={cls} aria-label={rest['aria-label']} title={rest.title}>
        {content}
      </a>
    );
  }
  return (
    <button ref={ref} type={type} className={cls} disabled={disabled || loading} aria-busy={loading || undefined} {...rest}>
      {content}
    </button>
  );
});

export interface IconButtonProps extends Omit<ButtonProps, 'icon' | 'children' | 'iconRight' | 'block'> {
  icon: LucideIcon;
  /** Accessible label, also shown as tooltip. */
  label: string;
  /** Hide the tooltip (label stays as aria-label). */
  noTooltip?: boolean;
  children?: ReactNode;
}

const iconSizes: Record<ButtonSize, string> = {
  xs: 'size-7 px-0 [&_svg]:size-3.5',
  sm: 'size-8 px-0 [&_svg]:size-4',
  md: 'size-9 px-0 [&_svg]:size-[18px]',
  lg: 'size-11 px-0 [&_svg]:size-5',
};

/** Square icon-only button with tooltip: <IconButton icon={Pencil} label="Ubah" onClick={…} /> */
export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { icon, label, variant = 'ghost', size = 'md', className, noTooltip, children, ...rest },
  ref,
) {
  const btn = (
    <Button ref={ref} variant={variant} size={size} icon={icon} aria-label={label} className={cn(iconSizes[size], className)} {...rest}>
      {children}
    </Button>
  );
  return noTooltip ? btn : <Tooltip content={label}>{btn}</Tooltip>;
});
