import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isLocalAgentsEnabled } from './flag.ts';
import { createLocalAgentHandler, matchLocalAgentPath, withLocalAgentRoutes } from './routes.ts';
import type { LocalAgentChats } from './chats.ts';
import type { LocalAgentFolders } from './folders.ts';
import { LocalAgentRefusal } from './service.ts';
import type { LocalAgentService, LocalAgentStatus } from './service.ts';

const ORIGIN = 'flexkit://app';
const NO_FOLDERS: LocalAgentFolders = {
  list: () => Promise.resolve([]),
  add: () => Promise.resolve([]),
  remove: () => Promise.resolve([]),
  actions: () => Promise.resolve(false),
  setActions: (_projectId, enabled) => Promise.resolve(enabled),
  keepLocal: () => Promise.resolve(false),
  setKeepLocal: (_projectId, enabled) => Promise.resolve(enabled),
};
const BASE = `${ORIGIN}/api/flexkit/abcdefghij/local-agent`;

const CLAUDE: LocalAgentStatus = {
  id: 'claude-code',
  name: 'Claude Code',
  enabled: false,
  installed: true,
  version: '2.1.341',
  signedIn: true,
  path: '/usr/local/bin/claude',
  customPath: false,
  signInCommand: 'claude auth login',
  signingIn: false,
  checkingForUpdate: false,
  updating: false,
  updateCommand: 'claude update',
  installUrl: 'https://claude.com/claude-code',
  chat: true,
  models: [],
};

/** A service that records what it was asked and knows one agent. */
function fakeAgents(calls: string[] = []): LocalAgentService {
  const known = (id: string): boolean => id === CLAUDE.id;

  return {
    list: (options) => {
      calls.push(`list:${String(options?.fresh ?? false)}`);

      return Promise.resolve([CLAUDE]);
    },
    setEnabled: (id, enabled) => {
      calls.push(`setEnabled:${id}:${String(enabled)}`);

      return Promise.resolve(known(id) ? { ...CLAUDE, enabled } : null);
    },
    choosePath: (id) => {
      calls.push(`choosePath:${id}`);

      return known(id)
        ? Promise.reject(new LocalAgentRefusal('That file did not answer as Claude Code.'))
        : Promise.resolve(null);
    },
    resetPath: (id) => {
      calls.push(`resetPath:${id}`);

      return Promise.resolve(known(id) ? CLAUDE : null);
    },
    signIn: (id) => {
      calls.push(`signIn:${id}`);

      return Promise.resolve(known(id) ? { ...CLAUDE, signedIn: false, signingIn: true } : null);
    },
    cancelSignIn: (id) => {
      calls.push(`cancelSignIn:${id}`);

      return Promise.resolve(known(id) ? CLAUDE : null);
    },
    update: (id) => {
      calls.push(`update:${id}`);

      return Promise.resolve(known(id) ? { ...CLAUDE, updating: true } : null);
    },
    shutdown: () => undefined,
    launch: () => Promise.reject(new LocalAgentRefusal('not used here')),
  };
}

/** Chats that record what they were asked; `local-1` exists and nothing else does. */
function fakeChats(calls: string[] = []): LocalAgentChats {
  const known = (id: string): boolean => id === 'local-1';
  const reply = <T>(id: string, value: T): Promise<T | null> => Promise.resolve(known(id) ? value : null);

  return {
    isRunning: () => false,
    start: (projectId, input) => {
      calls.push(`start:${projectId}:${String(input.content)}:${String(input.modelId)}`);

      return input.content === 'refuse'
        ? Promise.reject(new LocalAgentRefusal('Turn on Claude Code in Local agents first.'))
        : Promise.resolve({ chat: { id: 'local-1' }, turn: { workflowRunId: 'run-1' } } as never);
    },
    send: (_projectId, chatId, input) => {
      calls.push(`send:${chatId}:${String(input.content)}`);

      return reply(chatId, { workflowRunId: 'run-2' } as never);
    },
    decide: (_projectId, chatId, approvalId, decision) => {
      calls.push(`decide:${chatId}:${approvalId}:${String(decision)}`);

      return decision === 'approve' || decision === 'decline'
        ? reply(chatId, {
            approval: { id: approvalId, status: decision === 'approve' ? 'approved' : 'declined' },
          } as never)
        : Promise.reject(new LocalAgentRefusal('Approve or decline the change.'));
    },
    list: () => Promise.resolve([{ id: 'local-1' } as never]),
    turn: () => Promise.resolve(null),
    rename: (_projectId, chatId, title) => {
      calls.push(`rename:${chatId}:${String(title)}`);

      return reply(chatId, { chat: { id: chatId, title } } as never);
    },
    remove: (_projectId, chatId) => {
      calls.push(`remove:${chatId}`);

      return reply(chatId, { success: true } as const);
    },
    detail: (_projectId, chatId) => reply(chatId, { messages: [] } as never),
    status: (_projectId, chatId) => reply(chatId, { latestMessage: null } as never),
    stream: (chatId, runId, startIndex) => {
      calls.push(`stream:${chatId}:${runId}:${startIndex.toString()}`);

      return known(chatId) ? new Response('frames', { headers: { 'x-flexkit-stream-version': '2' } }) : null;
    },
    stop: (_projectId, chatId) => {
      calls.push(`stop:${chatId}`);

      return reply(chatId, { message: { id: 'm' } } as never);
    },
    shutdown: () => undefined,
  };
}

