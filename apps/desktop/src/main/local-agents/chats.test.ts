import assert from 'node:assert/strict';
import { chmod, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { LOCAL_AGENTS } from './catalog.ts';
import { createLocalAgentChats, LOCAL_MODEL_PREFIX } from './chats.ts';
import type { LocalAgentChats } from './chats.ts';
import { claudeCodeArgs, claudeCodeDriver, createClaudeCodeTranslator } from './claude-code.ts';
import { codexDriver } from './codex.ts';
import { agentEnv } from './driver.ts';
import { LocalAgentRefusal } from './service.ts';

const CLAUDE = LOCAL_AGENTS[0]!;
const MODEL = `${LOCAL_MODEL_PREFIX}claude-code`;

const event = (inner: object, extra: object = {}): string =>
  JSON.stringify({ type: 'stream_event', event: inner, ...extra });

test("a turn names the session first and resumes it afterwards, with the person's setup left out", () => {
  const first = claudeCodeArgs({ sessionId: 'abc', resume: false });
  const later = claudeCodeArgs({ sessionId: 'abc', resume: true });

  assert.deepEqual(first.slice(-2), ['--session-id', 'abc']);
  assert.deepEqual(later.slice(-2), ['--resume', 'abc']);

  for (const flag of ['-p', '--safe-mode', '--restricted', '--strict-mcp-config']) {
    assert.ok(first.includes(flag) && later.includes(flag), flag);
  }

  // Web search is the only built-in tool, and nothing can prompt. Pages need the app to check each address.
  assert.equal(first[first.indexOf('--tools') + 1], 'WebSearch');
  assert.deepEqual(first.slice(first.indexOf('--allowedTools') + 1, first.indexOf('--allowedTools') + 4), [
    'WebSearch',
    '--permission-prompts',
    'none',
  ]);
  assert.ok(!first.includes('--bare'));
});

test("the environment keeps the person's settings and drops the marks of a parent agent session", () => {
  const env = agentEnv(
    {
      ANTHROPIC_API_KEY: 'theirs',
      CLAUDE_CONFIG_DIR: '/theirs',
      CLAUDE_CODE_USE_BEDROCK: '1',
      CLAUDECODE: '1',
      CLAUDE_CODE_SESSION_ID: 'parent',
      CLAUDE_CODE_PLUGIN_DIRS: '/plugins',
      CLAUDE_CODE_MESSAGING_SOCKET: '/sock',
      HOME: '/Users/someone',
      PATH: '/app',
    },
    '/shell/bin'
  );

  assert.deepEqual(env, {
    ANTHROPIC_API_KEY: 'theirs',
    CLAUDE_CONFIG_DIR: '/theirs',
    CLAUDE_CODE_USE_BEDROCK: '1',
    HOME: '/Users/someone',
    PATH: '/shell/bin',
  });
});

test('text and thinking become chat chunks; everything else is skipped', () => {
  const translator = createClaudeCodeTranslator('s');
  const chunks = [
    JSON.stringify({ type: 'system', subtype: 'init', session_id: 's' }),
    'not json',
    event({ type: 'message_start' }),
    event({ type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } }),
    event({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'hm' } }),
    event({ type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'x' } }),
    event({ type: 'content_block_stop', index: 0 }),
    event({ type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } }),
    event({ type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Hel' } }),
    event({ type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'lo' } }),
    event({ type: 'content_block_start', index: 2, content_block: { type: 'tool_use', id: 't', name: 'X' } }),
    event({ type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: '{}' } }),
    event(
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'sub-agent' } },
      { parent_tool_use_id: 't' }
    ),
    JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'Hello' }] } }),
    JSON.stringify({ type: 'rate_limit_event' }),
    event({ type: 'message_start' }),
    event({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }),
    event({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '!' } }),
    JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'Hello!' }),
  ].flatMap((line) => translator.push(line));

  assert.deepEqual(chunks, [
    { type: 'reasoning-start', id: '1-0' },
    { type: 'reasoning-delta', id: '1-0', delta: 'hm' },
    { type: 'reasoning-end', id: '1-0' },
    { type: 'text-start', id: '1-1' },
    { type: 'text-delta', id: '1-1', delta: 'Hel' },
    { type: 'text-delta', id: '1-1', delta: 'lo' },
    { type: 'text-end', id: '1-1' },
    { type: 'text-start', id: '2-0' },
    { type: 'text-delta', id: '2-0', delta: '!' },
    { type: 'text-end', id: '2-0' },
  ]);
  assert.deepEqual(translator.end(), []);
  assert.deepEqual(translator.result(), { status: 'complete', error: null });
  assert.equal(translator.sessionId(), 's');
});

