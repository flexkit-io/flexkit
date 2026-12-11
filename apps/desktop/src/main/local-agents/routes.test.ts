import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isLocalAgentsEnabled } from './flag.ts';
import { createLocalAgentHandler, matchLocalAgentPath, withLocalAgentRoutes } from './routes.ts';

const ORIGIN = 'flexkit://app';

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
  }, createLocalAgentHandler({ protocol: 1 }));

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
    createLocalAgentHandler({ protocol: 1 })
  );

  const unknown = await handleApi(new Request(`${ORIGIN}/api/flexkit/abcdefghij/local-agent/nope`));
  const root = await handleApi(new Request(`${ORIGIN}/api/flexkit/abcdefghij/local-agent`));
  const post = await handleApi(new Request(`${ORIGIN}/api/flexkit/abcdefghij/local-agent/status`, { method: 'POST' }));

  assert.equal(unknown.status, 404);
  assert.equal(root.status, 404);
  assert.equal(post.status, 405);
  assert.equal(post.headers.get('allow'), 'GET');
});
