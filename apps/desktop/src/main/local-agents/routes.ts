/**
 * The routes the main process answers itself for local agents:
 * `/api/flexkit/<projectId>/local-agent/*`. They sit under the Studio's API
 * prefix so the Studio reaches them like any project route (same origin, same
 * stream reader), but they never leave the machine: the BFF does not see them.
 *
 * Nothing here needs Electron: this file holds the decision of what stays
 * local and what is proxied, and is tested without it.
 */

import type { LocalAgentChats } from './chats.ts';
import type { LocalAgentFolders } from './folders.ts';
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

    return typeof body === 'object' && body !== null && !Array.isArray(body)
      ? (body as { [key: string]: unknown })
      : null;
  } catch {
    return null;
  }
}

/** The answer under `key`, 404 for something the app does not know, 409 with the reason for a refusal. */
async function answer<T>(action: () => Promise<T | null>, wrap: (value: T) => unknown): Promise<Response> {
  try {
    const value = await action();

    return value === null ? notFound() : json(wrap(value));
  } catch (error) {
    if (error instanceof LocalAgentRefusal) {
      return json({ error: error.message }, 409);
    }

    throw error;
  }
}

function agentChange(change: () => Promise<LocalAgentStatus | null>): Promise<Response> {
  return answer(change, (agent) => ({ agent }));
}

/**
 * The chat routes mirror the cloud chat API under `/agent/chats`, so the
 * Studio's chat page talks to either with the same code:
 *
 * - `GET /chats`: the project's chats on this computer, the latest first.
 * - `POST /chats` with `{ message: { content }, modelId }`: a new chat and its first turn. The model id is
 *   `local-agent/<agent>`, or `local-agent/<agent>/<model>:<effort>` for a model and effort the person picked.
 * - `GET /chats/<id>`: the chat and its messages (`?view=status` for the short form the page polls).
 * - `PATCH /chats/<id>` with `{ title }`: renames the chat. `DELETE /chats/<id>`: stops its turn and deletes it
 *   from this computer. The copy on Flexkit is the Studio's to rename or delete.
 * - `POST /chats/<id>/messages` (or `/follow-ups`) with `{ content, modelId?, history?, title? }`: the next
 *   turn, with another model, effort or agent when one is named. `history` is the chat as Flexkit has it: its
 *   messages that are not here yet are added, and a chat that is not here at all is created from it.
 * - `GET /chats/<id>/stream?workflowRunId=&startIndex=`: the turn's stream.
 * - `POST /chats/<id>/stop`: stops the running turn.
 * - `POST /chats/<id>/approvals/<approvalId>` with `{ decision: 'approve' | 'decline' }`: the person's answer to a
 *   change the agent is waiting to make.
 */
/**
 * A message with an image request. Images are made by Flexkit's image models,
 * so the Studio sends such a message to a cloud model; one that still gets
 * here is refused.
 */
function unsupported(message: { [key: string]: unknown } | null): Response | null {
  return message?.imageGeneration !== undefined && message.imageGeneration !== null
    ? json({ error: 'Local agents cannot create images. Pick a cloud model for this message.' }, 409)
    : null;
}

async function handleChats(
  request: Request,
  projectId: string,
  chats: LocalAgentChats,
  [id, action, ...rest]: string[]
): Promise<Response> {
  const { method } = request;

  if (id !== undefined && id !== '' && action === 'approvals' && rest.length === 1) {
    if (method !== 'POST') {
      return methodNotAllowed('POST');
    }

    const body = await readBody(request);

    return answer(
      () => chats.decide(projectId, id, rest[0] ?? '', body?.decision),
      (decided) => decided
    );
  }

  if (rest.length > 0 || id === '') {
    return notFound();
  }

  if (id === undefined) {
    if (method === 'GET') {
      return json({ chats: await chats.list(projectId) });
    }

    if (method !== 'POST') {
      return methodNotAllowed('GET, POST');
    }

    const body = await readBody(request);
    const message =
      typeof body?.message === 'object' && body.message !== null ? (body.message as { [key: string]: unknown }) : null;
    const content = message?.content;

    return (
      unsupported(message) ??
      answer(
        () => chats.start(projectId, { content, modelId: body?.modelId, attachments: message?.attachments }),
        (started) => started
      )
    );
  }

  if (action === undefined) {
    if (method === 'PATCH') {
      const body = await readBody(request);

      return answer(
        () => chats.rename(projectId, id, body?.title),
        (renamed) => renamed
      );
    }

    if (method === 'DELETE') {
      return answer(
        () => chats.remove(projectId, id),
        (removed) => removed
      );
    }

    if (method !== 'GET') {
      return methodNotAllowed('GET, PATCH, DELETE');
    }

    return new URL(request.url).searchParams.get('view') === 'status'
      ? answer(
          () => chats.status(projectId, id),
          (status) => status
        )
      : answer(
          () => chats.detail(projectId, id),
          (detail) => detail
        );
  }

  if (action === 'stream') {
    if (method !== 'GET') {
      return methodNotAllowed('GET');
    }

    const params = new URL(request.url).searchParams;
    const startIndex = Number(params.get('startIndex') ?? '0');

    if (!Number.isSafeInteger(startIndex) || startIndex < 0) {
      return json({ error: 'Expected startIndex to be a whole number' }, 400);
    }

    return chats.stream(id, params.get('workflowRunId') ?? '', startIndex) ?? notFound();
  }

  if (action !== 'messages' && action !== 'follow-ups' && action !== 'stop') {
    return notFound();
  }

  if (method !== 'POST') {
    return methodNotAllowed('POST');
  }

  if (action === 'stop') {
    return answer(
      () => chats.stop(projectId, id),
      (stopped) => stopped
    );
  }

  const body = await readBody(request);

  // A follow-up to a finished turn starts the next one; during a turn it is refused, as local agents take one message at a time.
  return (
    unsupported(body) ??
    answer(
      () =>
        chats.send(projectId, id, {
          content: body?.content,
          modelId: body?.modelId,
          attachments: body?.attachments,
          history: body?.history,
          title: body?.title,
        }),
      (turn) => (action === 'follow-ups' ? { turn } : turn)
    )
  );
}

