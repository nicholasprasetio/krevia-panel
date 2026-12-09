import { Checkbox as RCheckbox, RadioGroup as RRadio, Switch as RSwitch } from 'radix-ui';
import { Check, Copy, Eye, EyeOff, Minus, Search, WandSparkles, X, type LucideIcon } from 'lucide-react';
import {
  Children,
  cloneElement,
  forwardRef,
  Fragment,
  isValidElement,
  useEffect,
  useId,
  useImperativeHandle,
  useRef,
  useState,
  type InputHTMLAttributes,
  type LabelHTMLAttributes,
  type ReactElement,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from 'react';
import { toast } from 'sonner';
import { fieldErrorText } from '@/lib/fieldErrors';
import { t, tm, type Text } from '@/lib/i18n';
import { cn, copyText, generatePassword, passwordScore } from '@/lib/utils';
import { Tooltip } from './overlay';
import { rt, type Content } from './text';

// ------------------------------------------------------------------ Label
export interface LabelProps extends LabelHTMLAttributes<HTMLLabelElement> {
  required?: boolean;
  optional?: boolean;
}
export function Label({ className, children, required, optional, ...rest }: LabelProps) {
  return (
    <label className={cn('inline-flex items-center gap-1 text-sm font-semibold text-fg', className)} {...rest}>
      {children}
      {required && (
        <span className="text-danger" aria-hidden>
          *
        </span>
      )}
      {optional && <span className="font-normal text-fg-subtle">({t('opsional', 'optional')})</span>}
    </label>
  );
}

// ------------------------------------------------------------------ FormField
export interface FormFieldProps {
  label?: Content;
  hint?: Content;
  error?: Text;
  required?: boolean;
  optional?: boolean;
  /** id of the control (auto-generated and injected into a single element child when omitted; required for Fragment / multi-element children). */
  htmlFor?: string;
  className?: string;
  /** Element at the right of the label (e.g. a small link). */
  labelAside?: ReactNode;
  children: ReactNode;
}

/**
 * Label + control + hint/error. Wires id, aria-describedby, aria-invalid and aria-required into its
 * child when the child is exactly ONE real element (Input, Select, Textarea, PasswordInput, a
 * component that forwards those props to its control…).
 * Child rules: Fragments, text and several children are rendered untouched (nothing is cloned, so no
 * "Invalid prop `id` supplied to React.Fragment" warning) — then pass `htmlFor` and put that id on
 * the real control yourself, or wrap the group in a single element.
 * <FormField label="Nama domain" hint="Tanpa www" error={form.errors.domain} required><Input {...form.bind('domain')} /></FormField>
 */
export function FormField({ label, hint, error: rawError, required, optional, htmlFor, className, labelAside, children }: FormFieldProps) {
  const auto = useId();
  // machine codes ('required') and bilingual "ID / EN" server messages become one readable sentence
  const error = fieldErrorText(rawError);
  const only = Children.count(children) === 1 && isValidElement(children) && children.type !== Fragment ? (children as ReactElement<any>) : null;
  const id = htmlFor ?? only?.props.id ?? `f${auto.replace(/:/g, '')}`;
  const hintId = `${id}-hint`;
  const errId = `${id}-err`;
  const describedBy = [error ? errId : null, hint ? hintId : null].filter(Boolean).join(' ') || undefined;
  const aria = (el: ReactElement<any>) => ({
    'aria-describedby': describedBy,
    'aria-invalid': error ? true : el.props['aria-invalid'],
    'aria-required': required || undefined,
  });
  let control: ReactNode = children;
  if (only) {
    if (htmlFor && only.props.id !== htmlFor && hasDescendantId(only.props.children, htmlFor)) {
      // htmlFor names a control INSIDE a wrapper (<div><Input id="x" /><Button /></div>): wire that control and leave
      // the wrapper alone, so the id never appears twice.
      control = cloneElement(only, {}, wireDescendant(only.props.children, htmlFor, aria));
    } else if (htmlFor && typeof only.type === 'string' && !CONTROL_TAGS.has(only.type) && only.props.id !== htmlFor) {
      // a plain layout element (div/span…) around a control that renders the id itself: never copy the id onto it
      control = only;
    } else {
      control = cloneElement(only, { id, ...aria(only) });
    }
  }
  return (
    <div className={cn('flex min-w-0 flex-col gap-1.5', className)}>
      {(label || labelAside) && (
        <div className="flex items-center justify-between gap-2">
          {label ? (
            <Label htmlFor={id} required={required} optional={optional}>
              {rt(label)}
            </Label>
          ) : (
            <span />
          )}
          {labelAside}
        </div>
      )}
      {control}
      {error ? (
        <p id={errId} role="alert" className="text-[13px] font-medium text-danger">
          {tm(error)}
        </p>
      ) : hint ? (
        <p id={hintId} className="text-[13px] text-fg-subtle">
          {rt(hint)}
        </p>
      ) : null}
    </div>
  );
}

const CONTROL_TAGS = new Set(['input', 'select', 'textarea', 'button', 'output', 'meter', 'progress']);

/** True when an element with this id appears in the (statically visible) element tree. */
function hasDescendantId(node: ReactNode, id: string): boolean {
  let found = false;
  Children.forEach(node, (c) => {
    if (found || !isValidElement(c)) return;
    const props = c.props as { id?: string; children?: ReactNode };
    found = props.id === id || hasDescendantId(props.children, id);
  });
  return found;
}

/** Clone the tree, adding aria wiring to the element whose id matches. */
function wireDescendant(node: ReactNode, id: string, aria: (el: ReactElement<any>) => Record<string, unknown>): ReactNode {
  const out = Children.map(node, (c) => {
    if (!isValidElement(c)) return c;
    const el = c as ReactElement<any>;
    if (el.props.id === id) return cloneElement(el, aria(el));
    if (el.props.children == null || !hasDescendantId(el.props.children, id)) return el;
    return cloneElement(el, {}, wireDescendant(el.props.children, id, aria));
  });
  return out && out.length === 1 ? out[0] : out;
}

// ------------------------------------------------------------------ Input
export interface InputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'size' | 'prefix'> {
  /** Leading icon. */
  icon?: LucideIcon;
  /** Text addon before the input (e.g. "https://"). */
  prefix?: ReactNode;
  /** Text addon after the input (e.g. "@krevia.id" or "MB"). */
  suffix?: ReactNode;
  /** Element inside the right edge (e.g. an icon button). */
  trailing?: ReactNode;
  inputSize?: 'sm' | 'md' | 'lg';
  mono?: boolean;
}

const inputSizes = { sm: 'h-8 text-[13px]', md: 'h-9 text-sm', lg: 'h-11 text-[15px]' };

export const Input = forwardRef<HTMLInputElement, InputProps>(function Input(
  { className, icon: Icon, prefix, suffix, trailing, inputSize = 'md', mono, type = 'text', ...rest },
  ref,
) {
  const field = (
    // flex-1 fills the row in a horizontal flex parent; max-h-fit stops it from also growing (and
    // centring the input) when a column parent such as a grid-stretched FormField is taller.
    <div className={cn('relative flex max-h-fit min-w-0 flex-1 items-center', !prefix && !suffix && className)}>
      {Icon && <Icon className="pointer-events-none absolute left-3 size-4 text-fg-subtle" aria-hidden />}
      <input
        ref={ref}
        type={type}
        className={cn(
          'kp-field px-3',
          inputSizes[inputSize],
          Icon && 'pl-9',
          trailing ? 'pr-10' : undefined,
          mono && 'font-mono text-[13px]',
          prefix && 'rounded-l-none',
          suffix && 'rounded-r-none',
        )}
        {...rest}
      />
      {trailing && <div className="absolute right-1 flex items-center">{trailing}</div>}
    </div>
  );
  if (!prefix && !suffix) return field;
  const addon = 'flex items-center border border-line-strong bg-surface-2 px-3 text-sm text-fg-muted whitespace-nowrap';
  return (
    <div className={cn('flex w-full items-stretch', inputSizes[inputSize], className)}>
      {prefix && <span className={cn(addon, 'rounded-l-md border-r-0')}>{prefix}</span>}
      {field}
      {suffix && <span className={cn(addon, 'rounded-r-md border-l-0')}>{suffix}</span>}
    </div>
  );
});

// ------------------------------------------------------------------ Textarea
export interface TextareaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  mono?: boolean;
}
export const Textarea = forwardRef<HTMLTextAreaElement, TextareaProps>(function Textarea({ className, mono, rows = 4, ...rest }, ref) {
  return <textarea ref={ref} rows={rows} className={cn('kp-field min-h-20 px-3 py-2 text-sm leading-relaxed', mono && 'font-mono text-[13px]', className)} {...rest} />;
});

