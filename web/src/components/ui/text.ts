import type { ReactNode } from 'react';
import { tm, type Msg, type Text } from '@/lib/i18n';

/** Text-or-node prop type used by components: a Msg, a string, or any React node. */
export type Content = Text | ReactNode;

export function isMsg(v: unknown): v is Msg {
  return !!v && typeof v === 'object' && !Array.isArray(v) && 'id' in (v as object) && 'en' in (v as object) && !('$$typeof' in (v as object));
}

/** Render a Content prop: Msg/string → localised string, other nodes unchanged. */
export function rt(v: Content): ReactNode {
  if (v == null || v === false) return null;
  if (typeof v === 'string' || isMsg(v)) return tm(v as Text);
  return v as ReactNode;
}

/** Content as a plain string (for aria-label / title / document.title). */
export function rs(v: Content): string {
  if (typeof v === 'string' || isMsg(v)) return tm(v as Text);
  if (typeof v === 'number') return String(v);
  return '';
}
