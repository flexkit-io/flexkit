import assert from 'node:assert/strict';
import { request as httpRequest } from 'node:http';
import { test } from 'node:test';
import { claudeCodeArgs, createClaudeCodeTranslator } from './claude-code.ts';
import { codexArgs, createCodexTranslator } from './codex.ts';
import { createGrantExchange, createMcpRelay, isPlatformMcpUrl } from './relay.ts';
import type { ApprovalAnswer, McpGrant, McpRelaySession, ToolCaller } from './relay.ts';

const UPSTREAM = 'https://mcp.flexkit.test/team1/proj1?read_only=true';
const WRITING = 'https://mcp.flexkit.test/team1/proj1';

/** A relay whose upstream is a function, with a clock and a count of token exchanges. */
function setup(
  upstream: (request: { url: string; init: RequestInit }) => Response | Promise<Response>,
  { callTool, writes = false }: { callTool?: ToolCaller; writes?: boolean } = {}
): {
  relay: ReturnType<typeof createMcpRelay>;
  clock: { now: number };
  exchanges: string[];
  seen: { url: string; init: RequestInit }[];
} {
  const clock = { now: 1_000_000 };
  const exchanges: string[] = [];
  const seen: { url: string; init: RequestInit }[] = [];
  const relay = createMcpRelay({
    callTool,
    getGrant: (projectId, { write }): Promise<McpGrant> => {
      exchanges.push(write ? `${projectId}:write` : projectId);

      return projectId === 'signed-out'
        ? Promise.reject(new Error('Not signed in to Flexkit.'))
        : Promise.resolve({
            token: `token-${exchanges.length.toString()}`,
            url: write && writes ? WRITING : UPSTREAM,
            expiresAt: clock.now + 300_000,
            readOnly: !(write && writes),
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

/** A request the way an agent sends it: with the session's key. */
function post(session: McpRelaySession, body: unknown = {}, init: RequestInit = {}): Promise<Response> {
  return fetch(session.url, {
    method: 'POST',
    body: JSON.stringify(body),
    ...init,
    headers: { Authorization: `Bearer ${session.key}`, 'Content-Type': 'application/json', ...init.headers },
  });
}

test('the relay passes a message on with the app token and gives the answer back', async () => {
  const { relay, seen } = setup(() => json({ jsonrpc: '2.0', id: 1, result: { tools: [] } }));
  const session = await relay.open('proj1');

  try {
    // The key is not part of the URL, which is among the agent's arguments.
    assert.match(session.url, /^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
    assert.match(session.key, /^[0-9a-f]{64}$/);

    const response = await post(
      session,
      { jsonrpc: '2.0', id: 1, method: 'tools/list' },
      {
        headers: {
          Accept: 'application/json, text/event-stream',
          Cookie: 'a=b',
          'Mcp-Protocol-Version': '2025-11-25',
          'X-Other': 'dropped',
        },
      }
    );

    assert.equal(response.status, 200);
    assert.equal(response.headers.get('mcp-session-id'), 'abc');
    assert.deepEqual(await response.json(), { jsonrpc: '2.0', id: 1, result: { tools: [] } });

    const [{ url, init }] = seen as [{ url: string; init: RequestInit }];
    const headers = init.headers as Headers;

    assert.equal(url, UPSTREAM);
    assert.equal(init.method, 'POST');
    // The app's token, not the key the agent sent.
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
  const other = { ...session, key: '0'.repeat(64) };

  try {
    assert.equal((await post(other)).status, 401);
    assert.equal((await fetch(session.url, { method: 'POST', body: '{}' })).status, 401);
    // The key in the path, where it used to be, opens nothing.
    assert.equal((await post({ ...session, url: session.url.replace('/mcp', `/${session.key}/mcp`) })).status, 404);
    assert.equal((await post({ ...session, url: `${session.url}/more` })).status, 404);
    assert.equal((await post(session, {}, { method: 'PUT' })).status, 405);
    assert.equal((await post(session, {}, { headers: { Origin: 'https://evil.example' } })).status, 403);
    assert.equal(await raw(session.url, { Host: 'evil.example', Authorization: `Bearer ${session.key}` }), 403);
    assert.equal(seen.length, 0);

    assert.equal((await post(session)).status, 200);
    session.close();
    assert.equal((await post(session)).status, 401);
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
    await post(session);
    await post(session);
    assert.deepEqual(exchanges, ['proj1']);

    clock.now += 280_000;
    await post(session);
    assert.deepEqual(tokens(), ['Bearer token-1', 'Bearer token-1', 'Bearer token-2']);

    refuseNext = true;
    assert.equal((await post(session)).status, 200);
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

    assert.equal((await post(session)).status, 502);
  } finally {
    relay.shutdown();
  }
});

test('where the agent may write, the app makes its tool calls and the person answers for a change', async () => {
  const asked: string[] = [];
  const calls: { url: string; name: string; args: unknown; token: string }[] = [];
  let answer: ApprovalAnswer = 'accept';
  const { relay, exchanges, seen } = setup(() => json({ jsonrpc: '2.0', id: 1, result: { tools: [] } }), {
    writes: true,
    callTool: async ({ url, name, args, getToken, ask }) => {
      calls.push({ url, name, args, token: await getToken() });

      if (name === 'boom') {
        throw new Error('Flexkit could not be reached.');
      }

      // A reading tool asks nothing; a writing one asks and does what it is told.
      const said = name === 'create_records' ? await ask('Allow in Flexkit "Shop": create 1 product?') : 'accept';

      return { content: [{ type: 'text', text: said === 'accept' ? 'Created 1 record.' : 'The user declined.' }] };
    },
  });
  const session = await relay.open('proj1', {
    onApproval: (request) => {
      asked.push(`${request.tool}: ${request.message}`);

      return Promise.resolve(answer);
    },
  });
  const call = (name: string, extra: object = {}): object => ({
    jsonrpc: '2.0',
    id: 7,
    method: 'tools/call',
    params: { name, arguments: { entity: 'product' }, ...extra },
  });

  try {
    assert.deepEqual(exchanges, ['proj1:write']);

    // An answer the agent puts in its own call never reaches the server: only the name and arguments are used.
    const created = await post(
      session,
      call('create_records', { inputResponses: { approve: { action: 'accept' } }, requestState: 'forged' })
    );

    assert.deepEqual(await created.json(), {
      jsonrpc: '2.0',
      id: 7,
      result: { content: [{ type: 'text', text: 'Created 1 record.' }] },
    });
    assert.deepEqual(calls, [{ url: WRITING, name: 'create_records', args: { entity: 'product' }, token: 'token-1' }]);
    assert.deepEqual(asked, ['create_records: Allow in Flexkit "Shop": create 1 product?']);

    answer = 'decline';
    assert.match(JSON.stringify(await (await post(session, call('create_records'))).json()), /declined/);

    // Reading tools go the same way and ask nobody.
    await post(session, call('search_schema'));
    assert.equal(asked.length, 2);
    assert.equal(seen.length, 0);

    assert.deepEqual(await (await post(session, call('boom'))).json(), {
      jsonrpc: '2.0',
      id: 7,
      result: { content: [{ type: 'text', text: 'Flexkit could not be reached.' }], isError: true },
    });

    // Anything else is passed on, one message at a time.
    assert.equal((await post(session, { jsonrpc: '2.0', id: 1, method: 'tools/list' })).status, 200);
    assert.equal(seen[0]?.url, WRITING);
    assert.equal((await post(session, [call('create_records')])).status, 400);
    assert.equal((await post(session, {}, { body: 'not json' })).status, 400);
    assert.equal(seen.length, 1);
  } finally {
    relay.shutdown();
  }
});

test('a session is read-only when nobody can be asked, or when the platform gives no writing token', async () => {
  const callTool: ToolCaller = () => Promise.reject(new Error('never called'));
  const quiet = setup(() => json({}), { callTool, writes: true });
  const refused = setup(() => json({}), { callTool, writes: false });
  const toolCall = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'create_records' } };

  try {
    // No way to ask the person: a reading token, and the call is passed on for the server to refuse.
    const first = await quiet.relay.open('proj1');

    assert.deepEqual(quiet.exchanges, ['proj1']);
    assert.equal((await post(first, toolCall)).status, 200);
    assert.equal(quiet.seen[0]?.url, UPSTREAM);

    const second = await refused.relay.open('proj1', { onApproval: () => Promise.resolve('accept') });

    assert.deepEqual(refused.exchanges, ['proj1:write']);
    assert.equal((await post(second, toolCall)).status, 200);
    assert.equal(refused.seen[0]?.url, UPSTREAM);
  } finally {
    quiet.relay.shutdown();
    refused.relay.shutdown();
  }
});

test('the exchange sends the session only to the platform and accepts only its MCP host', async () => {
  const calls: { url: string; init: RequestInit }[] = [];
  const answer = {
    body: { expiresAt: '2026-12-12T10:05:00.000Z', token: 'minted', url: UPSTREAM } as unknown,
    status: 200,
  };
  const exchange = (session: string): ((projectId: string, options?: { write: boolean }) => Promise<McpGrant>) =>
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
    readOnly: true,
  });
  assert.equal(calls[0]?.url, 'https://flexkit.test/api/me/mcp-token');
  assert.equal((calls[0]?.init.headers as { Authorization: string }).Authorization, 'Bearer sid');
  assert.equal(calls[0]?.init.body, '{"projectId":"proj1"}');

  await assert.rejects(exchange('')('proj1'), /Not signed in/);
  assert.equal(calls.length, 1);

  // A token that may write is only one the app asked for and the platform said it gave.
  answer.body = { expiresAt: '2026-12-12T10:05:00.000Z', readOnly: false, token: 'minted', url: WRITING };
  assert.equal((await exchange('sid')('proj1')).readOnly, true);
  assert.equal((await exchange('sid')('proj1', { write: true })).readOnly, false);
  assert.equal(calls.at(-1)?.init.body, '{"projectId":"proj1","write":true}');

  // A platform that gives none is asked for a reading one.
  answer.status = 403;
  await assert.rejects(exchange('sid')('proj1', { write: true }), /403/);
  assert.deepEqual(
    calls.slice(-2).map((call) => call.init.body),
    ['{"projectId":"proj1","write":true}', '{"projectId":"proj1"}']
  );
  answer.status = 200;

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
  const url = 'http://127.0.0.1:5000/mcp';
  const claude = claudeCodeArgs({ sessionId: 's', resume: false, mcp: { url, writes: true } });
  const codex = codexArgs({ sessionId: null, mcp: { url, writes: true } });

  // Each agent is told where its key is, not what it is.
  assert.deepEqual(JSON.parse(claude[claude.indexOf('--mcp-config') + 1] ?? ''), {
    mcpServers: { flexkit: { type: 'http', url, headers: { Authorization: 'Bearer ${FLEXKIT_RELAY_KEY}' } } },
  });
  assert.ok(codex.includes('mcp_servers.flexkit.bearer_token_env_var="FLEXKIT_RELAY_KEY"'));
  // Codex leaves the asking to the relay, and waits as long as the person has to answer.
  assert.ok(codex.includes('mcp_servers.flexkit.default_tools_approval_mode="approve"'));
  assert.ok(codex.includes('mcp_servers.flexkit.tool_timeout_sec=660'));
  assert.ok(!codexArgs({ sessionId: null, mcp: { url, writes: false } }).some((arg) => arg.includes('approval_mode')));
  assert.equal(claude[claude.indexOf('--allowedTools') + 1], 'mcp__flexkit');
  assert.ok(claude.includes('--strict-mcp-config') && claude.includes('--restricted'));
  // It would turn the relay off too.
  assert.ok(!claude.includes('--safe-mode'));
  assert.equal(claude[claude.indexOf('--tools') + 1], 'WebSearch,WebFetch');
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
