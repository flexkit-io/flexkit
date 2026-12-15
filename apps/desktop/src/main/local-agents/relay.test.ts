import assert from 'node:assert/strict';
import { request as httpRequest } from 'node:http';
import { test } from 'node:test';
import { claudeCodeArgs, createClaudeCodeTranslator } from './claude-code.ts';
import { codexArgs, createCodexTranslator } from './codex.ts';
import { createGrantExchange, createMcpRelay, isPlatformMcpUrl } from './relay.ts';
import type { McpGrant } from './relay.ts';

const UPSTREAM = 'https://mcp.flexkit.test/team1/proj1?read_only=true';

/** A relay whose upstream is a function, with a clock and a count of token exchanges. */
function setup(upstream: (request: { url: string; init: RequestInit }) => Response | Promise<Response>): {
  relay: ReturnType<typeof createMcpRelay>;
  clock: { now: number };
  exchanges: string[];
  seen: { url: string; init: RequestInit }[];
} {
  const clock = { now: 1_000_000 };
  const exchanges: string[] = [];
  const seen: { url: string; init: RequestInit }[] = [];
  const relay = createMcpRelay({
    getGrant: (projectId): Promise<McpGrant> => {
      exchanges.push(projectId);

      return projectId === 'signed-out'
        ? Promise.reject(new Error('Not signed in to Flexkit.'))
        : Promise.resolve({
            token: `token-${exchanges.length.toString()}`,
            url: UPSTREAM,
            expiresAt: clock.now + 300_000,
          });
    },
    fetchUpstream: ((url: string, init: RequestInit) => {
      seen.push({ url, init });

      return Promise.resolve(upstream({ url, init }));
    }) as typeof fetch,
    now: () => clock.now,
  });

  return { relay, clock, exchanges, seen };
}

const json = (body: unknown, init: ResponseInit = {}): Response =>
  new Response(JSON.stringify(body), {
    headers: { 'Content-Type': 'application/json', 'Mcp-Session-Id': 'abc' },
    ...init,
  });

/** A request with full control of its headers, which `fetch` does not give for Host. */
function raw(url: string, headers: { [name: string]: string }): Promise<number> {
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    const request = httpRequest(
      { host: target.hostname, port: target.port, path: target.pathname, method: 'POST', headers },
      (response) => {
        response.resume();
        resolve(response.statusCode ?? 0);
      }
    );

    request.on('error', reject);
    request.end('{}');
  });
}