test('a turn the program could not finish reports its reason', () => {
  const failed = createClaudeCodeTranslator('s');

  failed.push(
    JSON.stringify({
      type: 'result',
      subtype: 'error_during_execution',
      is_error: true,
      errors: ['No conversation found'],
    })
  );
  assert.deepEqual(failed.result(), { status: 'failed', error: 'No conversation found' });

  const signedOut = createClaudeCodeTranslator('s');

  signedOut.push(JSON.stringify({ type: 'result', subtype: 'success', is_error: true, result: 'Please run /login' }));
  assert.deepEqual(signedOut.result(), { status: 'failed', error: 'Please run /login' });
  assert.equal(signedOut.sessionId(), null);
  assert.equal(createClaudeCodeTranslator('s').result(), null);
});

/** A stand-in program: a shell script that prints `stream-json` lines the way Claude Code does. */
async function withChats(
  script: string,
  body: (context: { chats: LocalAgentChats; dir: string; argsOf: () => Promise<string[]> }) => Promise<void>
): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'flexkit-local-chats-'));
  const program = join(dir, 'claude');

  // One line per run: the note an agent is given has line breaks of its own.
  await writeFile(
    program,
    `#!/bin/sh\nprintf '%s' "$*" | tr '\\n' ' ' >> "${dir}/args"\necho >> "${dir}/args"\n${script}\n`
  );
  await chmod(program, 0o755);

  const chats = createLocalAgentChats({
    dir: join(dir, 'chats'),
    workspaceDir: (projectId) => join(dir, 'workspaces', projectId),
    launch: (id) =>
      id === 'missing'
        ? Promise.reject(new LocalAgentRefusal('Turn on that agent in Local agents first.'))
        : Promise.resolve({
            definition: LOCAL_AGENTS.find((agent) => agent.id === id) ?? CLAUDE,
            path: program,
            searchPath: '/usr/bin:/bin',
            env: {},
          }),
    drivers: { 'claude-code': claudeCodeDriver, codex: codexDriver },
    env: { PATH: '/usr/bin:/bin' },
  });

  try {
    await body({ chats, dir, argsOf: async () => (await readFile(join(dir, 'args'), 'utf8')).trim().split('\n') });
  } finally {
    chats.shutdown();
    await rm(dir, { recursive: true, force: true });
  }
}

const REPLY = `
prompt=$(cat)
echo '{"type":"system","subtype":"init"}'
echo '{"type":"stream_event","event":{"type":"message_start"}}'
echo '{"type":"stream_event","event":{"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}}'
echo '{"type":"stream_event","event":{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"You said: '"$prompt"'"}}}'
echo '{"type":"stream_event","event":{"type":"content_block_stop","index":0}}'
echo '{"type":"result","subtype":"success","is_error":false}'
`;

async function readStream(
  response: Response | null
): Promise<{ index: number; chunk: { type: string; [key: string]: unknown } }[]> {
  assert.ok(response);
  assert.equal(response.headers.get('x-flexkit-stream-version'), '2');

  return (await response.text())
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as { index: number; chunk: { type: string } });
}

