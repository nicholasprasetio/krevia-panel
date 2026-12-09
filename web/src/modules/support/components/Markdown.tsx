import { Fragment, type ReactNode } from 'react';
import { cn } from '@/lib/utils';

/**
 * Tiny safe markdown renderer. Everything is rendered as React text nodes (never as HTML), links are limited to
 * http(s)/mailto, so raw HTML typed by a user is shown literally.
 */
function safeHref(url: string): string | null {
  const u = url.trim();
  return /^(https?:\/\/|mailto:)/i.test(u) ? u : null;
}

const INLINE = /(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|(__[^_\n]+__)|(\*[^*\s][^*\n]*\*)|(\[[^\]\n]+\]\([^)\s]+\))|(https?:\/\/[^\s<]+)/g;

function inline(text: string, keyBase: string): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  let n = 0;
  for (const m of text.matchAll(INLINE)) {
    const idx = m.index ?? 0;
    if (idx > last) out.push(text.slice(last, idx));
    const s = m[0];
    const key = `${keyBase}-${n++}`;
    if (m[1]) out.push(<code key={key} className="rounded bg-surface-3 px-1 py-0.5 font-mono text-[0.9em]">{s.slice(1, -1)}</code>);
    else if (m[2] || m[3]) out.push(<strong key={key}>{inline(s.slice(2, -2), key)}</strong>);
    else if (m[4]) out.push(<em key={key}>{inline(s.slice(1, -1), key)}</em>);
    else if (m[5]) {
      const mm = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(s);
      const href = mm ? safeHref(mm[2]) : null;
      out.push(href ? <a key={key} href={href} target="_blank" rel="noopener noreferrer nofollow" className="text-primary-text underline underline-offset-2 hover:no-underline">{mm![1]}</a> : s);
    } else if (m[6]) {
      const clean = s.replace(/[.,;:!?)]+$/, '');
      const rest = s.slice(clean.length);
      out.push(<Fragment key={key}><a href={clean} target="_blank" rel="noopener noreferrer nofollow" className="break-all text-primary-text underline underline-offset-2 hover:no-underline">{clean}</a>{rest}</Fragment>);
    }
    last = idx + s.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

type Block =
  | { type: 'p'; text: string }
  | { type: 'h'; level: number; text: string }
  | { type: 'code'; text: string }
  | { type: 'quote'; text: string }
  | { type: 'ul' | 'ol'; items: string[] }
  | { type: 'hr' };

function parse(src: string): Block[] {
  const lines = src.replace(/\r\n?/g, '\n').split('\n');
  const blocks: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    if (/^```/.test(line)) {
      const buf: string[] = [];
      i++;
      while (i < lines.length && !/^```/.test(lines[i])) buf.push(lines[i++]);
      i++;
      blocks.push({ type: 'code', text: buf.join('\n') });
      continue;
    }
    const h = /^(#{1,4})\s+(.*)$/.exec(line);
    if (h) { blocks.push({ type: 'h', level: h[1].length, text: h[2] }); i++; continue; }
    if (/^(-{3,}|\*{3,})\s*$/.test(line)) { blocks.push({ type: 'hr' }); i++; continue; }
    if (/^>\s?/.test(line)) {
      const buf: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) buf.push(lines[i++].replace(/^>\s?/, ''));
      blocks.push({ type: 'quote', text: buf.join('\n') });
      continue;
    }
    if (/^\s*[-*+]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) items.push(lines[i++].replace(/^\s*[-*+]\s+/, ''));
      blocks.push({ type: 'ul', items });
      continue;
    }
    if (/^\s*\d+[.)]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i])) items.push(lines[i++].replace(/^\s*\d+[.)]\s+/, ''));
      blocks.push({ type: 'ol', items });
      continue;
    }
    const buf: string[] = [];
    while (i < lines.length && lines[i].trim() && !/^(```|#{1,4}\s|>\s?|\s*[-*+]\s+|\s*\d+[.)]\s+)/.test(lines[i])) buf.push(lines[i++]);
    if (!buf.length) { buf.push(lines[i++]); }
    blocks.push({ type: 'p', text: buf.join('\n') });
  }
  return blocks;
}

function withBreaks(text: string, key: string): ReactNode[] {
  return text.split('\n').flatMap((ln, i) => (i === 0 ? inline(ln, `${key}-${i}`) : [<br key={`${key}-br${i}`} />, ...inline(ln, `${key}-${i}`)]));
}

export function Markdown({ source, className }: { source: string; className?: string }) {
  const blocks = parse(source ?? '');
  return (
    <div className={cn('grid gap-3 text-sm leading-relaxed text-fg [overflow-wrap:anywhere]', className)}>
      {blocks.map((b, i) => {
        const k = `b${i}`;
        switch (b.type) {
          case 'h': {
            const cls = b.level <= 1 ? 'text-xl font-bold' : b.level === 2 ? 'text-lg font-semibold' : 'text-base font-semibold';
            return <p key={k} role="heading" aria-level={Math.min(b.level + 1, 6)} className={cn(cls, 'mt-1 text-fg')}>{inline(b.text, k)}</p>;
          }
          case 'code':
            return <pre key={k} className="overflow-x-auto rounded-lg border border-line bg-surface-2 p-3 font-mono text-[13px]"><code>{b.text}</code></pre>;
          case 'quote':
            return <blockquote key={k} className="border-l-4 border-line-strong pl-3 text-fg-muted">{withBreaks(b.text, k)}</blockquote>;
          case 'ul':
            return <ul key={k} className="list-disc space-y-1 pl-5">{b.items.map((it, j) => <li key={j}>{inline(it, `${k}-${j}`)}</li>)}</ul>;
          case 'ol':
            return <ol key={k} className="list-decimal space-y-1 pl-5">{b.items.map((it, j) => <li key={j}>{inline(it, `${k}-${j}`)}</li>)}</ol>;
          case 'hr':
            return <hr key={k} className="border-line" />;
          default:
            return <p key={k}>{withBreaks(b.text, k)}</p>;
        }
      })}
    </div>
  );
}

/** Plain text (ticket messages): escaped by React, line breaks kept, bare URLs become links. */
export function PlainText({ text, className }: { text: string; className?: string }) {
  return <div className={cn('whitespace-pre-wrap text-sm leading-relaxed text-fg [overflow-wrap:anywhere]', className)}>{inline(text ?? '', 'pt')}</div>;
}