// ------------------------------------------------------------------ Select (styled native)
export interface SelectOption {
  value: string | number;
  label: Text;
  disabled?: boolean;
}
export interface SelectProps extends Omit<SelectHTMLAttributes<HTMLSelectElement>, 'size'> {
  options?: SelectOption[];
  /** Shown as a first, empty option. */
  placeholder?: Text;
  selectSize?: 'sm' | 'md' | 'lg';
}

/** <Select value={v} onChange={(e) => setV(e.target.value)} options={[{ value: '8.4', label: 'PHP 8.4' }]} /> */
export const Select = forwardRef<HTMLSelectElement, SelectProps>(function Select({ className, options, placeholder, selectSize = 'md', children, ...rest }, ref) {
  return (
    <div className={cn('relative w-full', className)}>
      <select ref={ref} className={cn('kp-field appearance-none pl-3 pr-9', inputSizes[selectSize])} {...rest}>
        {placeholder !== undefined && <option value="">{tm(placeholder)}</option>}
        {options?.map((o) => (
          <option key={String(o.value)} value={o.value} disabled={o.disabled}>
            {tm(o.label)}
          </option>
        ))}
        {children}
      </select>
      <svg className="pointer-events-none absolute right-3 top-1/2 size-4 -translate-y-1/2 text-fg-subtle" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
        <path d="m6 9 6 6 6-6" />
      </svg>
    </div>
  );
});