test('a chat streams its turns, keeps its history and resumes the session', async () => {
  await withChats(REPLY, async ({ chats, dir, argsOf }) => {
    const { chat, turn } = await chats.start('project1', { content: 'hello', modelId: MODEL });

    assert.match(chat.id, /^local-/);
    assert.equal(chat.title, 'hello');
    assert.equal(chat.modelId, MODEL);
    assert.equal(turn.assistantMessage.status, 'streaming');
    assert.equal(turn.assistantMessage.workflowRunId, turn.workflowRunId);

    const frames = await readStream(chats.stream(chat.id, turn.workflowRunId, 0));

    assert.deepEqual(
      frames.map((frame) => frame.index),
      [0, 1, 2, 3]
    );
    assert.deepEqual(
      frames.map((frame) => frame.chunk.type),
      ['text-start', 'text-delta', 'text-end', 'finish']
    );
    assert.deepEqual(frames[3]?.chunk.messageMetadata, { flexkitTerminal: true });
    // A reader that reconnects gets only what it has not seen, and the end again.
    assert.deepEqual(
      (await readStream(chats.stream(chat.id, turn.workflowRunId, 3))).map((frame) => frame.index),
      [3]
    );
    assert.equal(chats.stream(chat.id, 'local-other', 0), null);

    const detail = await chats.detail('project1', chat.id);

    assert.deepEqual(
      detail?.messages.map(({ role, status, textContent }) => ({ role, status, textContent })),
      [
        { role: 'user', status: 'complete', textContent: 'hello' },
        { role: 'assistant', status: 'complete', textContent: 'You said: hello' },
      ]
    );
    assert.equal((await chats.status('project1', chat.id))?.latestMessage?.status, 'complete');
    // The chat belongs to its project.
    assert.equal(await chats.detail('project2', chat.id), null);
    assert.equal(await chats.detail('project1', '../project1/x'), null);

    const next = await chats.send('project1', chat.id, { content: 'again' });

    assert.ok(next);
    await readStream(chats.stream(chat.id, next.workflowRunId, 0));
    assert.equal((await chats.detail('project1', chat.id))?.messages.length, 4);

    const [first, second] = await argsOf();
    const session = first?.split(' ').pop();

    assert.match(first ?? '', /--session-id [0-9a-f-]{36}$/);
    assert.equal(second?.endsWith(`--resume ${session ?? ''}`), true);
    assert.deepEqual(await readdir(join(dir, 'workspaces', 'project1')), []);
    assert.equal(await chats.send('project1', 'local-00000000-0000-0000-0000-000000000000', { content: 'x' }), null);
  });
});

test('a chat needs a message and an agent that is turned on', async () => {
  await withChats(REPLY, async ({ chats }) => {
    await assert.rejects(chats.start('project1', { content: '  ', modelId: MODEL }), LocalAgentRefusal);
    await assert.rejects(chats.start('project1', { content: 5, modelId: MODEL }), LocalAgentRefusal);
    await assert.rejects(chats.start('project1', { content: 'hi', modelId: 'auto' }), LocalAgentRefusal);
    await assert.rejects(
      chats.start('project1', { content: 'hi', modelId: `${LOCAL_MODEL_PREFIX}missing` }),
      LocalAgentRefusal
    );
  });
});

test('a failed turn is recorded with the reason, and the next turn does not resume a session that never began', async () => {
  await withChats('cat > /dev/null; echo "not signed in" >&2; exit 1', async ({ chats, argsOf }) => {
    const { chat, turn } = await chats.start('project1', { content: 'hello', modelId: MODEL });
    const frames = await readStream(chats.stream(chat.id, turn.workflowRunId, 0));

    assert.deepEqual(
      frames.map((frame) => frame.chunk.type),
      ['finish']
    );

    const reply = (await chats.detail('project1', chat.id))?.messages[1];

    assert.equal(reply?.status, 'failed');
    assert.equal(reply?.error, 'Claude Code stopped before it replied: not signed in');

    const next = await chats.send('project1', chat.id, { content: 'again' });

    assert.ok(next);
    await readStream(chats.stream(chat.id, next.workflowRunId, 0));
    assert.ok((await argsOf()).every((args) => args.includes('--session-id')));
  });
});

test('one turn at a time, and stopping keeps the reply as far as it got', async () => {
  const slow = `
cat > /dev/null
echo '{"type":"system","subtype":"init"}'
echo '{"type":"stream_event","event":{"type":"message_start"}}'
echo '{"type":"stream_event","event":{"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}}'
echo '{"type":"stream_event","event":{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Once upon"}}}'
exec sleep 30
`;

  await withChats(slow, async ({ chats }) => {
    const { chat, turn } = await chats.start('project1', { content: 'a story', modelId: MODEL });
    const reader = chats.stream(chat.id, turn.workflowRunId, 0)?.body?.getReader();

    assert.ok(reader);
    // Wait until the reply has begun.
    await reader.read();
    await reader.read();

    await assert.rejects(chats.send('project1', chat.id, { content: 'more' }), LocalAgentRefusal);

    const stopped = await chats.stop('project1', chat.id);

    assert.equal(stopped?.message.status, 'complete');
    assert.equal(stopped?.message.textContent, 'Once upon');
    await reader.cancel();

    const frames = await readStream(chats.stream(chat.id, turn.workflowRunId, 0));

    assert.equal(frames.at(-1)?.chunk.type, 'finish');
    assert.equal(await chats.stop('project1', 'local-00000000-0000-0000-0000-000000000000'), null);
  });
});

