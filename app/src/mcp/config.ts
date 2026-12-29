import path from 'node:path';
import { z } from 'zod';

const configSchema = z.object({
  SHEET_ID: z.string().regex(/^[\w-]{10,}$/),
  GOOGLE_SA_FILE: z.string().min(1).optional(),
  GOOGLE_SA_JSON_BASE64: z.string().min(1).optional(),
  /** Prywatne notatki z arkusza na liście ofert: domyślnie ukryte przed klientem AI. */
  MCP_NOTATKI: z.enum(['tak', 'nie']).optional(),
}).refine(c => Boolean(c.GOOGLE_SA_FILE) !== Boolean(c.GOOGLE_SA_JSON_BASE64))
  .refine(c => !c.GOOGLE_SA_FILE || path.isAbsolute(c.GOOGLE_SA_FILE));

export type McpConfig = z.infer<typeof configSchema>;
export class McpError extends Error {
  constructor(public readonly code: string) { super(code); }
}

export function readMcpConfig(env: NodeJS.ProcessEnv = process.env): McpConfig {
  const result = configSchema.safeParse(env);
  if (!result.success) throw new McpError('INVALID_CONFIG');
  return result.data;
}
