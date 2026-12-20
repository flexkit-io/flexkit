/**
 * The MCP relay: how a local agent reaches Flexkit without a sign-in of its
 * own.
 *
 * The agent is given a URL on this computer (`http://127.0.0.1:<port>/mcp`)
 * and a key for it. Whatever it sends there is passed on to Flexkit's MCP
 * server with a short-lived token the app gets by exchanging the Studio
 * session it already holds. The token never leaves the main process: the
 * agent only ever holds the key, which stops working when its turn ends. The
 * key reaches the agent in its environment, not its arguments, which other
 * people on the computer could read.
 *
 * With a read-only token the relay passes MCP messages through as they are,
 * and what the agent may do is decided by the token, on the server.
 *
 * With a token that may write, the relay makes every tool call itself. The
 * server asks before it changes anything (MCP elicitation), and the one who
 * answers must be the person, not the agent: so the agent's call waits here
 * while the question is shown in the chat, and the agent never gets to send
 * an answer of its own.
 *
 * A session can also carry a few tools the app serves itself, at `/local`
 * under the same key: see `local-actions.ts`.
 */

import type { CommandSummary } from './command-summary.ts';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Readable } from 'node:stream';
import type { LocalTools } from './local-actions.ts';

/** What the token exchange answered. */
export interface McpGrant {
  token: string;
  /** The MCP URL the token works on. */
  url: string;
  /** When the token stops working, in milliseconds since the epoch. */
  expiresAt: number;
  /** False for a token that may change records, each change after the person approves it. */
  readOnly: boolean;
}

/** The person's answer to a change: `cancel` is no answer (the turn ended, or the question ran out of time). */
export type ApprovalAnswer = 'accept' | 'decline' | 'cancel';

/** A change the server wants approved before it makes it. */
export interface ApprovalRequest {
  /** The tool the agent called. */
  tool: string;
  /** The server's own description of the change. */
  message: string;
  /** For a shell command: what it will do, worked out by the app from the command's text. */
  command?: CommandSummary;
}

/**
 * Calls one tool on Flexkit's MCP server and answers its approval question
 * with `ask`. The real one is in `mcp-call.ts`.
 */
export type ToolCaller = (call: {
  url: string;
  /** The token to send; asked for on every request, since an approval can outlast one. */
  getToken: () => Promise<string>;
  name: string;
  args: unknown;
  ask: (message: string) => Promise<ApprovalAnswer>;
}) => Promise<unknown>;

export interface McpRelaySession {
  /** The URL to give the agent. */
  url: string;
  /** The URL of the tools the app serves itself; null when the session has none. */
  localUrl: string | null;
  /** What the agent must send as its bearer token. */
  key: string;
  /** Ends the session; the key is refused from then on. */
  close: () => void;
}

export interface McpRelay {
  /**
   * Opens a session for one turn in one project. Rejects when no token can be
   * had (signed out, or the feature is off on the server). With `onApproval`
   * the agent may also change records, each change once `onApproval` says the
   * person accepted it; where the server does not allow that, the session is
   * read-only all the same.
   */
  open: (
    projectId: string,
    options?: { onApproval?: (request: ApprovalRequest) => Promise<ApprovalAnswer>; local?: LocalTools }
  ) => Promise<McpRelaySession>;
  shutdown: () => void;
}

interface Session {
  projectId: string;
  onApproval: ((request: ApprovalRequest) => Promise<ApprovalAnswer>) | null;
  local: LocalTools | null;
}

const BODY_LIMIT = 4 * 1024 * 1024;
/** A token this close to its end is replaced before it is used. */
const REFRESH_MARGIN_MS = 30_000;
/** Request headers passed on, besides every `mcp-*` one. */
const FORWARDED_REQUEST_HEADERS = ['accept', 'content-type', 'last-event-id'];
const FORWARDED_RESPONSE_HEADERS = ['content-type', 'cache-control'];