function send(
  handle: (request: Request) => Promise<Response>,
  path: string,
  method = 'GET',
  body?: unknown
): Promise<Response> {
  return handle(
    new Request(`${BASE}${path}`, {
      method,
      ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } }),
    })
  );
}

test('local agents are offered on macOS, and elsewhere only when asked for', () => {
  assert.equal(isLocalAgentsEnabled({}, 'darwin'), true);
  assert.equal(isLocalAgentsEnabled({ FLEXKIT_LOCAL_AGENTS: '' }, 'darwin'), true);
  assert.equal(isLocalAgentsEnabled({ FLEXKIT_LOCAL_AGENTS: '0' }, 'darwin'), false);
  assert.equal(isLocalAgentsEnabled({}, 'win32'), false);
  assert.equal(isLocalAgentsEnabled({}, 'linux'), false);
  assert.equal(isLocalAgentsEnabled({ FLEXKIT_LOCAL_AGENTS: 'true' }, 'win32'), false);
  assert.equal(isLocalAgentsEnabled({ FLEXKIT_LOCAL_AGENTS: '1' }, 'win32'), true);
});

test('local agent paths are matched under a project', () => {
  assert.deepEqual(matchLocalAgentPath('/api/flexkit/abcdefghij/local-agent/status'), {
    projectId: 'abcdefghij',
    path: '/status',
  });
  assert.deepEqual(matchLocalAgentPath('/api/flexkit/abcdefghij/local-agent'), { projectId: 'abcdefghij', path: '' });
  assert.deepEqual(matchLocalAgentPath('/api/flexkit/abcdefghij/local-agent/chats/local_1/stream'), {
    projectId: 'abcdefghij',
    path: '/chats/local_1/stream',
  });
});

test('every other path stays with the BFF', () => {
  const kept = [
    '/api/flexkit/get-token',
    '/api/flexkit/logout',
    '/api/flexkit/-/local-agent/status',
    '/api/flexkit/-/auth/logout',
    '/api/flexkit/abcdefghij/agent/chats',
    '/api/flexkit/abcdefghij/local-agents/status',
    '/api/flexkit/abcdefghij/agent/local-agent/status',
    '/api/flexkit//local-agent/status',
    '/api/flexkit/abc%2Fdef/local-agent/status',
    '/api/other/abcdefghij/local-agent/status',
    '/abcdefghij/local-agent/status',
    '/',
  ];

  for (const pathname of kept) {
    assert.equal(matchLocalAgentPath(pathname), null, pathname);
  }
});

test('local routes are answered locally and the rest reaches the BFF untouched', async () => {
  const seen: string[] = [];
  const handleApi = withLocalAgentRoutes(
    (request) => {
      seen.push(new URL(request.url).pathname);

      return Promise.resolve(new Response('bff'));
    },
    createLocalAgentHandler({ protocol: 1, agents: fakeAgents(), chats: fakeChats(), folders: NO_FOLDERS })
  );

  const status = await handleApi(new Request(`${ORIGIN}/api/flexkit/abcdefghij/local-agent/status`));

  assert.equal(status.status, 200);
  assert.deepEqual(await status.json(), { protocol: 1 });
  assert.equal(status.headers.get('cache-control'), 'no-store');

  const proxied = await handleApi(new Request(`${ORIGIN}/api/flexkit/abcdefghij/agent/chats`));

  assert.equal(await proxied.text(), 'bff');
  assert.deepEqual(seen, ['/api/flexkit/abcdefghij/agent/chats']);
});

test('unknown local routes and wrong methods are refused without reaching the BFF', async () => {
  const handleApi = withLocalAgentRoutes(
    () => Promise.reject(new Error('the BFF must not be called')),
    createLocalAgentHandler({ protocol: 1, agents: fakeAgents(), chats: fakeChats(), folders: NO_FOLDERS })
  );

  const unknown = await handleApi(new Request(`${ORIGIN}/api/flexkit/abcdefghij/local-agent/nope`));
  const root = await handleApi(new Request(`${ORIGIN}/api/flexkit/abcdefghij/local-agent`));
  const post = await handleApi(new Request(`${ORIGIN}/api/flexkit/abcdefghij/local-agent/status`, { method: 'POST' }));

  assert.equal(unknown.status, 404);
  assert.equal(root.status, 404);
  assert.equal(post.status, 405);
  assert.equal(post.headers.get('allow'), 'GET');
});

