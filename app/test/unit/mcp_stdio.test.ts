import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import ts from 'typescript';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { beforeAll, afterAll, describe, expect, it } from 'vitest';

const app = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const cache = path.join(app, 'node_modules', '.cache');
let temp: string;

beforeAll(() => {
  fs.mkdirSync(cache, { recursive: true });
  temp = fs.mkdtempSync(path.join(cache, 'mcp-stdio-'));
  // Niezaleznie od app/dist: CI uruchamia testy przed buildem.
  for (const name of ['mcp/config', 'mcp/sheets-reader', 'mcp/queries', 'mcp/server', 'mcp/audit', 'mcp/cli', 'sheets/dates']) {
    const source = fs.readFileSync(path.join(app, 'src', name + '.ts'), 'utf8');
    const output = path.join(temp, name + '.js');
    fs.mkdirSync(path.dirname(output), { recursive: true });
    fs.writeFileSync(output, ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2023, module: ts.ModuleKind.ESNext } }).outputText);
  }
  fs.writeFileSync(path.join(temp, 'package.json'), '{"type":"module"}');
  fs.writeFileSync(path.join(temp, 'fixture.mjs'), `
    import { serveStdio, StdioServerTransport } from '@modelcontextprotocol/server/stdio';
    import { createMcpServer, stderrAudit } from './mcp/server.js';
    import { auditedTransport } from './mcp/audit.js';
    import { OFFER_FIELDS } from './mcp/queries.js';
    const reader = { read: async sheet => sheet === 'Oferty' ? {
      headers: [...OFFER_FIELDS, 'uzasadnienie_rekomendacji'],
      rows: [{ klucz_oferty: 'a', tytul: 'PRYWATNY-TYTUL', rekomendacja: 'aplikuj', uzasadnienie_rekomendacji: 'Powod' },
        { klucz_oferty: 'dup' }, { klucz_oferty: 'dup' }]
    } : { headers: ['start', 'status'], rows: [{ start: '2026-10-28', status: 'ok' }] } };
    serveStdio(() => createMcpServer(reader), { transport: auditedTransport(new StdioServerTransport(), stderrAudit) });
  `);
});
afterAll(() => {
  const resolved = path.resolve(temp);
  if (!resolved.startsWith(path.resolve(cache) + path.sep)) throw new Error('Nieprawidlowy katalog testowy');
  fs.rmSync(resolved, { recursive: true, force: true });
});

describe('MCP STDIO: rzeczywisty proces i oficjalny klient SDK', () => {
  it('AT-08/MCP-01,06,07,08,10: handshake, lista, stronicowanie i bezpieczny audyt', async () => {
    const client = new Client({ name: 'test-client', version: '1.0.0' });
    const transport = new StdioClientTransport({ command: process.execPath, args: [path.join(temp, 'fixture.mjs')], cwd: os.tmpdir(), stderr: 'pipe' });
    let stderr = '';
    transport.stderr?.on('data', chunk => { stderr += chunk.toString(); });
    try {
      await client.connect(transport);
      const { tools } = await client.listTools();
      expect(tools.map(t => t.name).sort()).toEqual(['get_offer_details', 'get_recent_runs', 'list_offers']);
      expect(tools.every(t => t.annotations?.readOnlyHint)).toBe(true);
      const list = await client.callTool({ name: 'list_offers', arguments: { recommendation: 'aplikuj' } });
      expect(list.isError).not.toBe(true);
      expect(list.structuredContent).toMatchObject({ count: 1 });
      expect(list.content[0]).toMatchObject({ type: 'text', text: JSON.stringify(list.structuredContent) });
      const renamed = await client.callTool({ name: 'list_offers', arguments: { recommendation: 'aplikuj' } });
      expect(renamed.structuredContent).toEqual(list.structuredContent);
      expect(renamed.structuredContent).toMatchObject({ total: 1, offset: 0, has_more: false, next_offset: null });
      const end = await client.callTool({ name: 'list_offers', arguments: { recommendation: 'aplikuj', offset: 1 } });
      expect(end.structuredContent).toMatchObject({ count: 0, total: 1, has_more: false, next_offset: null });
      const details = await client.callTool({ name: 'get_offer_details', arguments: { offer_key: 'a' } });
      expect(details.structuredContent).toMatchObject({ found: true, offer: { uzasadnienie_rekomendacji: 'Powod' } });
      const runs = await client.callTool({ name: 'get_recent_runs', arguments: {} });
      expect(runs.structuredContent).toMatchObject({ count: 1 });
      const duplicate = await client.callTool({ name: 'get_offer_details', arguments: { offer_key: 'dup' } });
      expect(duplicate.isError).toBe(true);
      expect(duplicate.content[0]).toMatchObject({ text: '{"error":"DUPLICATE_OFFER_KEY"}' });
      const invalid = await client.callTool({ name: 'list_offers', arguments: { extra: 'PRYWATNY-ARGUMENT' } });
      expect(invalid.isError).toBe(true);
    } finally { await client.close(); }
    const audit = stderr.trim().split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
    expect(audit).toHaveLength(7);
    expect(audit.filter(r => r.outcome === 'error')).toHaveLength(2);
    expect(audit.every(r => Object.keys(r).sort().join(',') === 'count,duration_ms,outcome,tool')).toBe(true);
    expect(stderr).not.toContain('PRYWATNY');
  }, 15000);

  it('AT-05/MCP-07,08: brak konfiguracji konczy proces bez zasmiecania stdout', () => {
    const result = spawnSync(process.execPath, [path.join(temp, 'mcp/cli.js')], {
      cwd: os.tmpdir(), encoding: 'utf8', timeout: 10000,
      env: { ...process.env, SHEET_ID: '', GOOGLE_SA_FILE: '', GOOGLE_SA_JSON_BASE64: '' },
    });
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr.trim()).toBe('{"error":"INVALID_CONFIG"}');
  });
});
