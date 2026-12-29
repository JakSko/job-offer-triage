import type { Transport, JSONRPCMessage } from '@modelcontextprotocol/server';
import type { Audit } from './server.js';

const tools = new Set(['list_offers', 'get_offer_details', 'get_recent_runs']);
/** Rejestruje rowniez wywolania odrzucone przez walidacje SDK, bez argumentow i tresci odpowiedzi. */
export function auditedTransport(inner: Transport, audit: Audit): Transport {
  const pending = new Map<string | number, { tool: string; start: number }>();
  const wrapper: Transport = {
    async start() {
      inner.onmessage = (message, extra) => {
        if ('method' in message && message.method === 'tools/call' && 'id' in message) {
          const name = (message.params as { name?: unknown } | undefined)?.name;
          pending.set(message.id, { tool: typeof name === 'string' && tools.has(name) ? name : 'unknown', start: Date.now() });
        }
        wrapper.onmessage?.(message, extra);
      };
      inner.onerror = error => wrapper.onerror?.(error);
      inner.onclose = () => { pending.clear(); wrapper.onclose?.(); };
      await inner.start();
    },
    async send(message: JSONRPCMessage, options) {
      if ('id' in message && message.id !== null && message.id !== undefined && !('method' in message)) {
        const call = pending.get(message.id);
        if (call) {
          pending.delete(message.id);
          const result = 'result' in message ? message.result : undefined;
          const data = result?.structuredContent as { count?: number; found?: boolean } | undefined;
          audit({ tool: call.tool, duration_ms: Date.now() - call.start,
            outcome: 'error' in message || result?.isError ? 'error' : 'ok',
            count: typeof data?.count === 'number' ? data.count : data?.found ? 1 : 0 });
        }
      }
      await inner.send(message, options);
    },
    async close() { pending.clear(); await inner.close(); },
  };
  return wrapper;
}