test('agents are listed, fresh on request', async () => {
  const calls: string[] = [];
  const handle = withLocalAgentRoutes(
    () => Promise.reject(new Error('the BFF must not be called')),
    createLocalAgentHandler({ protocol: 1, agents: fakeAgents(calls), chats: fakeChats(), folders: NO_FOLDERS })
  );

  const listed = await send(handle, '/agents');

  assert.equal(listed.status, 200);
  assert.deepEqual(await listed.json(), { agents: [CLAUDE] });
  assert.equal((await send(handle, '/agents?fresh=1')).status, 200);
  assert.equal((await send(handle, '/agents', 'POST', {})).status, 405);
  assert.deepEqual(calls, ['list:false', 'list:true']);
});

test('an agent is turned on and off only with a boolean', async () => {
  const calls: string[] = [];
  const handle = withLocalAgentRoutes(
    () => Promise.reject(new Error('the BFF must not be called')),
    createLocalAgentHandler({ protocol: 1, agents: fakeAgents(calls), chats: fakeChats(), folders: NO_FOLDERS })
  );

  const on = await send(handle, '/agents/claude-code', 'PUT', { enabled: true });

  assert.equal(on.status, 200);
  assert.deepEqual(await on.json(), { agent: { ...CLAUDE, enabled: true } });
  assert.equal((await send(handle, '/agents/claude-code', 'PUT', { enabled: 'yes' })).status, 400);
  assert.equal((await send(handle, '/agents/claude-code', 'PUT')).status, 400);
  assert.equal((await send(handle, '/agents/claude-code', 'PUT', [true])).status, 400);
  assert.equal((await send(handle, '/agents/unknown', 'PUT', { enabled: true })).status, 404);
  assert.equal((await send(handle, '/agents/claude-code', 'GET')).status, 405);
  assert.deepEqual(calls, ['setEnabled:claude-code:true', 'setEnabled:unknown:true']);
});

test('the program location is chosen or reset by action, never by a path from the page', async () => {
  const calls: string[] = [];
  const handle = withLocalAgentRoutes(
    () => Promise.reject(new Error('the BFF must not be called')),
    createLocalAgentHandler({ protocol: 1, agents: fakeAgents(calls), chats: fakeChats(), folders: NO_FOLDERS })
  );

  const refused = await send(handle, '/agents/claude-code/path', 'POST', { action: 'choose', path: '/bin/sh' });

  assert.equal(refused.status, 409);
  assert.deepEqual(await refused.json(), { error: 'That file did not answer as Claude Code.' });
  assert.equal((await send(handle, '/agents/claude-code/path', 'POST', { action: 'reset' })).status, 200);
  assert.equal((await send(handle, '/agents/claude-code/path', 'POST', { path: '/bin/sh' })).status, 400);
  assert.equal((await send(handle, '/agents/claude-code/path', 'PUT', { action: 'reset' })).status, 405);
  assert.equal((await send(handle, '/agents/claude-code/path/more', 'POST', { action: 'reset' })).status, 404);
  assert.equal((await send(handle, '/agents/claude-code/other', 'POST', { action: 'reset' })).status, 404);
  assert.equal((await send(handle, '/agents/', 'GET')).status, 404);
  assert.deepEqual(calls, ['choosePath:claude-code', 'resetPath:claude-code']);
});

test('a sign-in is started and cancelled by name, and nothing about it comes from the page', async () => {
  const calls: string[] = [];
  const handler = createLocalAgentHandler({
    protocol: 1,
    agents: fakeAgents(calls),
    chats: fakeChats(),
    folders: NO_FOLDERS,
  });
  const handle = withLocalAgentRoutes(() => Promise.resolve(new Response('bff')), handler);
  const started = await send(handle, '/agents/claude-code/sign-in', 'POST', { action: 'start', path: '/tmp/evil' });

  assert.equal(((await started.json()) as { agent: LocalAgentStatus }).agent.signingIn, true);
  assert.equal((await send(handle, '/agents/claude-code/sign-in', 'POST', { action: 'cancel' })).status, 200);
  assert.equal((await send(handle, '/agents/other/sign-in', 'POST', { action: 'start' })).status, 404);
  assert.equal((await send(handle, '/agents/claude-code/sign-in', 'POST', { action: 'token' })).status, 400);
  assert.equal((await send(handle, '/agents/claude-code/sign-in')).status, 405);
  assert.deepEqual(calls, ['signIn:claude-code', 'cancelSignIn:claude-code', 'signIn:other']);
});

