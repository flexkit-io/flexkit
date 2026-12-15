/**
 * The MCP relay: how a local agent reaches Flexkit without a sign-in of its
 * own.
 *
 * The agent is given a URL on this computer (`http://127.0.0.1:<port>/<secret>/mcp`).
 * Whatever it sends there is passed on to Flexkit's MCP server with a
 * short-lived token the app gets by exchanging the Studio session it already
 * holds. The token never leaves the main process: the agent only ever sees
 * the loopback URL, which stops working when its turn ends.
 *
 * The relay passes MCP messages through as they are. What the agent may do is
 * decided by the token (one project, read-only), on the server.
 */

import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Readable } from 'node:stream';

/** What the token exchange answered. */
export interface McpGrant {
  token: string;
  /** The MCP URL the token works on. */
  url: string;
  /** When the token stops working, in milliseconds since the epoch. */
  expiresAt: number;
}

export interface McpRelaySession {
  /** The URL to give the agent. */
  url: string;
  /** Ends the session; the URL answers 404 from then on. */
  close: () => void;
}

export interface McpRelay {
  /** Opens a session for one turn in one project. Rejects when no token can be had (signed out, or the feature is off on the server). */
  open: (projectId: string) => Promise<McpRelaySession>;
  shutdown: () => void;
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

export function createMcpRelay({
  getGrant,
  fetchUpstream = fetch,
  now = Date.now,
}: {
  /** Exchanges the app's Studio session for a token for this project. */
  getGrant: (projectId: string) => Promise<McpGrant>;
  fetchUpstream?: typeof fetch;
  now?: () => number;
}): McpRelay {
  const sessions = new Map<string, { projectId: string }>();
  const grants = new Map<string, Promise<McpGrant>>();
  let listening: Promise<{ server: Server; port: number }> | null = null;

  /** The project's token, exchanged again when the last one is about to end. */
  async function grantFor(projectId: string, { fresh = false } = {}): Promise<McpGrant> {
    const cached = fresh ? undefined : await grants.get(projectId)?.catch(() => undefined);

    if (cached && cached.expiresAt - now() > REFRESH_MARGIN_MS) {
      return cached;
    }

    const next = getGrant(projectId);

    grants.set(projectId, next);

    return next;
  }

  async function forward(request: IncomingMessage, body: Buffer, projectId: string, retry: boolean): Promise<Response> {
    const grant = await grantFor(projectId, { fresh: retry });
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

      return forward(request, body, projectId, true);
    }

    return upstream;
  }

  async function handle(request: IncomingMessage, response: ServerResponse, port: number): Promise<void> {
    const [, secret, tail, ...rest] = (request.url ?? '').split('?')[0]?.split('/') ?? [];
    const session = secret ? sessions.get(secret) : undefined;

    // Only this computer's agents call the relay: a page in a browser sends an
    // Origin, and a name pointed at 127.0.0.1 sends another Host.
    if (request.headers.host !== `127.0.0.1:${port.toString()}` || request.headers.origin !== undefined) {
      refuse(response, 403, 'Forbidden');

      return;
    }

    if (!session || tail !== 'mcp' || rest.length > 0) {
      refuse(response, 404, 'Not found');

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
      upstream = await forward(request, body, session.projectId, false);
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
    open: async (projectId) => {
      // No token, no session: the turn then runs without Flexkit's tools.
      await grantFor(projectId);

      const { port } = await listen();
      const secret = randomBytes(32).toString('hex');

      sessions.set(secret, { projectId });

      return {
        url: `http://127.0.0.1:${port.toString()}/${secret}/mcp`,
        close: () => {
          sessions.delete(secret);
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
 * The token exchange: the app's Studio session for a short-lived, read-only
 * MCP token for one project (`POST /api/me/mcp-token` on the platform).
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
}): (projectId: string) => Promise<McpGrant> {
  return async (projectId) => {
    const sessionToken = await getSessionToken();

    if (!sessionToken) {
      throw new Error('Not signed in to Flexkit.');
    }

    const response = await fetchPlatform(`${origin}/api/me/mcp-token`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${sessionToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId }),
    });

    if (!response.ok) {
      throw new Error(`The token exchange answered ${response.status.toString()}.`);
    }

    const data = (await response.json()) as { expiresAt?: unknown; token?: unknown; url?: unknown };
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

    return { token: data.token, url: data.url, expiresAt };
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