/**
 * A stand-in for `codex app-server`: a Node program that answers the app's
 * requests the way Codex does, then sends `events` as the turn. In an event,
 * `$PROMPT` stands for what the person wrote. Each request it gets is added
 * to `<dir>/requests`, and its arguments and `record` (a shell-free list of
 * environment variables) to `<dir>/started`.
 */
async function fakeCodex(
  dir: string,
  events: { method: string; params: object }[],
  { waitMs = 0, record = [] }: { waitMs?: number; record?: string[] } = {}
): Promise<string> {
  const program = join(dir, 'codex');
  const source = `#!${process.execPath}
const { appendFileSync } = require('node:fs');
const say = (message) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\\n');
appendFileSync(${JSON.stringify(join(dir, 'started'))}, [process.argv.slice(2).join(' '), ...${JSON.stringify(record)}.map((name) => process.env[name])].join(' | ') + '\\n');
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const message = JSON.parse(line);
  appendFileSync(${JSON.stringify(join(dir, 'requests'))}, JSON.stringify([message.method, message.params]) + '\\n');
  if (message.method === 'initialize') say({ id: message.id, result: { userAgent: 'fake' } });
  else if (message.method === 'thread/start') say({ id: message.id, result: { thread: { id: 'thread-9' } } });
  else if (message.method === 'thread/resume') say({ id: message.id, result: { thread: { id: message.params.threadId } } });
  else if (message.method === 'turn/start') {
    say({ id: message.id, result: { turn: { id: 'turn-1' } } });
    for (const event of JSON.parse(${JSON.stringify(JSON.stringify(events))}.replaceAll('$PROMPT', message.params.input[0].text))) say(event);
    setTimeout(() => say({ method: 'turn/completed', params: { turn: { id: 'turn-1', status: 'completed', error: null } } }), ${waitMs.toString()});
  }
});
`;

  await writeFile(program, source);
  await chmod(program, 0o755);

  return program;
}

/** One of Codex's items, as the app server reports its start or its end. */
function codexItem(method: 'item/started' | 'item/completed', item: object): { method: string; params: object } {
  return { method, params: { item } };
}

test('a Codex chat resumes the conversation Codex named', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'flexkit-local-chats-'));
  const program = await fakeCodex(dir, [
    { method: 'item/agentMessage/delta', params: { itemId: 'msg_1', delta: 'You said: ' } },
    { method: 'item/agentMessage/delta', params: { itemId: 'msg_1', delta: '$PROMPT' } },
    codexItem('item/completed', { type: 'agentMessage', id: 'msg_1', text: 'You said: $PROMPT' }),
  ]);
  const chats = createLocalAgentChats({
    dir: join(dir, 'chats'),
    workspaceDir: (projectId) => join(dir, 'workspaces', projectId),
    launch: () =>
      Promise.resolve({
        definition: LOCAL_AGENTS[1]!,
        path: program,
        searchPath: '/usr/bin:/bin',
        env: { CODEX_HOME: '/own/home' },
      }),
    drivers: { codex: codexDriver },
    env: { PATH: '/usr/bin:/bin', CODEX_HOME: '/the/persons/own' },
  });

  try {
    const { chat, turn } = await chats.start('project1', { content: 'hello', modelId: `${LOCAL_MODEL_PREFIX}codex` });
    const frames = await readStream(chats.stream(chat.id, turn.workflowRunId, 0));

    assert.deepEqual(
      frames.map((frame) => frame.chunk.type),
      ['text-start', 'text-delta', 'text-delta', 'text-end', 'finish']
    );

    const next = await chats.send('project1', chat.id, { content: 'again' });

    assert.ok(next);
    await readStream(chats.stream(chat.id, next.workflowRunId, 0));
    assert.equal((await chats.detail('project1', chat.id))?.messages[3]?.textContent, 'You said: again');

    const requests = (await readFile(join(dir, 'requests'), 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as [string, { [key: string]: unknown } | undefined]);

    assert.deepEqual(
      requests.map(([method]) => method),
      [
        'initialize',
        'initialized',
        'thread/start',
        'turn/start',
        'initialize',
        'initialized',
        'thread/resume',
        'turn/start',
      ]
    );
    // The app names itself, and asks nobody when the person has not let agents act.
    assert.deepEqual(requests[0]?.[1], {
      clientInfo: { name: 'flexkit_studio', title: 'Flexkit Studio', version: '1' },
    });
    assert.equal(requests[2]?.[1]?.approvalPolicy, 'never');
    assert.equal(requests[6]?.[1]?.threadId, 'thread-9');
  } finally {
    chats.shutdown();
    await rm(dir, { recursive: true, force: true });
  }
});