test('the relay passes a message on with the app token and gives the answer back', async () => {
  const { relay, seen } = setup(() => json({ jsonrpc: '2.0', id: 1, result: { tools: [] } }));
  const session = await relay.open('proj1');

  try {
    assert.match(session.url, /^http:\/\/127\.0\.0\.1:\d+\/[0-9a-f]{64}\/mcp$/);

    const response = await fetch(session.url, {
      method: 'POST',
      headers: {
        Accept: 'application/json, text/event-stream',
        Authorization: 'Bearer from-the-agent',
        'Content-Type': 'application/json',
        Cookie: 'a=b',
        'Mcp-Protocol-Version': '2025-11-25',
        'X-Other': 'dropped',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });

    assert.equal(response.status, 200);
    assert.equal(response.headers.get('mcp-session-id'), 'abc');
    assert.deepEqual(await response.json(), { jsonrpc: '2.0', id: 1, result: { tools: [] } });

    const [{ url, init }] = seen as [{ url: string; init: RequestInit }];
    const headers = init.headers as Headers;

    assert.equal(url, UPSTREAM);
    assert.equal(init.method, 'POST');
    assert.equal(headers.get('authorization'), 'Bearer token-1');
    assert.equal(headers.get('mcp-protocol-version'), '2025-11-25');
    assert.equal(headers.get('accept'), 'application/json, text/event-stream');
    assert.equal(headers.get('cookie'), null);
    assert.equal(headers.get('x-other'), null);
    assert.equal(new TextDecoder().decode(init.body as Uint8Array), '{"jsonrpc":"2.0","id":1,"method":"tools/list"}');
  } finally {
    relay.shutdown();
  }
});

test('the relay answers only its own sessions, on its own address, and not to pages', async () => {
  const { relay, seen } = setup(() => json({}));
  const session = await relay.open('proj1');
  const base = session.url.slice(0, session.url.indexOf('/', 8));
  const post = (url: string): Promise<Response> => fetch(url, { method: 'POST', body: '{}' });

  try {
    assert.equal((await post(`${base}/${'0'.repeat(64)}/mcp`)).status, 404);
    assert.equal((await post(`${session.url}/more`)).status, 404);
    assert.equal((await post(session.url.replace(/\/mcp$/, '/other'))).status, 404);
    assert.equal((await post(`${base}/`)).status, 404);
    assert.equal((await fetch(session.url, { method: 'PUT', body: '{}' })).status, 405);
    assert.equal(
      (await fetch(session.url, { method: 'POST', headers: { Origin: 'https://evil.example' }, body: '{}' })).status,
      403
    );
    assert.equal(await raw(session.url, { Host: 'evil.example' }), 403);
    assert.equal(seen.length, 0);

    assert.equal((await post(session.url)).status, 200);
    session.close();
    assert.equal((await post(session.url)).status, 404);
    assert.equal(seen.length, 1);
  } finally {
    relay.shutdown();
  }
});

test('a token is reused while it lasts and exchanged again before it ends or when it is refused', async () => {
  let refuseNext = false;
  const { relay, clock, exchanges, seen } = setup(() => {
    if (refuseNext) {
      refuseNext = false;

      return new Response(null, { status: 401 });
    }

    return json({});
  });
  const session = await relay.open('proj1');
  const tokens = (): (string | null)[] => seen.map(({ init }) => (init.headers as Headers).get('authorization'));

  try {
    await fetch(session.url, { method: 'POST', body: '{}' });
    await fetch(session.url, { method: 'POST', body: '{}' });
    assert.deepEqual(exchanges, ['proj1']);

    clock.now += 280_000;
    await fetch(session.url, { method: 'POST', body: '{}' });
    assert.deepEqual(tokens(), ['Bearer token-1', 'Bearer token-1', 'Bearer token-2']);

    refuseNext = true;
    assert.equal((await fetch(session.url, { method: 'POST', body: '{}' })).status, 200);
    assert.deepEqual(tokens().slice(3), ['Bearer token-2', 'Bearer token-3']);
  } finally {
    relay.shutdown();
  }
});

test('no token means no session, and an unreachable platform is a bad gateway', async () => {
  const { relay } = setup(() => {
    throw new Error('offline');
  });

  try {
    await assert.rejects(relay.open('signed-out'), /Not signed in/);

    const session = await relay.open('proj1');

    assert.equal((await fetch(session.url, { method: 'POST', body: '{}' })).status, 502);
  } finally {
    relay.shutdown();
  }
});

test('the exchange sends the session only to the platform and accepts only its MCP host', async () => {
  const calls: { url: string; init: RequestInit }[] = [];
  const answer = {
    body: { expiresAt: '2026-12-12T10:05:00.000Z', token: 'minted', url: UPSTREAM } as unknown,
    status: 200,
  };
  const exchange = (session: string): ((projectId: string) => Promise<McpGrant>) =>
    createGrantExchange({
      origin: 'https://flexkit.test',
      getSessionToken: () => Promise.resolve(session),
      fetchPlatform: ((url: string, init: RequestInit) => {
        calls.push({ url, init });

        return Promise.resolve(new Response(JSON.stringify(answer.body), { status: answer.status }));
      }) as typeof fetch,
    });

  assert.deepEqual(await exchange('sid')('proj1'), {
    token: 'minted',
    url: UPSTREAM,
    expiresAt: Date.parse('2026-12-12T10:05:00.000Z'),
  });
  assert.equal(calls[0]?.url, 'https://flexkit.test/api/me/mcp-token');
  assert.equal((calls[0]?.init.headers as { Authorization: string }).Authorization, 'Bearer sid');
  assert.equal(calls[0]?.init.body, '{"projectId":"proj1"}');

  await assert.rejects(exchange('')('proj1'), /Not signed in/);
  assert.equal(calls.length, 1);

  answer.body = { expiresAt: '2026-12-12T10:05:00.000Z', token: 'minted', url: 'https://evil.example/mcp' };
  await assert.rejects(exchange('sid')('proj1'), /unexpected/);
  answer.body = { token: 'minted', url: UPSTREAM };
  await assert.rejects(exchange('sid')('proj1'), /unexpected/);
  answer.status = 404;
  await assert.rejects(exchange('sid')('proj1'), /404/);

  assert.equal(isPlatformMcpUrl('https://mcp.flexkit.io/a/b?read_only=true', 'https://flexkit.io'), true);
  assert.equal(isPlatformMcpUrl('http://mcp.flexkit.io/a/b', 'https://flexkit.io'), false);
  assert.equal(isPlatformMcpUrl('https://mcp.flexkit.io.evil.example/a', 'https://flexkit.io'), false);
  assert.equal(isPlatformMcpUrl('https://flexkit.io/mcp', 'https://flexkit.io'), false);
});

test('with a relay URL both agents get Flexkit as their only MCP server', () => {
  const url = 'http://127.0.0.1:5000/secret/mcp';
  const claude = claudeCodeArgs({ sessionId: 's', resume: false, mcpUrl: url });
  const codex = codexArgs({ sessionId: null, mcpUrl: url });

  assert.deepEqual(JSON.parse(claude[claude.indexOf('--mcp-config') + 1] ?? ''), {
    mcpServers: { flexkit: { type: 'http', url } },
  });
  assert.equal(claude[claude.indexOf('--allowedTools') + 1], 'mcp__flexkit');
  assert.ok(claude.includes('--strict-mcp-config') && claude.includes('--restricted'));
  // It would turn the relay off too.
  assert.ok(!claude.includes('--safe-mode'));
  assert.equal(claude[claude.indexOf('--tools') + 1], '');
  assert.ok(claudeCodeArgs({ sessionId: 's', resume: false }).includes('--safe-mode'));

  assert.ok(codex.includes(`mcp_servers.flexkit.url="${url}"`));
  assert.ok(!codexArgs({ sessionId: null }).some((arg) => arg.startsWith('mcp_servers')));
});

test('Claude Code tool calls are reported with their input and result', () => {
  const translator = createClaudeCodeTranslator('s');
  const event = (inner: object): string => JSON.stringify({ type: 'stream_event', event: inner });
  const chunks = [
    event({ type: 'message_start' }),
    event({
      type: 'content_block_start',
      index: 0,
      content_block: { type: 'tool_use', id: 'toolu_1', name: 'mcp__flexkit__search_schema', input: {} },
    }),
    event({
      type: 'content_block_delta',
      index: 0,
      delta: { type: 'input_json_delta', partial_json: '{"query": "ent' },
    }),
    event({ type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: 'ities"}' } }),
    event({ type: 'content_block_stop', index: 0 }),
    event({
      type: 'content_block_start',
      index: 1,
      content_block: { type: 'tool_use', id: 'toolu_2', name: 'mcp__flexkit__execute_graphql_query', input: {} },
    }),
    event({ type: 'content_block_stop', index: 1 }),
    JSON.stringify({
      type: 'user',
      message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: [{ type: 'text', text: 'ok' }] }] },
    }),
    JSON.stringify({
      type: 'user',
      message: {
        content: [
          {
            type: 'tool_result',
            tool_use_id: 'toolu_2',
            is_error: true,
            content: [{ type: 'text', text: 'Unknown field' }],
          },
        ],
      },
    }),
  ].flatMap((line) => translator.push(line));

  assert.deepEqual(chunks, [
    { type: 'tool-call', id: 'toolu_1', name: 'search_schema', input: { query: 'entities' } },
    { type: 'tool-call', id: 'toolu_2', name: 'execute_graphql_query', input: {} },
    { type: 'tool-result', id: 'toolu_1', error: null },
    { type: 'tool-result', id: 'toolu_2', error: 'Unknown field' },
  ]);
});