/**
 * Answers the local agent routes:
 *
 * - `GET /status`: the routes are there, and their version.
 * - `GET /agents`: every agent the app knows and its state on this computer (`?fresh=1` skips the cache).
 * - `PUT /agents/<id>` with `{ enabled }`: the person turns an agent on or off.
 * - `POST /agents/<id>/path` with `{ action: 'choose' | 'reset' }`: pick the program in a system dialog, or go back to the lookup.
 * - `POST /agents/<id>/sign-in` with `{ action: 'start' | 'cancel' }`: run the program's own sign-in, which opens
 *   the person's browser, or stop it. `signingIn` and `signedIn` in the agent's state say how it goes.
 * - `POST /agents/<id>/update`: run the program's own update. `updating` and `newVersion` in the agent's state say
 *   how it goes.
 * - `GET /folders`: the folders on this computer agents may read in this project, and whether they may ask to
 *   change files and run commands (`actions`).
 * - `POST /folders` with `{ action: 'add' }`: pick one more in a system dialog. With
 *   `{ action: 'remove', folder }`: stop sharing one. With `{ action: 'set-actions', enabled }`: turn the asking
 *   on or off. With `{ action: 'set-keep-local', enabled }`: keep the project's local chats on this computer
 *   instead of saving them to Flexkit (`keepLocal`). A folder is never added by a path from the page.
 * - `/chats…`: chats with an agent, see `handleChats`.
 *
 * The routes sit under a project like the rest of the API, but agents and
 * their settings belong to the computer, so the project plays no part yet.
 */
export function createLocalAgentHandler({
  protocol,
  agents,
  chats,
  folders,
}: {
  protocol: number;
  agents: LocalAgentService;
  chats: LocalAgentChats;
  folders: LocalAgentFolders;
}): LocalAgentHandler {
  return async (request, route) => {
    const [, section, id, action, ...rest] = route.path.split('/');

    if (route.path === '/status') {
      return request.method === 'GET' ? json({ protocol }) : methodNotAllowed('GET');
    }

    if (route.path === '/folders') {
      const access = async (): Promise<{ actions: boolean; folders: string[]; keepLocal: boolean }> => ({
        actions: await folders.actions(route.projectId),
        folders: await folders.list(route.projectId),
        keepLocal: await folders.keepLocal(route.projectId),
      });

      if (request.method === 'GET') {
        return json(await access());
      }

      if (request.method !== 'POST') {
        return methodNotAllowed('GET, POST');
      }

      const body = await readBody(request);

      if (body?.action === 'add') {
        return answer(
          async () => {
            await folders.add(route.projectId);

            return access();
          },
          (changed) => changed
        );
      }

      if (body?.action === 'remove' && typeof body.folder === 'string') {
        await folders.remove(route.projectId, body.folder);

        return json(await access());
      }

      if (body?.action === 'set-actions' && typeof body.enabled === 'boolean') {
        await folders.setActions(route.projectId, body.enabled);

        return json(await access());
      }

      if (body?.action === 'set-keep-local' && typeof body.enabled === 'boolean') {
        await folders.setKeepLocal(route.projectId, body.enabled);

        return json(await access());
      }

      return json(
        {
          error:
            'Expected { "action": "add" }, { "action": "remove", "folder" }, { "action": "set-actions", "enabled" } or { "action": "set-keep-local", "enabled" }',
        },
        400
      );
    }

    if (section === 'chats') {
      return handleChats(request, route.projectId, chats, route.path.split('/').slice(2));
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

    if (action !== 'path' && action !== 'sign-in' && action !== 'update') {
      return notFound();
    }

    if (request.method !== 'POST') {
      return methodNotAllowed('POST');
    }

    if (action === 'update') {
      return agentChange(() => agents.update(id));
    }

    const body = await readBody(request);

    if (action === 'sign-in') {
      if (body?.action === 'start') {
        return agentChange(() => agents.signIn(id));
      }

      if (body?.action === 'cancel') {
        return agentChange(() => agents.cancelSignIn(id));
      }

      return json({ error: 'Expected { "action": "start" | "cancel" }' }, 400);
    }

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
