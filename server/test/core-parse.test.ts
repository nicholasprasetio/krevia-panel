import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { z } from 'zod';
import { HttpError, localizeBilingual, parse } from '../src/core/http.ts';
import { zPassword, zSystemUsername } from '../src/core/validators.ts';

const req = (lang: string) => ({ headers: { 'accept-language': lang } }) as any;
const schema = z.object({
  name: z.string().refine((v) => v.length > 3, { message: 'Minimal 4 karakter. / At least 4 characters.' }),
  note: z.string().refine((v) => v !== 'x', { message: 'Hanya satu bahasa' }),
});

function fieldsOf(fn: () => unknown): Record<string, string> {
  try {
    fn();
  } catch (e) {
    assert.ok(e instanceof HttpError);
    assert.equal(e.status, 400);
    return (e.details as { fields: Record<string, string> }).fields;
  }
  throw new Error('expected a validation error');
}

describe('core parse() localisation', () => {
  it('splits bilingual "Indonesia / English" messages by request locale', () => {
    assert.equal(fieldsOf(() => parse(schema, { name: 'ab', note: 'ok' }, req('id-ID'))).name, 'Minimal 4 karakter.');
    assert.equal(fieldsOf(() => parse(schema, { name: 'ab', note: 'ok' }, req('en-US'))).name, 'At least 4 characters.');
    assert.equal(fieldsOf(() => parse(schema, { name: 'ab', note: 'ok' })).name, 'Minimal 4 karakter.');
  });

  it('uses the web client UI language, else the profile locale, else the header', () => {
    const body = { name: 'ab', note: 'ok' };
    const web = { headers: { 'accept-language': 'en', 'x-kp-client': 'web' }, user: { locale: 'id' } } as any;
    assert.equal(fieldsOf(() => parse(schema, body, web)).name, 'At least 4 characters.');
    const browser = { headers: { 'accept-language': 'id-ID' }, user: { locale: 'en' } } as any;
    assert.equal(fieldsOf(() => parse(schema, body, browser)).name, 'At least 4 characters.');
    const noHeader = { headers: { 'x-kp-client': 'test' }, user: { locale: 'en' } } as any;
    assert.equal(fieldsOf(() => parse(schema, body, noHeader)).name, 'At least 4 characters.');
  });

  it('leaves messages without the separator unchanged', () => {
    assert.equal(fieldsOf(() => parse(schema, { name: 'abcd', note: 'x' }, req('en'))).note, 'Hanya satu bahasa');
    assert.equal(localizeBilingual('a / b / c', 'en'), 'a / b / c');
    assert.equal(localizeBilingual('/home/user', 'en'), '/home/user');
    assert.equal(localizeBilingual('Contoh: tokosaya.com / Invalid domain, e.g. example.com', 'en'), 'Invalid domain, e.g. example.com');
  });

  it('localises core validators messages', () => {
    const f = fieldsOf(() => parse(z.object({ u: zSystemUsername, p: zPassword }), { u: '1', p: 'a' }, req('en')));
    assert.ok(f.u && !f.u.includes(' / ') && /letters/.test(f.u), f.u);
    assert.ok(f.p && !f.p.includes(' / '), f.p);
    const g = fieldsOf(() => parse(z.object({ u: zSystemUsername }), { u: '1' }, req('id')));
    assert.ok(g.u && !g.u.includes(' / ') && /huruf/.test(g.u), g.u);
  });
});

describe('core parse() natural zod messages', () => {
  const s = z.object({
    max: z.number().max(1000),
    min: z.number().min(1),
    gt: z.number().gt(0),
    name: z.string().min(3).max(10),
    req: z.string().min(1),
    code: z.string().length(4),
    list: z.array(z.string()).max(1),
    some: z.array(z.string()).min(1),
    num: z.number(),
    int: z.number().int(),
    missing: z.string(),
    kind: z.enum(['a', 'b']),
  });
  const bad = { max: 2000, min: 0, gt: 0, name: 'ab', req: '', code: 'abc', list: ['x', 'y'], some: [], num: 'q', int: 1.5, kind: 'z' };

  it('reads naturally in Indonesian', () => {
    const f = fieldsOf(() => parse(s, bad, req('id')));
    assert.equal(f.max, 'Maksimal 1.000');
    assert.equal(f.min, 'Minimal 1');
    assert.equal(f.gt, 'Harus lebih dari 0');
    assert.equal(f.name, 'Minimal 3 karakter');
    assert.equal(f.req, 'Wajib diisi');
    assert.equal(f.code, 'Harus tepat 4 karakter');
    assert.equal(f.list, 'Maksimal 1 item');
    assert.equal(f.some, 'Isi minimal satu');
    assert.equal(f.num, 'Harus berupa angka');
    assert.equal(f.int, 'Harus berupa bilangan bulat');
    assert.equal(f.missing, 'Wajib diisi');
    assert.equal(f.kind, 'Pilih salah satu: a, b');
    for (const v of Object.values(f)) assert.ok(!/diharapkan|Terlalu|number|string/.test(v), v);
  });

  it('reads naturally in English', () => {
    const f = fieldsOf(() => parse(s, { ...bad, name: 'abcdefghijkl' }, req('en')));
    assert.equal(f.max, 'Must be 1,000 or less');
    assert.equal(f.min, 'Must be 1 or more');
    assert.equal(f.name, 'At most 10 characters');
    assert.equal(f.req, 'Required');
    assert.equal(f.list, 'At most 1 item');
    assert.equal(f.num, 'Must be a number');
    assert.equal(f.missing, 'Required');
    assert.equal(f.kind, 'Choose one of: a, b');
  });

  it('keeps explicit schema messages', () => {
    const f = fieldsOf(() => parse(z.object({ n: z.number().max(5, { message: 'Kecil saja / Keep it small' }) }), { n: 9 }, req('en')));
    assert.equal(f.n, 'Keep it small');
  });
});