test('Codex tool calls are reported once, and only for Flexkit', () => {
  const translator = createCodexTranslator();
  const item = (type: string, value: object): string =>
    JSON.stringify({ type, item: { type: 'mcp_tool_call', ...value } });
  const chunks = [
    item('item.started', {
      id: 'item_1',
      server: 'flexkit',
      tool: 'search_schema',
      arguments: { query: 'x' },
      status: 'in_progress',
    }),
    item('item.completed', {
      id: 'item_1',
      server: 'flexkit',
      tool: 'search_schema',
      arguments: { query: 'x' },
      status: 'completed',
      error: null,
    }),
    item('item.completed', {
      id: 'item_2',
      server: 'flexkit',
      tool: 'execute_graphql_query',
      arguments: {},
      status: 'failed',
      error: { message: 'Unknown field' },
    }),
    item('item.completed', {
      id: 'item_3',
      server: 'other',
      tool: 'x',
      arguments: {},
      status: 'completed',
      error: null,
    }),
  ].flatMap((line) => translator.push(line));

  assert.deepEqual(chunks, [
    { type: 'tool-call', id: 'item_1', name: 'search_schema', input: { query: 'x' } },
    { type: 'tool-result', id: 'item_1', error: null },
    { type: 'tool-call', id: 'item_2', name: 'execute_graphql_query', input: {} },
    { type: 'tool-result', id: 'item_2', error: 'Unknown field' },
  ]);
});
