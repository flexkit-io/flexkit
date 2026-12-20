import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  answerCodexRequest,
  codexArgs,
  createCodexSession,
  createCodexTranslator,
  STARTED_OVER_NOTE,
} from './codex.ts';
import type { ChatChunk } from './driver.ts';
import type { FileChange } from './local-actions.ts';
import type { ApprovalAnswer, ApprovalRequest } from './relay.ts';

const item = (method: 'item/started' | 'item/completed', value: object): [string, object] => [method, { item: value }];

test("Codex starts as an app server with tools and the person's additions off", () => {
  const args = codexArgs({});

  assert.equal(args[0], 'app-server');
  assert.ok(args.includes('sandbox_mode="read-only"'));
  assert.ok(args.includes('web_search="live"'));

  for (const feature of ['apps', 'plugins', 'hooks', 'shell_tool', 'unified_exec', 'browser_use', 'computer_use']) {
    assert.equal(args[args.indexOf(feature) - 1], '--disable', feature);
  }

  assert.ok(!args.some((arg) => arg.includes('dangerously') || arg.startsWith('mcp_servers')));
  // Nothing of `codex exec` is left: the conversation and the prompt are sent as requests.
  assert.ok(!args.includes('exec') && !args.includes('-'));
});

test('with folders, Codex gets its shell under a profile that reads them and nothing else of the person', () => {
  const folders = ['/Users/someone/data', '/Users/someone/My "Files"'];
  const args = codexArgs({ folders });

  assert.ok(!args.includes('shell_tool'));
  assert.ok(!args.some((arg) => arg.startsWith('sandbox_mode')));
  assert.ok(args.includes('default_permissions="flexkit_read"'));
  assert.ok(
    args.includes(
      'permissions.flexkit_read.filesystem={":root"="deny",":minimal"="read",":workspace_roots"={"."="read"},' +
        '"/Users/someone/data"="read","/Users/someone/My \\"Files\\""="read"}'
    )
  );
  assert.ok(args.some((arg) => arg.startsWith('developer_instructions="The person lets you read')));
  assert.ok(args.includes('project_doc_max_bytes=0'));
  assert.ok(!args.some((arg) => arg.includes('"write"') || arg.includes('dangerously')));

  for (const feature of ['apps', 'plugins', 'hooks', 'unified_exec', 'browser_use', 'computer_use']) {
    assert.equal(args[args.indexOf(feature) - 1], '--disable', feature);
  }
});

test('with actions on, Codex is told how to change files, gets the command tool, and keeps its sandbox', () => {
  const url = 'http://127.0.0.1:5000/mcp';
  const folders = ['/Users/someone/data'];
  const on = codexArgs({
    folders,
    acting: true,
    mcp: { url, writes: true, actionsUrl: 'http://127.0.0.1:5000/local' },
  });
  const off = codexArgs({ folders, mcp: { url, writes: true } });
  const note = (args: string[]): string => args.find((arg) => arg.startsWith('developer_instructions=')) ?? '';

  assert.ok(on.includes('mcp_servers.flexkit_local.url="http://127.0.0.1:5000/local"'));
  assert.ok(on.includes('mcp_servers.flexkit_local.bearer_token_env_var="FLEXKIT_RELAY_KEY"'));
  assert.ok(on.includes('mcp_servers.flexkit_local.default_tools_approval_mode="approve"'));
  assert.match(note(on), /apply_patch/);
  assert.match(note(on), /flexkit_local tool run_command/);
  // The profile is the same either way: the folders stay read-only for commands.
  assert.equal(
    on.find((arg) => arg.startsWith('permissions.')),
    off.find((arg) => arg.startsWith('permissions.'))
  );
  assert.ok(!on.some((arg) => arg.includes('workspace-write') || arg.includes('dangerously')));
  assert.ok(!off.some((arg) => arg.includes('flexkit_local')));
  assert.doesNotMatch(note(off), /apply_patch|run_command/);

  // Without a relay there is no command tool to name.
  assert.doesNotMatch(note(codexArgs({ folders, acting: true })), /run_command/);
});

