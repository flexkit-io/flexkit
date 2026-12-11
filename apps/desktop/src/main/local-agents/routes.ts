/**
 * The routes the main process answers itself for local agents:
 * `/api/flexkit/<projectId>/local-agent/*`. They sit under the Studio's API
 * prefix so the Studio reaches them like any project route (same origin, same
 * stream reader), but they never leave the machine: the BFF does not see them.
 *
 * This file has no imports on purpose: it holds the decision of what stays
 * local and what is proxied, and is tested without Electron.
 */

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

/**
 * Answers the local agent routes. For now only `GET /status`, which lets the
 * Studio confirm the routes are there; agents, chats and streams come next.
 */
export function createLocalAgentHandler({ protocol }: { protocol: number }): LocalAgentHandler {
  return (request, route) => {
    if (route.path !== '/status') {
      return Promise.resolve(json({ error: 'Not found' }, 404));
    }

    if (request.method !== 'GET') {
      return Promise.resolve(json({ error: 'Method not allowed' }, 405, { Allow: 'GET' }));
    }

    return Promise.resolve(json({ protocol }));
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