function readBody(request: IncomingMessage): Promise<Buffer | null> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;

    request.on('data', (chunk: Buffer) => {
      size += chunk.length;

      if (size > BODY_LIMIT) {
        resolve(null);
        request.destroy();
      } else {
        chunks.push(chunk);
      }
    });
    request.on('end', () => resolve(Buffer.concat(chunks)));
    request.on('error', () => resolve(null));
  });
}

function refuse(response: ServerResponse, status: number, message: string): void {
  response.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: message }));
}

function isRecord(value: unknown): value is { [key: string]: unknown } {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The session key of a request: `Authorization: Bearer <key>`. */
function keyOf(request: IncomingMessage): string | null {
  const match = /^Bearer ([0-9a-f]{64})$/.exec(request.headers.authorization ?? '');

  return match?.[1] ?? null;
}

export function createMcpRelay({
  getGrant,
  callTool,
  fetchUpstream = fetch,
  now = Date.now,
}: {
  /** Exchanges the app's Studio session for a token for this project; `write` asks for one that may change records. */
  getGrant: (projectId: string, options: { write: boolean }) => Promise<McpGrant>;
  /** Without it no session can change anything. */
  callTool?: ToolCaller;
  fetchUpstream?: typeof fetch;
  now?: () => number;
}): McpRelay {
  const sessions = new Map<string, Session>();
  const grants = new Map<string, Promise<McpGrant>>();
  let listening: Promise<{ server: Server; port: number }> | null = null;

  /** The session's token, exchanged again when the last one is about to end. */
  async function grantFor(session: Session, { fresh = false } = {}): Promise<McpGrant> {
    const write = session.onApproval !== null && callTool !== undefined;
    const cacheKey = `${session.projectId}\0${write ? 'write' : 'read'}`;
    const cached = fresh ? undefined : await grants.get(cacheKey)?.catch(() => undefined);

    if (cached && cached.expiresAt - now() > REFRESH_MARGIN_MS) {
      return cached;
    }

    const next = getGrant(session.projectId, { write });

    grants.set(cacheKey, next);

    return next;
  }

  /**
   * A tool call on a session that may write: made here, so that the server's
   * question about a change goes to the person and never to the agent. The
   * agent's request stays open until the tool has answered.
   */
  async function callForAgent(
    message: { [key: string]: unknown },
    session: Session,
    grant: McpGrant,
    response: ServerResponse
  ): Promise<void> {
    const { onApproval } = session;
    const params = isRecord(message.params) ? message.params : {};
    const { name } = params;
    const answer = (result: unknown): void => {
      if (!response.destroyed) {
        response
          .writeHead(200, { 'Content-Type': 'application/json' })
          .end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }));
      }
    };

    if (!callTool || !onApproval || typeof name !== 'string' || message.id === undefined) {
      refuse(response, 400, 'Not a tool call.');

      return;
    }

    try {
      answer(
        await callTool({
          url: grant.url,
          getToken: async () => (await grantFor(session)).token,
          name,
          args: params.arguments,
          ask: (question) => onApproval({ tool: name, message: question }),
        })
      );
    } catch (error) {
      answer({
        content: [{ type: 'text', text: error instanceof Error ? error.message : 'The tool call failed.' }],
        isError: true,
      });
    }
  }

  async function forward(request: IncomingMessage, body: Buffer, session: Session, retry: boolean): Promise<Response> {
    const grant = await grantFor(session, { fresh: retry });
    const headers = new Headers({ Authorization: `Bearer ${grant.token}` });

    for (const [name, value] of Object.entries(request.headers)) {
      if (typeof value === 'string' && (name.startsWith('mcp-') || FORWARDED_REQUEST_HEADERS.includes(name))) {
        headers.set(name, value);
      }
    }

    const upstream = await fetchUpstream(grant.url, {
      method: request.method,
      headers,
      body: request.method === 'POST' ? new Uint8Array(body) : undefined,
    });

    // The token ended between the check and its use (or the session did): one more try with a new one.
    if (upstream.status === 401 && !retry) {
      await upstream.body?.cancel().catch(() => undefined);

      return forward(request, body, session, true);
    }

    return upstream;
  }

  /**
   * The tools the app serves itself: a plain MCP server, one JSON-RPC message
   * per request. Nothing here goes to Flexkit.
   */
  async function handleLocal(request: IncomingMessage, response: ServerResponse, local: LocalTools): Promise<void> {
    if (request.method !== 'POST') {
      refuse(response, 405, 'Method not allowed');

      return;
    }

    const body = await readBody(request);
    let message: unknown = null;

    try {
      message = body ? JSON.parse(body.toString('utf8')) : null;
    } catch {
      // Answered below.
    }

    if (!isRecord(message) || typeof message.method !== 'string') {
      refuse(response, 400, 'Send one JSON-RPC message.');

      return;
    }

    // A notification has no answer.
    if (message.id === undefined) {
      response.writeHead(202).end();

      return;
    }

    const params = isRecord(message.params) ? message.params : {};
    let result: unknown = {};

    if (message.method === 'initialize') {
      result = {
        protocolVersion: typeof params.protocolVersion === 'string' ? params.protocolVersion : '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'flexkit-local', version: '1.0.0' },
      };
    } else if (message.method === 'tools/list') {
      result = { tools: local.tools };
    } else if (message.method === 'tools/call') {
      // The agent's request stays open while the person decides.
      result = await local.call(typeof params.name === 'string' ? params.name : '', params.arguments);
    }

    if (!response.destroyed) {
      response
        .writeHead(200, { 'Content-Type': 'application/json' })
        .end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }));
    }
  }

  async function handle(request: IncomingMessage, response: ServerResponse, port: number): Promise<void> {
    const key = keyOf(request);
    const session = key ? sessions.get(key) : undefined;

    // Only this computer's agents call the relay: a page in a browser sends an
    // Origin, and a name pointed at 127.0.0.1 sends another Host.
    if (request.headers.host !== `127.0.0.1:${port.toString()}` || request.headers.origin !== undefined) {
      refuse(response, 403, 'Forbidden');

      return;
    }

    const [path] = (request.url ?? '').split('?');

    if (path !== '/mcp' && path !== '/local') {
      refuse(response, 404, 'Not found');

      return;
    }

    if (!session) {
      refuse(response, 401, 'Unauthorized');

      return;
    }

    if (path === '/local') {
      if (session.local) {
        await handleLocal(request, response, session.local);
      } else {
        refuse(response, 404, 'Not found');
      }

      return;
    }

    if (request.method !== 'POST' && request.method !== 'GET' && request.method !== 'DELETE') {
      refuse(response, 405, 'Method not allowed');

      return;
    }

    const body = await readBody(request);

    if (!body) {
      refuse(response, 413, 'Request too large');

      return;
    }

    let upstream: Response;

    try {
      const grant = await grantFor(session);

      if (!grant.readOnly && request.method === 'POST') {
        let message: unknown;

        try {
          message = JSON.parse(body.toString('utf8'));
        } catch {
          message = null;
        }

        // One message at a time, so a tool call cannot ride along in a batch.
        if (!isRecord(message)) {
          refuse(response, 400, 'Send one JSON-RPC message.');

          return;
        }

        if (message.method === 'tools/call') {
          await callForAgent(message, session, grant, response);

          return;
        }

        // Passed on as it was read here, so the server reads the same message.
        upstream = await forward(request, Buffer.from(JSON.stringify(message)), session, false);
      } else {
        upstream = await forward(request, body, session, false);
      }
    } catch {
      refuse(response, 502, 'Flexkit could not be reached.');

      return;
    }

    const headers: { [name: string]: string } = {};

    upstream.headers.forEach((value, name) => {
      if (name.startsWith('mcp-') || FORWARDED_RESPONSE_HEADERS.includes(name)) {
        headers[name] = value;
      }
    });
    response.writeHead(upstream.status, headers);

    if (!upstream.body) {
      response.end();

      return;
    }

    const stream = Readable.fromWeb(upstream.body as Parameters<typeof Readable.fromWeb>[0]);

    // The agent going away ends the request to Flexkit too.
    response.on('close', () => stream.destroy());
    stream.on('error', () => response.destroy());
    stream.pipe(response);
  }

  function listen(): Promise<{ server: Server; port: number }> {
    listening ??= new Promise((resolve, reject) => {
      const server = createServer((request, response) => {
        const { port } = server.address() as AddressInfo;

        void handle(request, response, port).catch(() => {
          if (!response.headersSent) {
            refuse(response, 500, 'The relay failed.');
          } else {
            response.destroy();
          }
        });
      });

      server.on('error', reject);
      // Loopback only, on a port the system picks.
      server.listen(0, '127.0.0.1', () => resolve({ server, port: (server.address() as AddressInfo).port }));
    });

    return listening;
  }

  return {
    open: async (projectId, { onApproval, local } = {}) => {
      const session: Session = { projectId, onApproval: onApproval ?? null, local: local ?? null };

      // No token, no session: the turn then runs without Flexkit's tools.
      await grantFor(session);

      const { port } = await listen();
      const key = randomBytes(32).toString('hex');

      sessions.set(key, session);

      return {
        url: `http://127.0.0.1:${port.toString()}/mcp`,
        localUrl: local ? `http://127.0.0.1:${port.toString()}/local` : null,
        key,
        close: () => {
          sessions.delete(key);
        },
      };
    },
    shutdown: () => {
      sessions.clear();
      void listening?.then(({ server }) => {
        server.closeAllConnections();
        server.close();
      });
      listening = null;
    },
  };
}

