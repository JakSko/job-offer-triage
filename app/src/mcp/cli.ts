import { serveStdio, StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { McpError, readMcpConfig } from './config.js';
import { createSheetsReader } from './sheets-reader.js';
import { createMcpServer, stderrAudit } from './server.js';
import { auditedTransport } from './audit.js';

try {
  const config = readMcpConfig();
  const reader = createSheetsReader(config);
  const handle = serveStdio(() => createMcpServer(reader, { includeNotes: config.MCP_NOTATKI === 'tak' }), {
    transport: auditedTransport(new StdioServerTransport(), stderrAudit),
    onerror: () => { process.stderr.write('{"error":"MCP_PROTOCOL_ERROR"}\n'); },
  });
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => { void handle.close().finally(() => { process.exitCode = 0; }); });
  }
} catch (error) {
  process.stderr.write(JSON.stringify({ error: error instanceof McpError ? error.code : 'MCP_START_FAILED' }) + '\n');
  process.exitCode = 1;
}
