/**
 * Tiny controlled-form helper.
 *
 *   const form = useForm({ name: '', quota_mb: 1024, active: true });
 *   <form onSubmit={form.handleSubmit(async (v) => { await create.mutateAsync(v); })}>
 *     <FormField label="Nama" error={form.errors.name} required><Input {...form.bind('name')} /></FormField>
 *     <Switch {...form.bindCheck('active')} label="Aktif" />
 *   </form>
 * Server validation errors (ApiError.fields) are mapped onto `errors` automatically by handleSubmit:
 * machine codes become sentences (fieldErrorText), nested keys ('reminders_before.0') land on their parent
 * field, and messages for fields the form does not render are shown as a toast instead of being lost.
 */
import { useCallback, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { toast } from 'sonner';
import { ApiError, errorMessage } from './api';
import { fieldErrorText } from './fieldErrors';
import { FIELD_ERROR_TOAST_ID } from './query';
import { t, type Msg } from './i18n';

type Errors<T> = Partial<Record<keyof T | (string & {}), string>>;

export interface UseFormOptions<T> {
  /** Client-side validation: return messages per field (Msg or string). */
  validate?: (values: T) => Partial<Record<keyof T, Msg | string | null | undefined | false>>;
}

export function useForm<T extends Record<string, any>>(initial: T, opts: UseFormOptions<T> = {}) {
  const initialRef = useRef(initial);
  const [values, setValuesState] = useState<T>(initial);
  const [errors, setErrors] = useState<Errors<T>>({});
  const [submitting, setSubmitting] = useState(false);
  /** Field names of this form: initial values, bind()/bindCheck() calls and `errors.x` reads. */
  const known = useRef(new Set<string>(Object.keys(initial)));
  /** Field names whose error message the page actually renders (`errors.x` was read during render). */
  const shown = useRef(new Set<string>());

  const setValue = useCallback(<K extends keyof T>(key: K, value: T[K]) => {
    setValuesState((v) => ({ ...v, [key]: value }));
    setErrors((e) => (e[key] ? { ...e, [key]: undefined } : e));
  }, []);

  const setValues = useCallback((patch: Partial<T>) => setValuesState((v) => ({ ...v, ...patch })), []);

  const setError = useCallback((key: keyof T | string, message: Msg | string | undefined) => {
    setErrors((e) => ({ ...e, [key]: fieldErrorText(message) }));
  }, []);

  const clearErrors = useCallback(() => setErrors({}), []);

  /**
   * Map ApiError.fields onto the form. Keys that match no field are tried without their last segment
   * ('reminders_before.0' → 'reminders_before', 'a[2].b' → 'a'); messages that still match nothing (or the
   * root key '_') are shown in one toast. Returns true when every field message was shown (inline or toast).
   */
  const applyApiError = useCallback((e: unknown): boolean => {
    if (!(e instanceof ApiError)) return false;
    const keys = Object.keys(e.fields);
    if (!keys.length) return false;
    const next: Record<string, string> = {};
    const orphans: string[] = [];
    for (const raw of keys) {
      const text = fieldErrorText(e.fields[raw]);
      if (!text) continue;
      const target = resolveField(raw, known.current);
      if (target) next[target] ??= text;
      // not a field of this form, or a field whose message is never rendered: toast it so it is not lost
      if ((!target || !shown.current.has(target)) && !orphans.includes(text)) orphans.push(text);
    }
    if (Object.keys(next).length) setErrors((prev) => ({ ...prev, ...next }));
    if (orphans.length) {
      toast.error(e.message || t('Periksa kembali data yang Anda isi.', 'Please check the data you entered.'), {
        id: FIELD_ERROR_TOAST_ID,
        description: orphans.join(' · '),
      });
    }
    return true;
  }, []);

  const runValidate = (): boolean => {
    if (!opts.validate) return true;
    const res = opts.validate(values);
    const next: Errors<T> = {};
    let ok = true;
    for (const [k, v] of Object.entries(res)) {
      if (v) {
        (next as any)[k] = fieldErrorText(v as Msg | string);
        ok = false;
      }
    }
    setErrors(next);
    return ok;
  };

  /** Wrap a submit handler: prevents default, validates, sets submitting, maps API field errors. */
  const handleSubmit = (fn: (values: T) => unknown | Promise<unknown>) => async (e?: FormEvent) => {
    e?.preventDefault();
    if (submitting) return;
    if (!runValidate()) return;
    setSubmitting(true);
    try {
      await fn(values);
    } catch (err) {
      // Field errors go under the inputs; anything else is toasted (unless useApiMutation already did).
      if (!applyApiError(err) && !(err as { __toasted?: boolean } | null)?.__toasted) toast.error(errorMessage(err));
    } finally {
      setSubmitting(false);
    }
  };

  /** Props for <Input>/<Textarea>/<Select>: value + onChange (numbers stay numbers). */
  const bind = <K extends keyof T>(key: K) => (known.current.add(String(key)), {
    name: String(key),
    value: (values[key] ?? '') as any,
    onChange: (e: ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => {
      const raw = e.target.value;
      setValue(key, (typeof initialRef.current[key] === 'number' ? (raw === '' ? '' : Number(raw)) : raw) as T[K]);
    },
    'aria-invalid': errors[key] ? true : undefined,
  });

  /** Props for <Switch>/<Checkbox>: checked + onCheckedChange. */
  const bindCheck = <K extends keyof T>(key: K) => (known.current.add(String(key)), {
    checked: !!values[key],
    onCheckedChange: (v: boolean) => setValue(key, v as T[K]),
  });

  const reset = (next?: T) => {
    if (next) initialRef.current = next;
    setValuesState(next ?? initialRef.current);
    setErrors({});
  };

  const dirty = JSON.stringify(values) !== JSON.stringify(initialRef.current);

  // Record which error keys the page reads (`form.errors.name`), so applyApiError knows they are rendered.
  const trackedErrors = useMemo(
    () =>
      new Proxy(errors, {
        get(target, prop, receiver) {
          if (typeof prop === 'string') {
            known.current.add(prop);
            shown.current.add(prop);
          }
          return Reflect.get(target, prop, receiver);
        },
        has(target, prop) {
          if (typeof prop === 'string') {
            known.current.add(prop);
            shown.current.add(prop);
          }
          return Reflect.has(target, prop);
        },
      }),
    [errors],
  );

  return { values, setValue, setValues, errors: trackedErrors, setError, clearErrors, applyApiError, submitting, setSubmitting, handleSubmit, bind, bindCheck, reset, dirty };
}
/** Field key the error belongs to: itself, else its nearest known parent ('a.0.b' → 'a.0' → 'a'); undefined = not rendered. */
function resolveField(key: string, known: Set<string>): string | undefined {
  if (key === '_' || key === '') return undefined;
  let k = key.replace(/\[(\w+)\]/g, '.$1');
  if (known.has(key)) return key;
  while (k) {
    if (known.has(k)) return k;
    const i = k.lastIndexOf('.');
    if (i < 0) break;
    k = k.slice(0, i);
  }
  return undefined;
}
export type FormApi<T extends Record<string, any>> = ReturnType<typeof useForm<T>>;
