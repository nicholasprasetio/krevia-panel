/**
 * Strict SVG sanitiser for logo / favicon uploads. The file is rejected (not "cleaned") when it contains
 * anything outside a small allowlist, so what is served is exactly what was validated.
 */
import { m } from './common.ts';
import type { Msg } from '../../core/http.ts';

export const MAX_SVG_BYTES = 200 * 1024;

const ALLOWED_TAGS = new Set([
  'svg', 'g', 'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'defs', 'lineargradient', 'radialgradient',
  'stop', 'clippath', 'mask', 'title', 'desc', 'text', 'tspan', 'symbol', 'use',
]);
const VOID_OK = new Set(['path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'stop', 'use']);
const NS_VALUES: Record<string, string> = {
  xmlns: 'http://www.w3.org/2000/svg',
  'xmlns:xlink': 'http://www.w3.org/1999/xlink',
};

export type SvgResult = { ok: true; svg: string } | { ok: false; reason: Msg };

const bad = (id: string, en: string): SvgResult => ({ ok: false, reason: m(id, en) });

function valueProblem(name: string, value: string): boolean {
  if (/[<>]/.test(value)) return true;
  if (/javascript:|vbscript:|data:|expression\s*\(|@import|-moz-binding|behavior\s*:/i.test(value)) return true;
  // only basic named entities (no numeric entities that could hide a scheme)
  if (/&(?!(amp|lt|gt|quot|apos);)/i.test(value)) return true;
  // url() may only point at an id inside the same file
  const urls = value.match(/url\s*\(([^)]*)\)/gi) ?? [];
  for (const u of urls) if (!/^url\s*\(\s*['"]?#[\w.-]+['"]?\s*\)$/i.test(u)) return true;
  if (name === 'href' || name === 'xlink:href') return !/^#[\w.-]+$/.test(value);
  return false;
}

export function sanitizeSvg(raw: string): SvgResult {
  if (raw.includes('\u0000')) return bad('Berkas SVG tidak valid.', 'Invalid SVG file.');
  let s = raw.replace(/^\uFEFF/, '').trim();
  s = s.replace(/^<\?xml[^>]*\?>\s*/i, '');
  s = s.replace(/<!--[\s\S]*?-->/g, '');
  if (/<!|<\?|\]\]>|<!\[CDATA\[/i.test(s)) {
    return bad('SVG tidak boleh berisi DOCTYPE, ENTITY, CDATA atau instruksi proses.', 'SVG must not contain DOCTYPE, ENTITY, CDATA or processing instructions.');
  }
  if (!/^<svg[\s>]/i.test(s)) return bad('Berkas harus diawali elemen <svg>.', 'The file must start with an <svg> element.');

  const stack: string[] = [];
  let roots = 0;
  for (const part of s.split(/(<[^<>]*>)/)) {
    if (!part) continue;
    if (!part.startsWith('<')) {
      if (/[<>]/.test(part) || /&(?!(amp|lt|gt|quot|apos|#\d{1,6}|#x[0-9a-f]{1,6});)/i.test(part)) {
        return bad('SVG berisi karakter yang tidak diizinkan.', 'SVG contains characters that are not allowed.');
      }
      if (stack.length === 0 && part.trim()) return bad('SVG berisi teks di luar elemen utama.', 'SVG has text outside the root element.');
      continue;
    }
    const tag = /^<(\/)?([A-Za-z][A-Za-z0-9_-]*)([\s\S]*?)(\/)?>$/.exec(part);
    if (!tag) return bad('SVG berisi tag yang tidak valid.', 'SVG contains an invalid tag.');
    const [, closing, rawName, attrText, selfClose] = tag;
    const name = rawName.toLowerCase();
    if (!ALLOWED_TAGS.has(name)) {
      return bad(`Elemen <${rawName}> tidak diizinkan di logo SVG (skrip, style, gambar tertanam, dan foreignObject ditolak). Ekspor ulang SVG dengan atribut fill/stroke biasa.`, `The <${rawName}> element is not allowed in SVG logos (scripts, style, embedded images and foreignObject are rejected). Re-export the SVG with plain fill/stroke attributes.`);
    }
    if (closing) {
      if (attrText.trim() || stack.pop() !== name) return bad('Struktur SVG tidak seimbang.', 'The SVG structure is unbalanced.');
      continue;
    }
    // attributes
    const re = /\s+([A-Za-z_:][-A-Za-z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/y;
    let pos = 0;
    while (pos < attrText.length) {
      re.lastIndex = pos;
      const a = re.exec(attrText);
      if (!a) {
        if (attrText.slice(pos).trim() === '') break;
        return bad('SVG berisi atribut yang tidak valid.', 'SVG contains an invalid attribute.');
      }
      pos = re.lastIndex;
      const attr = a[1].toLowerCase();
      const value = a[2] ?? a[3] ?? '';
      if (attr.startsWith('on')) return bad('Atribut event (onclick, onload, ...) tidak diizinkan.', 'Event attributes (onclick, onload, ...) are not allowed.');
      if (attr in NS_VALUES) {
        if (value !== NS_VALUES[attr]) return bad('Namespace XML tidak dikenal.', 'Unknown XML namespace.');
        continue;
      }
      if (attr.startsWith('xmlns') || attr.startsWith('xml:') || attr === 'src' || attr === 'requiredextensions') {
        return bad(`Atribut ${a[1]} tidak diizinkan.`, `The ${a[1]} attribute is not allowed.`);
      }
      if (valueProblem(attr, value)) return bad(`Nilai atribut ${a[1]} tidak aman.`, `The value of attribute ${a[1]} is not safe.`);
    }
    if (stack.length === 0) {
      if (name !== 'svg' || roots > 0) return bad('SVG harus memiliki satu elemen <svg> sebagai akar.', 'The SVG must have a single <svg> root element.');
      roots++;
    }
    if (selfClose) {
      if (!VOID_OK.has(name) && name !== 'svg' && name !== 'g') return bad('Struktur SVG tidak valid.', 'Invalid SVG structure.');
    } else {
      stack.push(name);
    }
  }
  if (stack.length !== 0 || roots !== 1) return bad('Struktur SVG tidak seimbang.', 'The SVG structure is unbalanced.');
  return { ok: true, svg: s };
}