test("Codex runs with the home the app gives it, not the person's own", async () => {
  const dir = await mkdtemp(join(tmpdir(), 'flexkit-local-chats-'));
  const program = await fakeCodex(dir, [], { record: ['CODEX_HOME'] });
  const chats = createLocalAgentChats({
    dir: join(dir, 'chats'),
    workspaceDir: (projectId) => join(dir, 'workspaces', projectId),
    launch: () =>
      Promise.resolve({
        definition: LOCAL_AGENTS[1]!,
        path: program,
        searchPath: '/usr/bin:/bin',
        env: { CODEX_HOME: '/own/home' },
      }),
    drivers: { codex: codexDriver },
    env: { PATH: '/usr/bin:/bin', CODEX_HOME: '/the/persons/own' },
  });

  try {
    const { chat, turn } = await chats.start('project1', { content: 'hello', modelId: `${LOCAL_MODEL_PREFIX}codex` });

    await readStream(chats.stream(chat.id, turn.workflowRunId, 0));

    const started = (await readFile(join(dir, 'started'), 'utf8')).trim();

    assert.match(started, /^app-server .* \| \/own\/home$/);
  } finally {
    chats.shutdown();
    await rm(dir, { recursive: true, force: true });
  }
});

test("a turn gets a relay session for as long as it runs, and its tool calls become the chat's tool lines", async () => {
  const call = (id: string, tool: string, args: object, end: object | null = null): object => ({
    type: 'mcpToolCall',
    id,
    server: 'flexkit',
    tool,
    arguments: args,
    ...(end ?? {}),
  });
  const dir = await mkdtemp(join(tmpdir(), 'flexkit-local-chats-'));
  const sessions: string[] = [];
  const program = await fakeCodex(dir, [
    codexItem('item/started', call('item_1', 'search_schema', { query: 'entities' })),
    codexItem(
      'item/completed',
      call('item_1', 'search_schema', { query: 'entities' }, { status: 'completed', error: null })
    ),
    codexItem(
      'item/completed',
      call('item_2', 'list_automations', {}, { status: 'failed', error: { message: 'No access' } })
    ),
    codexItem('item/started', call('item_4', 'load_rich_output', {})),
    codexItem('item/completed', call('item_4', 'load_rich_output', {}, { status: 'completed', error: null })),
    codexItem('item/completed', { type: 'agentMessage', id: 'msg_1', text: 'Done' }),
  ]);

  const chats = createLocalAgentChats({
    dir: join(dir, 'chats'),
    workspaceDir: (projectId) => join(dir, 'workspaces', projectId),
    launch: () =>
      Promise.resolve({ definition: LOCAL_AGENTS[1]!, path: program, searchPath: '/usr/bin:/bin', env: {} }),
    drivers: { codex: codexDriver },
    relay: {
      open: (projectId) => {
        if (projectId === 'offline') {
          return Promise.reject(new Error('Not signed in to Flexkit.'));
        }

        sessions.push(`open:${projectId}`);

        return Promise.resolve({
          url: `http://relay/${projectId}`,
          localUrl: null,
          key: 'k'.repeat(64),
          close: () => void sessions.push(`close:${projectId}`),
        });
      },
    },
    env: { PATH: '/usr/bin:/bin' },
  });

  try {
    const { chat, turn } = await chats.start('proj1', { content: 'hi', modelId: `${LOCAL_MODEL_PREFIX}codex` });
    const frames = await readStream(chats.stream(chat.id, turn.workflowRunId, 0));

    // Loading the chart format (item_4) has no line.
    assert.deepEqual(
      frames.map((frame) => [
        frame.chunk.type,
        frame.chunk.id,
        (frame.chunk.data as { status?: string } | undefined)?.status,
      ]),
      [
        ['data-search-schema', 'item_1', 'loading'],
        ['data-search-schema', 'item_1', 'done'],
        ['data-plugin-call', 'item_2', 'loading'],
        ['data-plugin-call', 'item_2', 'error'],
        ['text-start', 'msg_1', undefined],
        ['text-delta', 'msg_1', undefined],
        ['text-end', 'msg_1', undefined],
        ['finish', undefined, undefined],
      ]
    );
    assert.deepEqual(frames[0]?.chunk.data, { query: 'entities', status: 'loading' });
    assert.deepEqual(sessions, ['open:proj1', 'close:proj1']);

    const reply = (await chats.detail('proj1', chat.id))?.messages[1];

    assert.deepEqual(reply?.parts, [
      { type: 'data-search-schema', id: 'item_1', data: { query: 'entities', status: 'done' } },
      {
        type: 'data-plugin-call',
        id: 'item_2',
        data: { pluginId: 'flexkit', tool: 'list_automations', status: 'error', error: { message: 'No access' } },
      },
      { type: 'text', text: 'Done' },
    ]);
    assert.equal(reply?.textContent, 'Done');
    // The relay's address reached the program in its arguments.
    assert.match(await readFile(join(dir, 'started'), 'utf8'), /mcp_servers\.flexkit\.url="http:\/\/relay\/proj1"/);

    // Without a way to Flexkit the turn still runs, with no tools.
    const offline = await chats.start('offline', { content: 'hi', modelId: `${LOCAL_MODEL_PREFIX}codex` });

    await readStream(chats.stream(offline.chat.id, offline.turn.workflowRunId, 0));
    assert.equal((await chats.detail('offline', offline.chat.id))?.messages[1]?.status, 'complete');
  } finally {
    chats.shutdown();
    await rm(dir, { recursive: true, force: true });
  }
});