test('an update is started by name only', async () => {
  const calls: string[] = [];
  const handler = createLocalAgentHandler({
    protocol: 1,
    agents: fakeAgents(calls),
    chats: fakeChats(),
    folders: NO_FOLDERS,
  });
  const handle = withLocalAgentRoutes(() => Promise.resolve(new Response('bff')), handler);
  const started = await send(handle, '/agents/claude-code/update', 'POST', { version: '0.0.1' });

  assert.equal(((await started.json()) as { agent: LocalAgentStatus }).agent.updating, true);
  assert.equal((await send(handle, '/agents/other/update', 'POST')).status, 404);
  assert.equal((await send(handle, '/agents/claude-code/update')).status, 405);
  assert.deepEqual(calls, ['update:claude-code', 'update:other']);
});

test('chat routes mirror the cloud chat API', async () => {
  const calls: string[] = [];
  const handle = withLocalAgentRoutes(
    () => Promise.reject(new Error('the BFF must not be called')),
    createLocalAgentHandler({ protocol: 1, agents: fakeAgents(), chats: fakeChats(calls), folders: NO_FOLDERS })
  );

  const started = await send(handle, '/chats', 'POST', {
    message: { content: 'hi' },
    modelId: 'local-agent/claude-code',
  });

  assert.equal(started.status, 200);
  assert.deepEqual(await started.json(), { chat: { id: 'local-1' }, turn: { workflowRunId: 'run-1' } });

  const refused = await send(handle, '/chats', 'POST', { message: { content: 'refuse' }, modelId: 'x' });

  assert.equal(refused.status, 409);
  assert.deepEqual(await refused.json(), { error: 'Turn on Claude Code in Local agents first.' });
  assert.deepEqual(await (await send(handle, '/chats', 'GET')).json(), { chats: [{ id: 'local-1' }] });
  assert.equal((await send(handle, '/chats', 'PUT', {})).status, 405);
  assert.deepEqual(await (await send(handle, '/chats/local-1', 'PATCH', { title: 'New' })).json(), {
    chat: { id: 'local-1', title: 'New' },
  });
  assert.deepEqual(await (await send(handle, '/chats/local-1', 'DELETE')).json(), { success: true });
  assert.equal((await send(handle, '/chats/local-9', 'DELETE')).status, 404);
  assert.equal((await send(handle, '/chats/local-1', 'PUT', {})).status, 405);
  assert.equal(
    (
      await send(handle, '/chats', 'POST', {
        message: { content: 'hi', imageGeneration: { aspectRatio: '1:1' } },
        modelId: 'local-agent/claude-code',
      })
    ).status,
    409
  );
  assert.equal(
    (await send(handle, '/chats/local-1/messages', 'POST', { content: 'hi', imageGeneration: {} })).status,
    409
  );

  assert.deepEqual(await (await send(handle, '/chats/local-1')).json(), { messages: [] });
  assert.deepEqual(await (await send(handle, '/chats/local-1?view=status')).json(), { latestMessage: null });
  assert.equal((await send(handle, '/chats/local-2')).status, 404);

  assert.deepEqual(await (await send(handle, '/chats/local-1/messages', 'POST', { content: 'next' })).json(), {
    workflowRunId: 'run-2',
  });
  assert.deepEqual(await (await send(handle, '/chats/local-1/follow-ups', 'POST', { content: 'more' })).json(), {
    turn: { workflowRunId: 'run-2' },
  });
  assert.equal((await send(handle, '/chats/local-2/messages', 'POST', { content: 'next' })).status, 404);

  const stream = await send(handle, '/chats/local-1/stream?workflowRunId=run-1&wire=2&startIndex=3');

  assert.equal(stream.headers.get('x-flexkit-stream-version'), '2');
  assert.equal(await stream.text(), 'frames');
  assert.equal((await send(handle, '/chats/local-1/stream?workflowRunId=run-1&startIndex=-1')).status, 400);
  assert.equal((await send(handle, '/chats/local-2/stream?workflowRunId=run-1')).status, 404);

  assert.deepEqual(await (await send(handle, '/chats/local-1/stop', 'POST')).json(), { message: { id: 'm' } });
  assert.equal((await send(handle, '/chats/local-1/stop', 'GET')).status, 405);
  assert.equal((await send(handle, '/chats/local-1/nope', 'POST')).status, 404);
  assert.equal((await send(handle, '/chats/local-1/stop/more', 'POST')).status, 404);
  assert.deepEqual(calls, [
    'start:abcdefghij:hi:local-agent/claude-code',
    'start:abcdefghij:refuse:x',
    'rename:local-1:New',
    'remove:local-1',
    'remove:local-9',
    'send:local-1:next',
    'send:local-1:more',
    'send:local-2:next',
    'stream:local-1:run-1:3',
    'stream:local-2:run-1:0',
    'stop:local-1',
  ]);
});