test('Codex messages arrive piece by piece, and reasoning and whole messages are kept too', () => {
  const translator = createCodexTranslator();
  const chunks = (
    [
      ['thread/started', { thread: { id: 't' } }],
      ['item/started', { item: { type: 'agentMessage', id: 'm1', text: '' } }],
      ['item/agentMessage/delta', { itemId: 'm1', delta: 'Hel' }],
      ['item/agentMessage/delta', { itemId: 'm1', delta: 'lo' }],
      ['item/agentMessage/delta', { itemId: 'm1', delta: '' }],
      item('item/completed', { type: 'agentMessage', id: 'm1', text: 'Hello' }),
      ['item/reasoning/summaryTextDelta', { itemId: 'r1', delta: 'hm' }],
      item('item/completed', { type: 'reasoning', id: 'r1', summary: ['hm'] }),
      // A message that never arrived in pieces is sent whole; an empty one is not sent.
      item('item/completed', { type: 'agentMessage', id: 'm2', text: 'Done' }),
      item('item/completed', { type: 'agentMessage', id: 'm3', text: '' }),
      item('item/completed', { type: 'userMessage', id: 'u1' }),
      ['turn/completed', { turn: { status: 'completed', error: null } }],
    ] as [string, object][]
  ).flatMap(([method, params]) => translator.push(method, params));

  assert.deepEqual(chunks, [
    { type: 'text-start', id: 'm1' },
    { type: 'text-delta', id: 'm1', delta: 'Hel' },
    { type: 'text-delta', id: 'm1', delta: 'lo' },
    { type: 'text-end', id: 'm1' },
    { type: 'reasoning-start', id: 'r1' },
    { type: 'reasoning-delta', id: 'r1', delta: 'hm' },
    { type: 'reasoning-end', id: 'r1' },
    { type: 'text-start', id: 'm2' },
    { type: 'text-delta', id: 'm2', delta: 'Done' },
    { type: 'text-end', id: 'm2' },
  ]);
  assert.deepEqual(translator.result(), { status: 'complete', error: null });

  // A message cut short by the turn's end is closed.
  const cut = createCodexTranslator();

  cut.push('item/agentMessage/delta', { itemId: 'm1', delta: 'Hel' });
  assert.deepEqual(cut.end(), [{ type: 'text-end', id: 'm1' }]);
  assert.deepEqual(cut.end(), []);
});

test('a failed or interrupted Codex turn reports how it ended', () => {
  const failed = createCodexTranslator();

  failed.push('error', { error: { message: 'Reconnecting... 1/5' }, willRetry: true });
  assert.equal(failed.result(), null);
  failed.push('turn/completed', { turn: { status: 'failed', error: { message: 'usage limit reached' } } });
  assert.deepEqual(failed.result(), { status: 'failed', error: 'usage limit reached' });

  const bare = createCodexTranslator();

  bare.push('error', { error: { message: 'stream disconnected' } });
  bare.push('turn/completed', { turn: { status: 'failed', error: null } });
  assert.deepEqual(bare.result(), { status: 'failed', error: 'stream disconnected' });

  const stopped = createCodexTranslator();

  stopped.push('turn/completed', { turn: { status: 'interrupted' } });
  assert.deepEqual(stopped.result(), { status: 'interrupted', error: null });
});