// ------------------------------------------------------------------ Checkbox
export interface CheckboxProps {
  checked?: boolean | 'indeterminate';
  onCheckedChange?: (checked: boolean) => void;
  label?: Content;
  description?: Content;
  disabled?: boolean;
  id?: string;
  name?: string;
  className?: string;
  'aria-label'?: string;
}

/** <Checkbox checked={v} onCheckedChange={setV} label="Kirim email selamat datang" /> */
export function Checkbox({ checked, onCheckedChange, label, description, disabled, id, name, className, ...aria }: CheckboxProps) {
  const auto = useId();
  const cid = id ?? `c${auto.replace(/:/g, '')}`;
  const box = (
    <RCheckbox.Root
      id={cid}
      name={name}
      checked={checked}
      disabled={disabled}
      onCheckedChange={(v) => onCheckedChange?.(v === true)}
      aria-label={aria['aria-label']}
      onClick={(e) => e.stopPropagation()}
      className={cn(
        'kp-focus peer grid size-[18px] shrink-0 place-items-center rounded-[5px] border border-line-strong bg-surface shadow-xs transition-colors',
        'hover:border-primary/70 data-[state=checked]:border-primary data-[state=checked]:bg-primary data-[state=indeterminate]:border-primary data-[state=indeterminate]:bg-primary',
        'disabled:cursor-not-allowed disabled:opacity-50',
        !label && className,
      )}
    >
      <RCheckbox.Indicator className="text-primary-fg">
        {checked === 'indeterminate' ? <Minus className="size-3.5" strokeWidth={3} /> : <Check className="size-3.5" strokeWidth={3} />}
      </RCheckbox.Indicator>
    </RCheckbox.Root>
  );
  if (!label) return box;
  return (
    <div className={cn('flex items-start gap-2.5', className)}>
      <div className="pt-0.5">{box}</div>
      <div className="grid gap-0.5">
        <label htmlFor={cid} className={cn('text-sm font-medium text-fg', disabled ? 'opacity-60' : 'cursor-pointer')}>
          {rt(label)}
        </label>
        {description && <p className="text-[13px] text-fg-subtle">{rt(description)}</p>}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ Switch
export interface SwitchProps {
  checked?: boolean;
  onCheckedChange?: (checked: boolean) => void;
  label?: Content;
  description?: Content;
  disabled?: boolean;
  id?: string;
  className?: string;
  size?: 'sm' | 'md';
  /** Label on the left, switch on the right (settings rows). */
  labelLeft?: boolean;
  'aria-label'?: string;
}

/** <Switch checked={v} onCheckedChange={setV} label="Perpanjang SSL otomatis" description="…" /> */
export function Switch({ checked, onCheckedChange, label, description, disabled, id, className, size = 'md', labelLeft, ...aria }: SwitchProps) {
  const auto = useId();
  const sid = id ?? `s${auto.replace(/:/g, '')}`;
  const sw = (
    <RSwitch.Root
      id={sid}
      checked={checked}
      disabled={disabled}
      onCheckedChange={onCheckedChange}
      aria-label={aria['aria-label']}
      className={cn(
        'kp-focus relative inline-flex shrink-0 items-center rounded-full bg-line-strong transition-colors data-[state=checked]:bg-primary disabled:cursor-not-allowed disabled:opacity-50',
        size === 'sm' ? 'h-5 w-9' : 'h-6 w-11',
      )}
    >
      <RSwitch.Thumb
        className={cn(
          'block rounded-full bg-white shadow-sm transition-transform data-[state=unchecked]:translate-x-0.5',
          size === 'sm' ? 'size-4 data-[state=checked]:translate-x-[18px]' : 'size-5 data-[state=checked]:translate-x-[22px]',
        )}
      />
    </RSwitch.Root>
  );
  if (!label) return <span className={cn('inline-flex', className)}>{sw}</span>;
  const text = (
    <div className="grid min-w-0 gap-0.5">
      <label htmlFor={sid} className={cn('text-sm font-medium text-fg', disabled ? 'opacity-60' : 'cursor-pointer')}>
        {rt(label)}
      </label>
      {description && <p className="text-[13px] text-fg-subtle">{rt(description)}</p>}
    </div>
  );
  return (
    <div className={cn('flex items-start gap-3', labelLeft && 'justify-between', className)}>
      {labelLeft ? (
        <>
          {text}
          <div className="pt-0.5">{sw}</div>
        </>
      ) : (
        <>
          <div className="pt-0.5">{sw}</div>
          {text}
        </>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ RadioGroup
export interface RadioOption {
  value: string;
  label: Text;
  description?: Text;
  icon?: LucideIcon;
  disabled?: boolean;
}
export interface RadioGroupProps {
  value?: string;
  onValueChange?: (v: string) => void;
  options: RadioOption[];
  /** 'list' = classic radios, 'cards' = selectable cards (plans, choices with descriptions). */
  variant?: 'list' | 'cards';
  orientation?: 'vertical' | 'horizontal';
  columns?: 1 | 2 | 3 | 4;
  name?: string;
  disabled?: boolean;
  className?: string;
  id?: string;
  'aria-label'?: string;
}

export function RadioGroup({ value, onValueChange, options, variant = 'list', orientation = 'vertical', columns, name, disabled, className, id, ...aria }: RadioGroupProps) {
  const cols = columns ?? (variant === 'cards' ? 2 : 1);
  // Card columns follow the space the group actually has (container queries), not the viewport.
  const root = (
    <RRadio.Root
      id={id}
      value={value}
      onValueChange={onValueChange}
      name={name}
      disabled={disabled}
      orientation={orientation}
      aria-label={aria['aria-label']}
      className={cn(
        variant === 'cards'
          ? cn('grid gap-3', cols === 1 ? 'grid-cols-1' : cols === 2 ? '@sm:grid-cols-2' : cols === 3 ? '@sm:grid-cols-2 @xl:grid-cols-3' : '@sm:grid-cols-2 @3xl:grid-cols-4')
          : orientation === 'horizontal'
            ? 'flex flex-wrap gap-x-6 gap-y-2'
            : 'grid gap-2.5',
        className,
      )}
    >
      {options.map((o) => {
        const Icon = o.icon;
        if (variant === 'cards') {
          return (
            <RRadio.Item
              key={o.value}
              value={o.value}
              disabled={o.disabled}
              className={cn(
                'kp-focus group flex min-w-0 items-start gap-3 rounded-lg border border-line bg-surface p-3.5 text-left shadow-xs transition-colors',
                'hover:border-line-strong data-[state=checked]:border-primary data-[state=checked]:bg-primary-soft/50 data-[state=checked]:ring-1 data-[state=checked]:ring-primary',
                'disabled:cursor-not-allowed disabled:opacity-50',
              )}
            >
              {Icon && (
                <span className="grid size-9 shrink-0 place-items-center rounded-md bg-surface-3 text-fg-muted group-data-[state=checked]:bg-primary group-data-[state=checked]:text-primary-fg">
                  <Icon className="size-[18px]" />
                </span>
              )}
              <span className="grid min-w-0 flex-1 gap-0.5">
                <span className="text-sm font-semibold text-fg">{tm(o.label)}</span>
                {o.description && <span className="text-[13px] break-words text-fg-subtle">{tm(o.description)}</span>}
              </span>
              <span className="mt-0.5 grid size-4 shrink-0 place-items-center rounded-full border border-line-strong group-data-[state=checked]:border-primary">
                <RRadio.Indicator className="size-2 rounded-full bg-primary" />
              </span>
            </RRadio.Item>
          );
        }
        return (
          <label key={o.value} className={cn('flex items-start gap-2.5', o.disabled ? 'opacity-50' : 'cursor-pointer')}>
            <RRadio.Item
              value={o.value}
              disabled={o.disabled}
              className="kp-focus mt-0.5 grid size-[18px] shrink-0 place-items-center rounded-full border border-line-strong bg-surface shadow-xs data-[state=checked]:border-primary"
            >
              <RRadio.Indicator className="size-2.5 rounded-full bg-primary" />
            </RRadio.Item>
            <span className="grid gap-0.5">
              <span className="text-sm font-medium text-fg">{tm(o.label)}</span>
              {o.description && <span className="text-[13px] text-fg-subtle">{tm(o.description)}</span>}
            </span>
          </label>
        );
      })}
    </RRadio.Root>
  );
  return variant === 'cards' ? <div className="@container">{root}</div> : root;
}

// ------------------------------------------------------------------ PasswordInput
export interface PasswordInputProps extends Omit<InputProps, 'type' | 'trailing'> {
  /** Show a "generate" button that fills a strong random password (and copies it). */
  generate?: boolean;
  /** Show the strength meter under the input. */
  showStrength?: boolean;
  /** Called with the new value (also fired on generate). */
  onValueChange?: (value: string) => void;
}

const STRENGTH = [
  { id: '', en: '' },
  { id: 'Lemah', en: 'Weak' },
  { id: 'Cukup', en: 'Fair' },
  { id: 'Kuat', en: 'Strong' },
  { id: 'Sangat kuat', en: 'Very strong' },
];
const STRENGTH_COLORS = ['bg-line', 'bg-danger-solid', 'bg-warning-solid', 'bg-success-solid', 'bg-success-solid'];

/** Password field with show/hide, optional generator and strength meter. */
export const PasswordInput = forwardRef<HTMLInputElement, PasswordInputProps>(function PasswordInput(
  { generate, showStrength, onValueChange, onChange, value, className, autoComplete = 'new-password', ...rest },
  ref,
) {
  const [visible, setVisible] = useState(false);
  const inner = useRef<HTMLInputElement>(null);
  useImperativeHandle(ref, () => inner.current!);
  const [local, setLocal] = useState(String(value ?? ''));
  useEffect(() => {
    if (value !== undefined) setLocal(String(value));
  }, [value]);

  const fill = async () => {
    const pw = generatePassword();
    const el = inner.current;
    if (el) {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      setter?.call(el, pw);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }
    setLocal(pw);
    onValueChange?.(pw);
    setVisible(true);
    const ok = await copyText(pw);
    toast.success(ok ? t('Kata sandi kuat dibuat dan disalin ke clipboard.', 'Strong password generated and copied.') : t('Kata sandi kuat dibuat.', 'Strong password generated.'));
  };
  const score = passwordScore(local);
  return (
    <div className={cn('grid gap-1.5', className)}>
      <div className="flex gap-2">
        <Input
          ref={inner}
          type={visible ? 'text' : 'password'}
          autoComplete={autoComplete}
          spellCheck={false}
          value={value}
          onChange={(e) => {
            setLocal(e.target.value);
            onChange?.(e);
            onValueChange?.(e.target.value);
          }}
          mono={visible && !!local}
          trailing={
            <button
              type="button"
              onClick={() => setVisible((v) => !v)}
              className="kp-focus grid size-7 place-items-center rounded text-fg-subtle hover:bg-surface-3 hover:text-fg"
              aria-label={visible ? t('Sembunyikan kata sandi', 'Hide password') : t('Tampilkan kata sandi', 'Show password')}
            >
              {visible ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
            </button>
          }
          {...rest}
        />
        {generate && (
          <Tooltip content={t('Buat kata sandi kuat', 'Generate a strong password')}>
            <button
              type="button"
              onClick={fill}
              disabled={rest.disabled}
              className="kp-focus inline-flex h-9 shrink-0 items-center gap-1.5 rounded-md border border-line-strong bg-surface px-3 text-[13px] font-semibold text-fg shadow-xs hover:bg-surface-2"
            >
              <WandSparkles className="size-4" aria-hidden />
              <span className="hidden sm:inline">{t('Buat', 'Generate')}</span>
            </button>
          </Tooltip>
        )}
      </div>
      {showStrength && (
        <div className="flex items-center gap-2" aria-live="polite">
          <div className="grid flex-1 grid-cols-4 gap-1">
            {[1, 2, 3, 4].map((i) => (
              <span key={i} className={cn('h-1 rounded-full transition-colors', local && score >= i ? STRENGTH_COLORS[score] : 'bg-line')} />
            ))}
          </div>
          <span className="w-20 text-right text-xs font-medium text-fg-subtle">{local ? tm(STRENGTH[score]) : ''}</span>
        </div>
      )}
    </div>
  );
});

// ------------------------------------------------------------------ SearchInput
export interface SearchInputProps extends Omit<InputProps, 'onChange' | 'value' | 'icon'> {
  value: string;
  onValueChange: (value: string) => void;
  /** Debounce in ms (0 = immediate). useListQuery already debounces, so the default is 0. */
  debounce?: number;
  /** Focus the field with the "/" key. */
  slashFocus?: boolean;
}

/** <SearchInput value={q} onValueChange={setQ} placeholder={t('Cari domain…', 'Search domains…')} /> */
export function SearchInput({ value, onValueChange, debounce = 0, placeholder, className, slashFocus, ...rest }: SearchInputProps) {
  const [local, setLocal] = useState(value);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => setLocal(value), [value]);
  useEffect(() => {
    if (!debounce || local === value) return;
    const id = setTimeout(() => onValueChange(local), debounce);
    return () => clearTimeout(id);
  }, [local]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!slashFocus) return;
    const h = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (e.key === '/' && el?.tagName !== 'INPUT' && el?.tagName !== 'TEXTAREA' && !el?.isContentEditable) {
        e.preventDefault();
        ref.current?.focus();
      }
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [slashFocus]);
  const clear = () => {
    setLocal('');
    onValueChange('');
  };
  return (
    <Input
      ref={ref}
      type="search"
      icon={Search}
      value={local}
      placeholder={placeholder ?? t('Cari…', 'Search…')}
      aria-label={rest['aria-label'] ?? (typeof placeholder === 'string' ? placeholder : t('Cari', 'Search'))}
      onChange={(e) => {
        setLocal(e.target.value);
        if (!debounce) onValueChange(e.target.value);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && local) {
          e.stopPropagation();
          clear();
        }
      }}
      className={cn('[&_input::-webkit-search-cancel-button]:hidden', className)}
      trailing={
        local ? (
          <button
            type="button"
            onClick={() => {
              clear();
              ref.current?.focus();
            }}
            className="kp-focus grid size-7 place-items-center rounded text-fg-subtle hover:bg-surface-3 hover:text-fg"
            aria-label={t('Hapus pencarian', 'Clear search')}
          >
            <X className="size-4" />
          </button>
        ) : undefined
      }
      {...rest}
    />
  );
}

// ------------------------------------------------------------------ ReadonlyField
/** A read-only value with a copy button (credentials, paths, hostnames). */
export function ReadonlyField({ value, mono = true, className, id }: { value: string; mono?: boolean; className?: string; id?: string }) {
  return (
    <Input
      id={id}
      readOnly
      value={value}
      mono={mono}
      className={className}
      onFocus={(e) => e.currentTarget.select()}
      trailing={
        <button
          type="button"
          onClick={async () => {
            if (await copyText(value)) toast.success(t('Disalin ke clipboard.', 'Copied to clipboard.'));
          }}
          className="kp-focus grid size-7 place-items-center rounded text-fg-subtle hover:bg-surface-3 hover:text-fg"
          aria-label={t('Salin', 'Copy')}
        >
          <Copy className="size-4" />
        </button>
      }
    />
  );
}
