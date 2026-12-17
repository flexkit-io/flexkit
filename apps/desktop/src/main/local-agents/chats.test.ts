import assert from 'node:assert/strict';
import { chmod, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { LOCAL_AGENTS } from './catalog.ts';
import { createLocalAgentChats, LOCAL_MODEL_PREFIX } from './chats.ts';
import type { LocalAgentChats } from './chats.ts';
import { claudeCodeArgs, claudeCodeDriver, createClaudeCodeTranslator } from './claude-code.ts';
import { codexArgs, codexDriver, createCodexTranslator } from './codex.ts';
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

  await writeFile(program, `#!/bin/sh\necho "$@" >> "${dir}/args"\n${script}\n`);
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

test("a Codex turn starts a session first and resumes it afterwards, with tools and the person's setup off", () => {
  const first = codexArgs({ sessionId: null });
  const later = codexArgs({ sessionId: 'thread-1' });

  assert.deepEqual(first.slice(0, 2), ['exec', '--json']);
  assert.deepEqual(later.slice(0, 3), ['exec', 'resume', '--json']);
  assert.equal(first.at(-1), '-');
  assert.deepEqual(later.slice(-2), ['thread-1', '-']);

  for (const args of [first, later]) {
    assert.ok(args.includes('--ignore-user-config') && args.includes('--ignore-rules'));
    assert.ok(args.includes('sandbox_mode="read-only"'));
    assert.ok(args.includes('web_search="live"'));

    for (const feature of ['apps', 'plugins', 'hooks', 'shell_tool', 'unified_exec', 'browser_use', 'computer_use']) {
      assert.equal(args[args.indexOf(feature) - 1], '--disable', feature);
    }

    assert.ok(!args.some((arg) => arg.includes('dangerously')));
  }
});

test('Codex messages and reasoning become chat chunks, and it reports its own session', () => {
  const translator = createCodexTranslator();

  assert.equal(translator.sessionId(), null);

  const chunks = [
    '{"type":"thread.started","thread_id":"thread-1"}',
    '{"type":"turn.started"}',
    'not json',
    '{"type":"item.completed","item":{"id":"item_0","type":"reasoning","text":"hm"}}',
    '{"type":"item.started","item":{"id":"item_1","type":"command_execution","command":"ls"}}',
    '{"type":"item.completed","item":{"id":"item_1","type":"command_execution","command":"ls","aggregated_output":"x"}}',
    '{"type":"item.completed","item":{"id":"item_2","type":"agent_message","text":"Hello"}}',
    '{"type":"item.completed","item":{"id":"item_3","type":"agent_message","text":""}}',
    '{"type":"turn.completed","usage":{}}',
  ].flatMap((line) => translator.push(line));

  assert.deepEqual(chunks, [
    { type: 'reasoning-start', id: 'reasoning-1' },
    { type: 'reasoning-delta', id: 'reasoning-1', delta: 'hm' },
    { type: 'reasoning-end', id: 'reasoning-1' },
    { type: 'activity', id: 'item_1', label: 'Running ls' },
    { type: 'tool-result', id: 'item_1', error: null },
    { type: 'text-start', id: 'text-2' },
    { type: 'text-delta', id: 'text-2', delta: 'Hello' },
    { type: 'text-end', id: 'text-2' },
  ]);
  assert.deepEqual(translator.result(), { status: 'complete', error: null });
  assert.equal(translator.sessionId(), 'thread-1');
});

test('a failed Codex turn reports its reason', () => {
  const failed = createCodexTranslator();

  failed.push('{"type":"error","message":"Reconnecting... 1/5"}');
  assert.equal(failed.result(), null);
  failed.push('{"type":"turn.failed","error":{"message":"usage limit reached"}}');
  assert.deepEqual(failed.result(), { status: 'failed', error: 'usage limit reached' });

  const bare = createCodexTranslator();

  bare.push('{"type":"error","message":"stream disconnected"}');
  bare.push('{"type":"turn.failed"}');
  assert.deepEqual(bare.result(), { status: 'failed', error: 'stream disconnected' });
});

test('a Codex chat resumes the session Codex named', async () => {
  const codex = `
prompt=$(cat)
echo '{"type":"thread.started","thread_id":"thread-9"}'
echo '{"type":"item.completed","item":{"id":"item_0","type":"agent_message","text":"You said: '"$prompt"'"}}'
echo '{"type":"turn.completed","usage":{}}'
`;

  await withChats(codex, async ({ chats, argsOf }) => {
    const { chat, turn } = await chats.start('project1', { content: 'hello', modelId: `${LOCAL_MODEL_PREFIX}codex` });
    const frames = await readStream(chats.stream(chat.id, turn.workflowRunId, 0));

    assert.deepEqual(
      frames.map((frame) => frame.chunk.type),
      ['text-start', 'text-delta', 'text-end', 'finish']
    );

    const next = await chats.send('project1', chat.id, { content: 'again' });

    assert.ok(next);
    await readStream(chats.stream(chat.id, next.workflowRunId, 0));
    assert.equal((await chats.detail('project1', chat.id))?.messages[3]?.textContent, 'You said: again');

    const [first, second] = await argsOf();

    assert.match(first ?? '', /^exec --json .* -$/);
    assert.match(second ?? '', /^exec resume --json .* thread-9 -$/);
  });
});

test("a turn gets a relay session for as long as it runs, and its tool calls become the chat's tool lines", async () => {
  const script = `
cat > /dev/null
echo "$@" | grep -q 'http://relay/proj' && echo '{"type":"thread.started","thread_id":"t"}'
echo '{"type":"item.started","item":{"id":"item_1","type":"mcp_tool_call","server":"flexkit","tool":"search_schema","arguments":{"query":"entities"}}}'
echo '{"type":"item.completed","item":{"id":"item_1","type":"mcp_tool_call","server":"flexkit","tool":"search_schema","arguments":{"query":"entities"},"status":"completed","error":null}}'
echo '{"type":"item.completed","item":{"id":"item_2","type":"mcp_tool_call","server":"flexkit","tool":"list_automations","arguments":{},"status":"failed","error":{"message":"No access"}}}'
echo '{"type":"item.started","item":{"id":"item_4","type":"mcp_tool_call","server":"flexkit","tool":"load_rich_output","arguments":{}}}'
echo '{"type":"item.completed","item":{"id":"item_4","type":"mcp_tool_call","server":"flexkit","tool":"load_rich_output","arguments":{},"status":"completed","error":null}}'
echo '{"type":"item.completed","item":{"id":"item_3","type":"agent_message","text":"Done"}}'
echo '{"type":"turn.completed","usage":{}}'
`;
  const dir = await mkdtemp(join(tmpdir(), 'flexkit-local-chats-'));
  const program = join(dir, 'codex');
  const sessions: string[] = [];

  await writeFile(program, `#!/bin/sh\n${script}\n`);
  await chmod(program, 0o755);

  const chats = createLocalAgentChats({
    dir: join(dir, 'chats'),
    workspaceDir: (projectId) => join(dir, 'workspaces', projectId),
    launch: () => Promise.resolve({ definition: LOCAL_AGENTS[1]!, path: program, searchPath: '/usr/bin:/bin' }),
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
        ['text-start', 'text-1', undefined],
        ['text-delta', 'text-1', undefined],
        ['text-end', 'text-1', undefined],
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
    // The session id shows the relay URL reached the program.
    assert.equal((await chats.send('proj1', chat.id, { content: 'again' })) !== null, true);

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
  const program = join(dir, 'codex');
  let ask: ((request: { tool: string; message: string }) => Promise<string>) | undefined;

  // Long enough for two questions to be asked and one answered; the other is left open.
  await writeFile(
    program,
    [
      '#!/bin/sh',
      'cat > /dev/null',
      `echo "$FLEXKIT_RELAY_KEY $MCP_TOOL_TIMEOUT" > "${dir}/env"`,
      `echo '{"type":"thread.started","thread_id":"t"}'`,
      'sleep 1',
      `echo '{"type":"turn.completed","usage":{}}'`,
      '',
    ].join('\n')
  );
  await chmod(program, 0o755);

  const chats = createLocalAgentChats({
    dir: join(dir, 'chats'),
    workspaceDir: (projectId) => join(dir, 'workspaces', projectId),
    launch: () => Promise.resolve({ definition: LOCAL_AGENTS[1]!, path: program, searchPath: '/usr/bin:/bin' }),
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
    assert.equal((await readFile(join(dir, 'env'), 'utf8')).trim(), 'the-key 660000');
  } finally {
    chats.shutdown();
    await rm(dir, { recursive: true, force: true });
  }
});
