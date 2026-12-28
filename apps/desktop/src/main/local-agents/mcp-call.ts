/**
 * One tool call on Flexkit's MCP server, made by the app itself for a local
 * agent that may change records (see `relay.ts`).
 *
 * The server asks before it changes anything: on protocol 2026-07-28 the tool
 * answers `input_required` with the question, and the call is sent again with
 * the answer. The MCP client library does those rounds; the question goes to
 * `ask`, which shows it to the person in the chat.
 */

import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import type { ToolCaller } from './relay.ts';

/** The server keeps a question open for ten minutes; the call is given a little longer than that. */
const CALL_TIMEOUT_MS = 11 * 60 * 1000;

export const callToolWithApproval: ToolCaller = async ({ url, getToken, name, args, ask }) => {
  const client = new Client(
    { name: 'flexkit-desktop', version: '1.0.0' },
    { capabilities: { elicitation: {} }, versionNegotiation: { mode: { pin: '2026-07-28' } } }
  );

  client.setRequestHandler('elicitation/create', async (request) => {
    const { message } = request.params as { message?: unknown };
    const action = await ask(typeof message === 'string' ? message : '');

    return action === 'accept' ? { action, content: {} } : { action };
  });

  const transport = new StreamableHTTPClientTransport(new URL(url), {
    fetch: async (input, init) => {
      const headers = new Headers(init?.headers);

      headers.set('Authorization', `Bearer ${await getToken()}`);

      return fetch(input, { ...init, headers });
    },
  });

  try {
    await client.connect(transport);

    return await client.callTool(
      { name, arguments: typeof args === 'object' && args !== null ? (args as { [key: string]: unknown }) : {} },
      { timeout: CALL_TIMEOUT_MS }
    );
  } finally {
    await client.close().catch(() => undefined);
  }
};