test('a chart in a reply is saved as chart parts, so the chat shows it again when reopened', async () => {
  const root = { op: 'add', path: '/root', value: 'chart' };
  const chart = { op: 'add', path: '/elements/chart', value: { type: 'BarChart', props: {}, children: [] } };
  const text = `Shoes lead.\n\n\`\`\`spec\n${JSON.stringify(root)}\n${JSON.stringify(chart)}\n\`\`\`\n`;
  const line = (event: object): string => JSON.stringify({ type: 'stream_event', event });
  const script = `cat > /dev/null
cat <<'LINES'
${line({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })}
${line({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } })}
${line({ type: 'content_block_stop', index: 0 })}
${JSON.stringify({ type: 'result', subtype: 'success', is_error: false })}
LINES
`;

  await withChats(script, async ({ chats }) => {
    const { chat, turn } = await chats.start('project1', { content: 'chart please', modelId: MODEL });
    const frames = await readStream(chats.stream(chat.id, turn.workflowRunId, 0));

    // The stream carries the reply as written; the page turns the lines into the chart as they arrive.
    assert.equal(frames.find((frame) => frame.chunk.type === 'text-delta')?.chunk.delta, text);

    const detail = await chats.detail('project1', chat.id);
    const reply = detail?.messages.at(-1);

    assert.deepEqual(reply?.parts, [
      { type: 'text', text: 'Shoes lead.' },
      { type: 'data-spec', data: { type: 'patch', patch: root } },
      { type: 'data-spec', data: { type: 'patch', patch: chart } },
    ]);
    assert.equal(reply?.textContent, 'Shoes lead.');
  });
});

/** The id of the first question in a turn's stream, read while the turn is still running. */
async function firstApprovalId(chats: LocalAgentChats, chatId: string, runId: string): Promise<string> {
  const reader = chats.stream(chatId, runId, 0)?.body?.getReader();
  let text = '';

  assert.ok(reader);

  for (;;) {
    const { done, value } = await reader.read();

    text += new TextDecoder().decode(value);

    const line = text.split('\n').find((item) => item.includes('data-local-approval'));

    if (line) {
      await reader.cancel();

      return (JSON.parse(line) as { chunk: { id: string } }).chunk.id;
    }

    assert.ok(!done, 'the turn ended without asking');
  }
}