test('what Codex does itself is reported: commands, edits, the web, and tool calls for Flexkit only', () => {
  const translator = createCodexTranslator(['/Users/someone/data']);
  const command = { type: 'commandExecution', id: 'c1', command: "/bin/zsh -lc 'cat categories.csv'" };
  const edit = {
    type: 'fileChange',
    id: 'f1',
    changes: [{ path: '/Users/someone/data/sub/note.txt', kind: { type: 'add' }, diff: 'hello\n' }],
  };
  const tool = { type: 'mcpToolCall', id: 't1', server: 'flexkit', tool: 'search_schema', arguments: { query: 'x' } };
  const chunks = (
    [
      item('item/started', { ...command, status: 'inProgress' }),
      item('item/completed', { ...command, status: 'failed', exitCode: 1 }),
      item('item/started', { type: 'commandExecution', id: 'c2', command: '/bin/zsh -c pwd' }),
      item('item/started', { ...edit, status: 'inProgress' }),
      item('item/completed', { ...edit, status: 'declined' }),
      item('item/started', tool),
      item('item/started', tool),
      item('item/completed', { ...tool, status: 'completed', error: null }),
      item('item/completed', {
        ...tool,
        id: 't2',
        tool: 'execute_graphql_query',
        arguments: {},
        status: 'failed',
        error: { message: 'Unknown field' },
      }),
      item('item/completed', { ...tool, id: 't3', server: 'other', status: 'completed' }),
      item('item/started', {
        type: 'mcpToolCall',
        id: 'l1',
        server: 'flexkit_local',
        tool: 'run_command',
        arguments: { command: 'npm test' },
      }),
      item('item/completed', {
        type: 'mcpToolCall',
        id: 'l1',
        server: 'flexkit_local',
        tool: 'run_command',
        arguments: { command: 'npm test' },
        status: 'completed',
      }),
      item('item/started', { type: 'webSearch', id: 'w1', query: '', action: { type: 'other' } }),
      item('item/completed', {
        type: 'webSearch',
        id: 'w1',
        query: 'node lts',
        action: { type: 'search', query: 'node lts' },
      }),
      item('item/completed', {
        type: 'webSearch',
        id: 'w2',
        query: 'https://example.com/',
        action: { type: 'open_page', url: 'https://example.com/' },
      }),
      item('item/completed', { type: 'webSearch', id: 'w3', query: '', action: { type: 'other' } }),
    ] as [string, object][]
  ).flatMap(([method, params]) => translator.push(method, params));

  assert.deepEqual(chunks, [
    { type: 'activity', id: 'c1', label: 'Running cat categories.csv' },
    // How a command ended is for Codex to read, not a failure of the turn.
    { type: 'tool-result', id: 'c1', error: null },
    { type: 'activity', id: 'c2', label: 'Running pwd' },
    { type: 'activity', id: 'f1', label: 'Writing sub/note.txt' },
    { type: 'tool-result', id: 'f1', error: null },
    { type: 'tool-call', id: 't1', name: 'search_schema', input: { query: 'x' } },
    { type: 'tool-result', id: 't1', error: null },
    { type: 'tool-call', id: 't2', name: 'execute_graphql_query', input: {} },
    { type: 'tool-result', id: 't2', error: 'Unknown field' },
    { type: 'activity', id: 'l1', label: 'Running npm test' },
    { type: 'tool-result', id: 'l1', error: null },
    { type: 'activity', id: 'w1', label: 'Using the web' },
    { type: 'web', kind: 'search', text: 'node lts' },
    { type: 'tool-result', id: 'w1', error: null },
    { type: 'activity', id: 'w2', label: 'Using the web' },
    { type: 'web', kind: 'page', text: 'https://example.com/' },
    { type: 'tool-result', id: 'w2', error: null },
    { type: 'activity', id: 'w3', label: 'Using the web' },
    { type: 'tool-result', id: 'w3', error: null },
  ]);
  assert.deepEqual(translator.fileChanges('f1'), [
    { path: '/Users/someone/data/sub/note.txt', kind: 'add', movedTo: null, diff: 'hello\n' },
  ]);
  assert.equal(translator.fileChanges('c1'), null);
});

function asker(answer: ApprovalAnswer): {
  asked: ApprovalRequest[];
  ask: (request: ApprovalRequest) => Promise<ApprovalAnswer>;
} {
  const asked: ApprovalRequest[] = [];

  return {
    asked,
    ask: (request) => {
      asked.push(request);

      return Promise.resolve(answer);
    },
  };
}

