import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { readStatements } from '../src/modules/databases/restore.ts';

async function collect(sql: string, dialect: 'mysql' | 'postgresql') {
  const dir = mkdtempSync(join(tmpdir(), 'kp-rs-'));
  try {
    const f = join(dir, 'd.sql');
    writeFileSync(f, sql);
    const out: string[] = [];
    for await (const s of readStatements(f, dialect, 1 << 20)) out.push(s);
    return out;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('restore statement reader', () => {
  it('skips pg_dump 18 psql meta-commands (\\restrict / \\unrestrict) that follow header comments', async () => {
    const sql = ['--', '-- PostgreSQL database dump', '--', '', '\\restrict AbC123xyz', '', "SET client_encoding = 'UTF8';", 'CREATE TABLE t (a int);', 'COPY public.t (a) FROM stdin;', '1', '2', '\\.', '', '\\unrestrict AbC123xyz', ''].join('\n');
    const st = await collect(sql, 'postgresql');
    assert.ok(st.every((s) => !s.includes('restrict')), st.join('|'));
    assert.ok(st.some((s) => /CREATE TABLE t/.test(s)));
    assert.ok(st.some((s) => /^INSERT INTO public\.t/.test(s)));
  });

  it('turns a COPY block that follows the pg_dump "Data for Name" comment into INSERTs (real restore bug)', async () => {
    const sql = ['CREATE TABLE t (a int, b text);', '', '--', '-- Data for Name: t; Type: TABLE DATA; Schema: public; Owner: -', '--', '', 'COPY public.t (a, b) FROM stdin;', '1\tone', '2\ttwo', '\\.', '', ''].join('\n');
    const st = await collect(sql, 'postgresql');
    assert.ok(!st.some((s) => /FROM stdin/i.test(s)), st.join('|'));
    assert.equal(st.filter((s) => /^INSERT INTO public\.t/.test(s)).length, 1, st.join('|'));
  });
});