test('a change the agent asks for waits in the chat for the person, and ends with the turn', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'flexkit-local-chats-'));
  let ask: ((request: { tool: string; message: string }) => Promise<string>) | undefined;
  // Long enough for two questions to be asked and one answered; the other is left open.
  const program = await fakeCodex(dir, [], { waitMs: 1000, record: ['FLEXKIT_RELAY_KEY', 'MCP_TOOL_TIMEOUT'] });

  const chats = createLocalAgentChats({
    dir: join(dir, 'chats'),
    workspaceDir: (projectId) => join(dir, 'workspaces', projectId),
    launch: () =>
      Promise.resolve({ definition: LOCAL_AGENTS[1]!, path: program, searchPath: '/usr/bin:/bin', env: {} }),
    drivers: { codex: codexDriver },
    relay: {
      open: (_projectId, options) => {
        ask = options?.onApproval;

        return Promise.resolve({ url: 'http://relay/mcp', localUrl: null, key: 'the-key', close: () => undefined });
      },
    },
    env: { PATH: '/usr/bin:/bin' },
  });

  try {
    const { chat, turn } = await chats.start('proj1', {
      content: 'add a chair',
      modelId: `${LOCAL_MODEL_PREFIX}codex`,
    });

    assert.ok(ask);

    const first = ask({ tool: 'create_records', message: 'Allow in Flexkit "Shop": create 1 product?' });
    const second = ask({ tool: 'create_records', message: 'And another?' });

    assert.equal(await chats.decide('proj1', chat.id, 'local-approval-unknown', 'approve'), null);
    await assert.rejects(chats.decide('proj1', chat.id, 'x', 'maybe'), /Approve or decline/);

    // The page reads the question from the stream and sends the answer back by its id.
    const id = await firstApprovalId(chats, chat.id, turn.workflowRunId);

    assert.deepEqual(await chats.decide('proj1', chat.id, id, 'approve'), { approval: { id, status: 'approved' } });
    assert.equal(await first, 'accept');
    // Nobody answered the other before the turn ended.
    assert.equal(await second, 'cancel');

    const frames = await readStream(chats.stream(chat.id, turn.workflowRunId, 0));
    const questions = frames.filter((frame) => frame.chunk.type === 'data-local-approval');

    assert.deepEqual(questions[0]?.chunk.data, {
      approvalId: id,
      chatId: chat.id,
      tool: 'create_records',
      message: 'Allow in Flexkit "Shop": create 1 product?',
      status: 'pending',
    });
    assert.deepEqual(
      questions.map((frame) => (frame.chunk.data as { status: string }).status),
      ['pending', 'pending', 'approved', 'cancelled']
    );

    const reply = (await chats.detail('proj1', chat.id))?.messages.at(-1);

    assert.deepEqual(
      reply?.parts?.map((part) => ('data' in part ? (part.data as { status?: string }).status : null)),
      ['approved', 'cancelled']
    );
    // Answered already: there is nothing left to decide.
    assert.equal(await chats.decide('proj1', chat.id, id, 'approve'), null);
    // The key reached the program in its environment, with the time it may wait for an answer.
    assert.match(await readFile(join(dir, 'started'), 'utf8'), / \| the-key \| 660000\n$/);
  } finally {
    chats.shutdown();
    await rm(dir, { recursive: true, force: true });
  }
});

test('an agent counts as writing a reply from the moment a chat starts, before its program does', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'flexkit-local-running-'));
  let letLaunch = (): void => undefined;
  let endTurn = (): void => undefined;
  const chats = createLocalAgentChats({
    dir: join(dir, 'chats'),
    workspaceDir: (projectId) => join(dir, 'workspaces', projectId),
    launch: () =>
      new Promise((resolve) => {
        letLaunch = () => {
          resolve({ definition: CLAUDE, path: '/bin/true', searchPath: '/usr/bin', env: {} });
        };
      }),
    drivers: {
      'claude-code': {
        start: () => ({
          done: new Promise((resolve) => {
            endTurn = () => {
              resolve({ status: 'complete', error: null, sessionId: 's' });
            };
          }),
          interrupt: () => undefined,
        }),
      },
    },
    env: {},
  });

  try {
    assert.equal(chats.isRunning('claude-code'), false);

    const started = chats.start('project1', { content: 'hi', modelId: MODEL });

    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(chats.isRunning('claude-code'), true);
    letLaunch();
    await started;
    assert.equal(chats.isRunning('claude-code'), true);
    assert.equal(chats.isRunning('codex'), false);
    endTurn();
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(chats.isRunning('claude-code'), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