test('a file change is put to the person only for files in a shared folder, and a command never is', async () => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'flexkit-codex-')));

  try {
    const shared = join(dir, 'shared');

    await mkdir(shared);
    await mkdir(join(dir, 'outside'));
    await writeFile(join(dir, 'outside', 'secret.txt'), 'x');
    await symlink(join(dir, 'outside', 'secret.txt'), join(shared, 'link.txt'));
    await symlink(join(dir, 'outside'), join(shared, 'way-out'));

    const add = (path: string): FileChange => ({ path, kind: 'add', movedTo: null, diff: 'hello\n' });
    const edits: { [id: string]: FileChange[] } = {
      inside: [add(join(shared, 'note.txt'))],
      outside: [add(join(dir, 'outside', 'note.txt'))],
      mixed: [add(join(shared, 'a.txt')), add(join(dir, 'outside', 'b.txt'))],
      link: [{ path: join(shared, 'link.txt'), kind: 'update', movedTo: null, diff: '-x\n+y\n' }],
      through: [add(join(shared, 'way-out', 'note.txt'))],
      moved: [{ path: join(shared, 'note.txt'), kind: 'update', movedTo: join(dir, 'outside', 'note.txt'), diff: '' }],
      dots: [add(join(shared, '..', 'outside', 'note.txt'))],
    };
    const decide = (
      method: string,
      itemId: string,
      approve: ((request: ApprovalRequest) => Promise<ApprovalAnswer>) | null
    ): Promise<unknown> =>
      answerCodexRequest(method, { itemId }, { folders: [shared], approve, fileChanges: (id) => edits[id] ?? null });
    const accept = { result: { decision: 'accept' } };
    const decline = { result: { decision: 'decline' } };
    const yes = asker('accept');

    assert.deepEqual(await decide('item/fileChange/requestApproval', 'inside', yes.ask), accept);
    assert.deepEqual(yes.asked, [
      {
        tool: 'apply_patch',
        message: `Create or replace this file?\n\n${join(shared, 'note.txt')}\n\nNew contents:\nhello\n`,
      },
    ]);

    // Outside a shared folder, through a link, or not announced at all: declined, and nobody is asked.
    for (const id of ['outside', 'mixed', 'link', 'through', 'moved', 'dots', 'unknown']) {
      assert.deepEqual(await decide('item/fileChange/requestApproval', id, yes.ask), decline, id);
    }

    assert.equal(yes.asked.length, 1);

    for (const answer of ['decline', 'cancel'] as const) {
      const no = asker(answer);

      assert.deepEqual(await decide('item/fileChange/requestApproval', 'inside', no.ask), decline);
      assert.equal(no.asked.length, 1);
    }

    // The person has not let agents act: declined without a question.
    assert.deepEqual(await decide('item/fileChange/requestApproval', 'inside', null), decline);

    // A file that left the shared folder while the person was deciding is not written.
    const late = await answerCodexRequest(
      'item/fileChange/requestApproval',
      { itemId: 'inside' },
      {
        folders: [shared],
        fileChanges: (id) => edits[id] ?? null,
        approve: async () => {
          await symlink(join(dir, 'outside', 'secret.txt'), join(shared, 'note.txt'));

          return 'accept';
        },
      }
    );

    assert.deepEqual(late, decline);

    // An approved command would still run inside the sandbox, so it is never offered.
    assert.deepEqual(await decide('item/commandExecution/requestApproval', 'x', yes.ask), decline);
    // Anything else is not this host's to answer, the app server's sign-in among it.
    for (const method of [
      'account/chatgptAuthTokens/refresh',
      'item/permissions/requestApproval',
      'mcpServer/elicitation/request',
    ]) {
      assert.deepEqual(await decide(method, 'inside', yes.ask), {
        error: { code: -32601, message: 'Not supported by this host.' },
      });
    }

    assert.equal(yes.asked.length, 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

/** A session with what it wrote and reported kept for the test. */
function session(
  input: { sessionId?: string | null; approve?: ((request: ApprovalRequest) => Promise<ApprovalAnswer>) | null } = {}
): {
  codex: ReturnType<typeof createCodexSession>;
  wrote: { [key: string]: unknown }[];
  chunks: ChatChunk[];
  ended: () => number;
  reply: (id: number, result: object) => void;
} {
  const wrote: { [key: string]: unknown }[] = [];
  const chunks: ChatChunk[] = [];
  let ended = 0;
  const codex = createCodexSession({
    input: {
      cwd: '/work',
      sessionId: input.sessionId ?? null,
      prompt: 'hello',
      folders: [],
      approve: input.approve ?? null,
      onChunk: (chunk) => chunks.push(chunk),
    },
    write: (message) => wrote.push(message),
    onEnd: () => {
      ended += 1;
    },
  });

  return {
    codex,
    wrote,
    chunks,
    ended: () => ended,
    reply: (id, result) => {
      codex.receive(JSON.stringify({ jsonrpc: '2.0', id, result }));
    },
  };
}

test('a Codex turn says hello, starts a conversation, sends the prompt and ends when Codex says so', () => {
  const { codex, wrote, chunks, ended, reply } = session();

  codex.begin();
  assert.deepEqual(wrote, [
    {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { clientInfo: { name: 'flexkit_studio', title: 'Flexkit Studio', version: '1' } },
    },
  ]);

  reply(1, { userAgent: 'x' });
  assert.deepEqual(wrote.slice(1), [
    { jsonrpc: '2.0', method: 'initialized' },
    // Nobody to ask: Codex's sandbox is the whole answer.
    { jsonrpc: '2.0', id: 2, method: 'thread/start', params: { cwd: '/work', approvalPolicy: 'never' } },
  ]);
  assert.equal(codex.threadId(), null);

  reply(2, { thread: { id: 'thread-1' } });
  assert.equal(codex.threadId(), 'thread-1');
  assert.deepEqual(wrote[3], {
    jsonrpc: '2.0',
    id: 3,
    method: 'turn/start',
    params: { threadId: 'thread-1', input: [{ type: 'text', text: 'hello' }] },
  });

  reply(3, { turn: { id: 'turn-1' } });
  codex.receive('not json');
  codex.receive(JSON.stringify({ method: 'item/agentMessage/delta', params: { itemId: 'm1', delta: 'Hi' } }));
  assert.equal(codex.result(), null);
  codex.receive(JSON.stringify({ method: 'turn/completed', params: { turn: { status: 'completed' } } }));

  // The message still open is closed before the turn is over.
  assert.deepEqual(chunks, [
    { type: 'text-start', id: 'm1' },
    { type: 'text-delta', id: 'm1', delta: 'Hi' },
    { type: 'text-end', id: 'm1' },
  ]);
  assert.deepEqual(codex.result(), { status: 'complete', error: null });
  assert.equal(ended(), 1);

  // Nothing after the end is taken or answered.
  codex.receive(JSON.stringify({ method: 'item/agentMessage/delta', params: { itemId: 'm2', delta: 'late' } }));
  assert.equal(chunks.length, 3);
  assert.equal(wrote.length, 4);
});

test('a later turn resumes the conversation, and starts a new one when Codex no longer has it', () => {
  const kept = session({ sessionId: 'thread-1', approve: () => Promise.resolve('accept') });

  kept.codex.begin();
  kept.reply(1, {});
  assert.deepEqual(kept.wrote[2], {
    jsonrpc: '2.0',
    id: 2,
    method: 'thread/resume',
    // The person lets agents act: Codex asks when its sandbox is in the way.
    params: { cwd: '/work', approvalPolicy: 'on-request', threadId: 'thread-1' },
  });

  const lost = session({ sessionId: 'thread-gone' });

  lost.codex.begin();
  lost.reply(1, {});
  lost.codex.receive(JSON.stringify({ jsonrpc: '2.0', id: 2, error: { code: -32600, message: 'no rollout found' } }));
  assert.equal(lost.wrote[3]?.method, 'thread/start');
  assert.equal(lost.codex.result(), null);
  lost.reply(3, { thread: { id: 'thread-2' } });
  assert.equal(lost.codex.threadId(), 'thread-2');
  assert.equal(lost.wrote[4]?.method, 'turn/start');
  // The reply opens by saying so, or the person would not know why Codex has forgotten the chat.
  assert.deepEqual(
    lost.chunks.flatMap((chunk) => (chunk.type === 'text-delta' ? [chunk.delta] : [])),
    [STARTED_OVER_NOTE]
  );
  assert.deepEqual(kept.chunks, []);

  // A new conversation that cannot start is the end of the turn.
  const broken = session();

  broken.codex.begin();
  broken.reply(1, {});
  broken.codex.receive(JSON.stringify({ jsonrpc: '2.0', id: 2, error: { message: 'not signed in' } }));
  assert.deepEqual(broken.codex.result(), {
    status: 'failed',
    error: 'Codex could not start the conversation: not signed in',
  });
  assert.equal(broken.ended(), 1);
});

test('stopping a turn asks Codex to interrupt it, once it has one', () => {
  const { codex, wrote, reply } = session();

  codex.begin();
  reply(1, {});
  reply(2, { thread: { id: 'thread-1' } });
  // Asked before Codex named the turn: sent as soon as it has.
  codex.interrupt();
  assert.equal(wrote.length, 4);
  reply(3, { turn: { id: 'turn-1' } });
  assert.deepEqual(wrote[4], {
    jsonrpc: '2.0',
    id: 4,
    method: 'turn/interrupt',
    params: { threadId: 'thread-1', turnId: 'turn-1' },
  });
  codex.receive(JSON.stringify({ method: 'turn/completed', params: { turn: { status: 'interrupted' } } }));
  assert.deepEqual(codex.result(), { status: 'interrupted', error: null });
});

test("Codex's questions to the host are answered on the same id", async () => {
  const { codex, wrote, reply } = session({ approve: () => Promise.resolve('accept') });

  codex.begin();
  reply(1, {});
  reply(2, { thread: { id: 'thread-1' } });
  reply(3, { turn: { id: 'turn-1' } });
  codex.receive(
    JSON.stringify({ jsonrpc: '2.0', id: 0, method: 'item/commandExecution/requestApproval', params: { itemId: 'c1' } })
  );
  codex.receive(JSON.stringify({ jsonrpc: '2.0', id: 'q-7', method: 'account/chatgptAuthTokens/refresh', params: {} }));
  await new Promise((resolve) => setImmediate(resolve));

  assert.deepEqual(wrote.slice(4), [
    { jsonrpc: '2.0', id: 0, result: { decision: 'decline' } },
    { jsonrpc: '2.0', id: 'q-7', error: { code: -32601, message: 'Not supported by this host.' } },
  ]);
});