/**
 * The token exchange: the app's Studio session for a short-lived MCP token
 * for one project (`POST /api/me/mcp-token` on the platform). Asked for one
 * that may write, a platform that does not give those (403) is asked for a
 * read-only one instead.
 */
export function createGrantExchange({
  origin,
  getSessionToken,
  fetchPlatform = fetch,
}: {
  /** The platform's origin, `https://flexkit.io`. */
  origin: string;
  getSessionToken: () => Promise<string>;
  fetchPlatform?: typeof fetch;
}): (projectId: string, options?: { write: boolean }) => Promise<McpGrant> {
  return async function exchange(projectId, { write } = { write: false }): Promise<McpGrant> {
    const sessionToken = await getSessionToken();

    if (!sessionToken) {
      throw new Error('Not signed in to Flexkit.');
    }

    const response = await fetchPlatform(`${origin}/api/me/mcp-token`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${sessionToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(write ? { projectId, write: true } : { projectId }),
    });

    if (write && response.status === 403) {
      return exchange(projectId, { write: false });
    }

    if (!response.ok) {
      throw new Error(`The token exchange answered ${response.status.toString()}.`);
    }

    const data = (await response.json()) as { expiresAt?: unknown; readOnly?: unknown; token?: unknown; url?: unknown };
    const expiresAt = typeof data.expiresAt === 'string' ? Date.parse(data.expiresAt) : Number.NaN;

    // The token is sent only to the platform's own MCP host, over TLS.
    if (
      typeof data.token !== 'string' ||
      typeof data.url !== 'string' ||
      Number.isNaN(expiresAt) ||
      !isPlatformMcpUrl(data.url, origin)
    ) {
      throw new Error('The token exchange answered something unexpected.');
    }

    // Only a platform that says so, to an app that asked, gives a token that may write.
    return { token: data.token, url: data.url, expiresAt, readOnly: !(write && data.readOnly === false) };
  };
}

/** True for an https URL on the `mcp.` host of the platform the app is built for. */
export function isPlatformMcpUrl(value: string, origin: string): boolean {
  try {
    const url = new URL(value);

    return url.protocol === 'https:' && url.hostname === `mcp.${new URL(origin).hostname}`;
  } catch {
    return false;
  }
}
