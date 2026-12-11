import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isLocalAgentsEnabled } from './flag.ts';
import { createLocalAgentHandler, matchLocalAgentPath, withLocalAgentRoutes } from './routes.ts';
import { LocalAgentRefusal } from './service.ts';
import type { LocalAgentService, LocalAgentStatus } from './service.ts';

const ORIGIN = 'flexkit://app';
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
  installUrl: 'https://claude.com/claude-code',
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

      return known(id) ? Promise.reject(new LocalAgentRefusal('That file did not answer as Claude Code.')) : Promise.resolve(null);
    },
    resetPath: (id) => {
      calls.push(`resetPath:${id}`);

      return Promise.resolve(known(id) ? CLAUDE : null);
    },
  };
}

function send(handle: (request: Request) => Promise<Response>, path: string, method = 'GET', body?: unknown): Promise<Response> {
  return handle(
    new Request(`${BASE}${path}`, {
      method,
      ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } }),
    })
  );
}

test('the flag is on only for FLEXKIT_LOCAL_AGENTS=1', () => {
  assert.equal(isLocalAgentsEnabled({ FLEXKIT_LOCAL_AGENTS: '1' }), true);
  assert.equal(isLocalAgentsEnabled({}), false);
  assert.equal(isLocalAgentsEnabled({ FLEXKIT_LOCAL_AGENTS: '' }), false);
  assert.equal(isLocalAgentsEnabled({ FLEXKIT_LOCAL_AGENTS: 'true' }), false);
  assert.equal(isLocalAgentsEnabled({ FLEXKIT_LOCAL_AGENTS: '0' }), false);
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
  const handleApi = withLocalAgentRoutes((request) => {
    seen.push(new URL(request.url).pathname);

    return Promise.resolve(new Response('bff'));
  }, createLocalAgentHandler({ protocol: 1, agents: fakeAgents() }));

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
    createLocalAgentHandler({ protocol: 1, agents: fakeAgents() })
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
    createLocalAgentHandler({ protocol: 1, agents: fakeAgents(calls) })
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
    createLocalAgentHandler({ protocol: 1, agents: fakeAgents(calls) })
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
    createLocalAgentHandler({ protocol: 1, agents: fakeAgents(calls) })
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
