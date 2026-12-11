/**
 * The routes the main process answers itself for local agents:
 * `/api/flexkit/<projectId>/local-agent/*`. They sit under the Studio's API
 * prefix so the Studio reaches them like any project route (same origin, same
 * stream reader), but they never leave the machine: the BFF does not see them.
 *
 * Nothing here needs Electron: this file holds the decision of what stays
 * local and what is proxied, and is tested without it.
 */

import { LocalAgentRefusal } from './service.ts';
import type { LocalAgentService, LocalAgentStatus } from './service.ts';

const API_PREFIX = '/api/flexkit/';
const LOCAL_AGENT_SEGMENT = 'local-agent';
/** A project id as the BFF accepts it. `-` is the account API, never a project. */
const PROJECT_ID = /^[A-Za-z0-9_-]{1,64}$/;

const NO_STORE = { 'Cache-Control': 'no-store' };

export interface LocalAgentRoute {
  projectId: string;
  /** The path after `/local-agent`: `''`, or `/status` and deeper. */
  path: string;
}

/** The local agent route a pathname names, or null for every path the BFF keeps. */
export function matchLocalAgentPath(pathname: string): LocalAgentRoute | null {
  if (!pathname.startsWith(API_PREFIX)) {
    return null;
  }

  const [projectId, segment, ...rest] = pathname.slice(API_PREFIX.length).split('/');

  if (projectId === undefined || projectId === '-' || !PROJECT_ID.test(projectId) || segment !== LOCAL_AGENT_SEGMENT) {
    return null;
  }

  return { projectId, path: rest.length > 0 ? `/${rest.join('/')}` : '' };
}

function json(body: unknown, status = 200, headers: { [name: string]: string } = {}): Response {
  return Response.json(body, { status, headers: { ...NO_STORE, ...headers } });
}

export type LocalAgentHandler = (request: Request, route: LocalAgentRoute) => Promise<Response>;

function methodNotAllowed(allow: string): Response {
  return json({ error: 'Method not allowed' }, 405, { Allow: allow });
}

function notFound(): Response {
  return json({ error: 'Not found' }, 404);
}

async function readBody(request: Request): Promise<{ [key: string]: unknown } | null> {
  try {
    const body: unknown = await request.json();

    return typeof body === 'object' && body !== null && !Array.isArray(body) ? (body as { [key: string]: unknown }) : null;
  } catch {
    return null;
  }
}

/** An agent's new state, 404 for one the app does not know, 409 with the reason for a refusal. */
async function agentChange(change: () => Promise<LocalAgentStatus | null>): Promise<Response> {
  try {
    const agent = await change();

    return agent ? json({ agent }) : notFound();
  } catch (error) {
    if (error instanceof LocalAgentRefusal) {
      return json({ error: error.message }, 409);
    }

    throw error;
  }
}

/**
 * Answers the local agent routes:
 *
 * - `GET /status`: the routes are there, and their version.
 * - `GET /agents`: every agent the app knows and its state on this computer (`?fresh=1` skips the cache).
 * - `PUT /agents/<id>` with `{ enabled }`: the person turns an agent on or off.
 * - `POST /agents/<id>/path` with `{ action: 'choose' | 'reset' }`: pick the program in a system dialog, or go back to the lookup.
 *
 * The routes sit under a project like the rest of the API, but agents and
 * their settings belong to the computer, so the project plays no part yet.
 */
export function createLocalAgentHandler({
  protocol,
  agents,
}: {
  protocol: number;
  agents: LocalAgentService;
}): LocalAgentHandler {
  return async (request, route) => {
    const [, section, id, action, ...rest] = route.path.split('/');

    if (route.path === '/status') {
      return request.method === 'GET' ? json({ protocol }) : methodNotAllowed('GET');
    }

    if (section !== 'agents' || rest.length > 0) {
      return notFound();
    }

    if (id === undefined) {
      if (request.method !== 'GET') {
        return methodNotAllowed('GET');
      }

      const fresh = new URL(request.url).searchParams.get('fresh') === '1';

      return json({ agents: await agents.list({ fresh }) });
    }

    if (id === '') {
      return notFound();
    }

    if (action === undefined) {
      if (request.method !== 'PUT') {
        return methodNotAllowed('PUT');
      }

      const body = await readBody(request);

      if (typeof body?.enabled !== 'boolean') {
        return json({ error: 'Expected { "enabled": true | false }' }, 400);
      }

      const { enabled } = body;

      return agentChange(() => agents.setEnabled(id, enabled));
    }

    if (action !== 'path') {
      return notFound();
    }

    if (request.method !== 'POST') {
      return methodNotAllowed('POST');
    }

    const body = await readBody(request);

    if (body?.action === 'choose') {
      return agentChange(() => agents.choosePath(id));
    }

    if (body?.action === 'reset') {
      return agentChange(() => agents.resetPath(id));
    }

    return json({ error: 'Expected { "action": "choose" | "reset" }' }, 400);
  };
}

/** The Studio's API handler with the local agent routes answered first; every other path goes to the BFF untouched. */
export function withLocalAgentRoutes(
  handleApi: (request: Request) => Promise<Response>,
  handleLocalAgent: LocalAgentHandler
): (request: Request) => Promise<Response> {
  return (request) => {
    const route = matchLocalAgentPath(new URL(request.url).pathname);

    return route ? handleLocalAgent(request, route) : handleApi(request);
  };
}
