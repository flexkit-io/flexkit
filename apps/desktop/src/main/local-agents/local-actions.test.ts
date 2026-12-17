import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { claudeCodeArgs } from './claude-code.ts';
import { codexArgs } from './codex.ts';
import { createLocalAgentFolders } from './folders.ts';
import { createLocalActions, permissionQuestion, webAddressProblem, writablePath } from './local-actions.ts';
import type { ApprovalAnswer, ApprovalRequest } from './relay.ts';
import { createMcpRelay } from './relay.ts';

async function withDir(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'flexkit-actions-')));

  try {
    await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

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

const textOf = (result: { content: { text: string }[] }): string => result.content[0]?.text ?? '';

test('a permission question shows exactly what will run or be written', () => {
  assert.equal(
    permissionQuestion('Bash', { command: 'flexkit --version' }),
    'Run this command on your computer?\n\nflexkit --version'
  );
  assert.equal(
    permissionQuestion('Write', { file_path: '/data/note.txt', content: 'hello' }),
    'Create or replace this file?\n\n/data/note.txt\n\nNew contents:\nhello'
  );

  const edit = permissionQuestion('Edit', { file_path: '/data/note.txt', old_string: 'a', new_string: 'b' });

  assert.ok(edit.includes('/data/note.txt') && edit.includes('Replace:\na') && edit.includes('With:\nb'));
  // A tool the app does not know is still shown, by name and input.
  assert.ok(permissionQuestion('NotebookEdit', { cell: 1 }).includes('"NotebookEdit"'));
  assert.ok(
    permissionQuestion('Write', { file_path: '/x', content: 'c'.repeat(10_000) }).includes('6000 more characters')
  );
});

test("Claude Code's permission question is answered by the person, and its own tool grants nothing", async () => {
  for (const [answer, behavior] of [
    ['accept', 'allow'],
    ['decline', 'deny'],
    ['cancel', 'deny'],
  ] as const) {
    const { asked, ask } = asker(answer);
    const local = createLocalActions({ style: 'permission-prompt', folders: [], cwd: '/', env: {}, ask });
    const input = { command: 'flexkit --version' };
    const decided = JSON.parse(textOf(await local.call('approve', { tool_name: 'Bash', input }))) as {
      behavior: string;
      updatedInput?: unknown;
    };

    assert.equal(decided.behavior, behavior);
    assert.deepEqual(decided.updatedInput, answer === 'accept' ? input : undefined);
    assert.deepEqual(asked, [{ tool: 'Bash', message: 'Run this command on your computer?\n\nflexkit --version' }]);
  }

  const { asked, ask } = asker('accept');
  const local = createLocalActions({ style: 'permission-prompt', folders: [], cwd: '/', env: {}, ask });

  for (const args of [{ tool_name: 'mcp__flexkit_local__approve', input: {} }, { input: {} }, null]) {
    assert.equal((JSON.parse(textOf(await local.call('approve', args))) as { behavior: string }).behavior, 'deny');
  }

  assert.equal(
    (JSON.parse(textOf(await local.call('other', { tool_name: 'Bash' }))) as { behavior: string }).behavior,
    'deny'
  );
  assert.deepEqual(asked, []);
  assert.deepEqual(
    local.tools.map((tool) => tool.name),
    ['approve']
  );
});

test('a file is written only inside a shared folder, and never through a link', async () => {
  await withDir(async (dir) => {
    const shared = join(dir, 'shared');
    const outside = join(dir, 'outside');

    await mkdir(join(shared, 'sub'), { recursive: true });
    await mkdir(outside);
    await writeFile(join(outside, 'secret.txt'), 'secret');
    await symlink(join(outside, 'secret.txt'), join(shared, 'link.txt'));
    await symlink(outside, join(shared, 'way-out'));

    assert.equal(await writablePath([shared], join(shared, 'note.txt')), join(shared, 'note.txt'));
    assert.equal(await writablePath([shared], 'sub/note.txt'), join(shared, 'sub', 'note.txt'));

    for (const path of [
      join(outside, 'new.txt'),
      join(shared, '..', 'outside', 'new.txt'),
      join(shared, 'link.txt'),
      join(shared, 'way-out', 'new.txt'),
      join(shared, 'missing', 'new.txt'),
      join(shared, 'sub'),
      '',
    ]) {
      assert.equal(await writablePath([shared], path), null, path);
    }

    assert.equal(await writablePath([], join(shared, 'note.txt')), null);
  });
});

test('Codex writes a file and runs a command through the app, each after the person approves', async () => {
  await withDir(async (dir) => {
    const shared = join(dir, 'shared');

    await mkdir(shared);

    const yes = asker('accept');
    const local = createLocalActions({
      style: 'tools',
      folders: [shared],
      cwd: shared,
      env: { PATH: '/usr/bin:/bin' },
      ask: yes.ask,
    });

    assert.deepEqual(
      local.tools.map((tool) => tool.name),
      ['write_file', 'run_command']
    );

    const written = await local.call('write_file', { path: join(shared, 'note.txt'), content: 'hello' });

    assert.equal(written.isError, undefined);
    assert.equal(await readFile(join(shared, 'note.txt'), 'utf8'), 'hello');
    assert.equal(
      yes.asked[0]?.message,
      `Create or replace this file?\n\n${join(shared, 'note.txt')}\n\nNew contents:\nhello`
    );

    const ran = await local.call('run_command', { command: 'cat note.txt && pwd' });

    assert.equal(textOf(ran), `Exit code 0\nhello${shared}\n`);
    assert.equal(yes.asked[1]?.message, 'Run this command on your computer?\n\ncat note.txt && pwd');
    assert.equal((await local.call('run_command', { command: 'exit 3' })).isError, true);

    // Outside a shared folder nobody is even asked.
    const before = yes.asked.length;
    const refused = await local.call('write_file', { path: join(dir, 'elsewhere.txt'), content: 'x' });

    assert.equal(refused.isError, true);
    assert.equal(yes.asked.length, before);

    for (const answer of ['decline', 'cancel'] as const) {
      const no = asker(answer);
      const guarded = createLocalActions({
        style: 'tools',
        folders: [shared],
        cwd: shared,
        env: { PATH: '/usr/bin:/bin' },
        ask: no.ask,
      });

      assert.equal((await guarded.call('write_file', { path: join(shared, 'no.txt'), content: 'x' })).isError, true);
      assert.equal((await guarded.call('run_command', { command: 'touch ran.txt' })).isError, true);
      assert.equal(no.asked.length, 2);
      await assert.rejects(readFile(join(shared, 'no.txt')));
      await assert.rejects(readFile(join(shared, 'ran.txt')));
    }
  });
});

test('the relay serves the local tools under the session key, and only to a session that has them', async () => {
  const calls: string[] = [];
  const relay = createMcpRelay({
    getGrant: () =>
      Promise.resolve({ token: 't', url: 'https://flexkit.test/mcp', expiresAt: Date.now() + 300_000, readOnly: true }),
  });

  try {
    const session = await relay.open('project1', {
      local: {
        tools: [{ name: 'run_command', description: 'd', inputSchema: { type: 'object' } }],
        call: (name, args) => {
          calls.push(`${name} ${JSON.stringify(args)}`);

          return Promise.resolve({ content: [{ type: 'text', text: 'done' }] });
        },
      },
    });
    const plain = await relay.open('project1');
    const rpc = (url: string | null, key: string, body: unknown): Promise<Response> =>
      fetch(url ?? '', { method: 'POST', headers: { Authorization: `Bearer ${key}` }, body: JSON.stringify(body) });

    assert.equal(plain.localUrl, null);
    assert.ok(session.localUrl?.endsWith('/local'));

    const listed = await rpc(session.localUrl, session.key, { jsonrpc: '2.0', id: 1, method: 'tools/list' });

    assert.deepEqual(
      ((await listed.json()) as { result: { tools: { name: string }[] } }).result.tools.map((tool) => tool.name),
      ['run_command']
    );

    const called = await rpc(session.localUrl, session.key, {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'run_command', arguments: { command: 'ls' } },
    });

    assert.deepEqual(await called.json(), {
      jsonrpc: '2.0',
      id: 2,
      result: { content: [{ type: 'text', text: 'done' }] },
    });
    assert.deepEqual(calls, ['run_command {"command":"ls"}']);

    assert.equal(
      (await rpc(session.localUrl, session.key, { jsonrpc: '2.0', method: 'notifications/initialized' })).status,
      202
    );
    assert.equal(
      (await rpc(session.localUrl, 'f'.repeat(64), { jsonrpc: '2.0', id: 3, method: 'tools/list' })).status,
      401
    );
    // A session without local tools has nothing there, whatever its key.
    assert.equal((await rpc(session.localUrl, plain.key, { jsonrpc: '2.0', id: 4, method: 'tools/list' })).status, 404);

    session.close();
    assert.equal(
      (await rpc(session.localUrl, session.key, { jsonrpc: '2.0', id: 5, method: 'tools/list' })).status,
      401
    );
  } finally {
    relay.shutdown();
  }
});

test('with actions on, Claude Code asks through the relay before every write and command', () => {
  const url = 'http://127.0.0.1:5000/mcp';
  const args = claudeCodeArgs({
    sessionId: 's',
    resume: false,
    folders: ['/Users/someone/data'],
    mcp: { url, writes: true, actionsUrl: 'http://127.0.0.1:5000/local' },
  });
  const config = JSON.parse(args[args.indexOf('--mcp-config') + 1] ?? '') as {
    mcpServers: { [name: string]: { url: string } };
  };

  assert.equal(config.mcpServers.flexkit_local?.url, 'http://127.0.0.1:5000/local');
  assert.equal(args[args.indexOf('--tools') + 1], 'Read,Glob,Grep,WebSearch,WebFetch,Write,Edit,Bash');
  assert.equal(args[args.indexOf('--permission-prompts') + 1], 'host');
  assert.equal(args[args.indexOf('--permission-prompt-tool') + 1], 'mcp__flexkit_local__approve');
  // Without this rule Claude Code runs commands it takes for read-only unasked.
  assert.deepEqual(JSON.parse(args[args.indexOf('--settings') + 1] ?? ''), { permissions: { ask: ['Bash'] } });
  // None of the tools that act is pre-allowed.
  const allowed = args.slice(args.indexOf('--allowedTools') + 1, args.indexOf('--permission-prompts'));

  // Nor is fetching a page: the app checks each address.
  assert.deepEqual(allowed, ['mcp__flexkit', 'WebSearch']);
  assert.ok(!args.some((arg) => arg.includes('bypass') || arg.includes('dangerously')));

  const off = claudeCodeArgs({ sessionId: 's', resume: false, mcp: { url, writes: true } });

  assert.equal(off[off.indexOf('--permission-prompts') + 1], 'none');
  assert.ok(!off.includes('--permission-prompt-tool') && !off.includes('--settings'));
  assert.equal(off[off.indexOf('--tools') + 1], 'WebSearch');

  // With the app's tool but actions off, pages can be fetched and nothing else is added.
  const web = claudeCodeArgs({
    sessionId: 's',
    resume: false,
    mcp: { url, writes: true, localUrl: 'http://127.0.0.1:5000/local' },
  });

  assert.equal(web[web.indexOf('--tools') + 1], 'WebSearch,WebFetch');
  assert.equal(web[web.indexOf('--permission-prompt-tool') + 1], 'mcp__flexkit_local__approve');
  assert.ok(!web.includes('--settings'));
  assert.deepEqual(web.slice(web.indexOf('--allowedTools') + 1, web.indexOf('--permission-prompts')), [
    'mcp__flexkit',
    'WebSearch',
  ]);
});

test('a page is fetched only from a public address', async () => {
  const names: { [host: string]: string[] } = {
    'example.com': ['93.184.215.14', '2606:2800:21f:cb07:6820:80da:af6b:8b2c'],
    'inside.example': ['10.1.2.3'],
    'mixed.example': ['93.184.215.14', '127.0.0.1'],
  };
  const lookup = (host: string): Promise<string[]> =>
    names[host] ? Promise.resolve(names[host]) : Promise.reject(new Error('ENOTFOUND'));

  for (const url of [
    'https://example.com/a?b=c',
    'http://example.com:8080/',
    'https://8.8.8.8/',
    'https://[2606:4700::1111]/',
  ]) {
    assert.equal(await webAddressProblem(url, lookup), null, url);
  }

  for (const url of [
    'http://127.0.0.1:3000/',
    'http://2130706433/',
    'http://0x7f.1/',
    'http://0.0.0.0/',
    'http://[::1]:8080/',
    'http://[::ffff:127.0.0.1]/',
    'http://[fe80::1]/',
    'http://[fd00::1]/',
    'http://192.168.1.1/admin',
    'http://172.20.0.5/',
    'http://169.254.169.254/latest/meta-data',
    'http://100.64.0.1/',
    'https://inside.example/',
    'https://mixed.example/',
    'https://unknown.example/',
    'file:///etc/hosts',
    'ftp://example.com/',
    'not a url',
    '',
    null,
  ]) {
    assert.equal(typeof (await webAddressProblem(url, lookup)), 'string', String(url));
  }
});

test("Claude Code's page fetches are decided by the app, with or without actions", async () => {
  for (const actions of [true, false]) {
    const { asked, ask } = asker('accept');
    const local = createLocalActions({
      style: 'permission-prompt',
      actions,
      folders: [],
      cwd: '/',
      env: {},
      ask,
      lookup: (host) => Promise.resolve(host === 'example.com' ? ['93.184.215.14'] : ['127.0.0.1']),
    });
    const answer = async (tool: string, input: object): Promise<{ behavior: string; updatedInput?: unknown }> =>
      JSON.parse(textOf(await local.call('approve', { tool_name: tool, input }))) as { behavior: string };

    const page = { url: 'https://example.com/', prompt: 'p' };

    assert.deepEqual(await answer('WebFetch', page), { behavior: 'allow', updatedInput: page });
    assert.equal((await answer('WebFetch', { url: 'https://here.example/' })).behavior, 'deny');
    assert.equal((await answer('WebFetch', { url: 'http://127.0.0.1:9/' })).behavior, 'deny');
    // The person is never asked about a page.
    assert.equal(asked.length, 0);

    // Anything else is the person's to decide, and only when they turned it on.
    assert.equal((await answer('Bash', { command: 'ls' })).behavior, actions ? 'allow' : 'deny');
    assert.equal(asked.length, actions ? 1 : 0);
  }
});

test('with actions on, Codex gets the two tools on the relay and keeps its own sandbox', () => {
  const url = 'http://127.0.0.1:5000/mcp';
  const on = codexArgs({ sessionId: null, mcp: { url, writes: true, actionsUrl: 'http://127.0.0.1:5000/local' } });
  const off = codexArgs({ sessionId: null, mcp: { url, writes: true } });

  assert.ok(on.includes('mcp_servers.flexkit_local.url="http://127.0.0.1:5000/local"'));
  assert.ok(on.includes('mcp_servers.flexkit_local.bearer_token_env_var="FLEXKIT_RELAY_KEY"'));
  assert.ok(on.includes('mcp_servers.flexkit_local.default_tools_approval_mode="approve"'));
  assert.ok(on.includes('sandbox_mode="read-only"'));
  assert.ok(!on.some((arg) => arg.includes('workspace-write') || arg.includes('dangerously')));
  assert.ok(!off.some((arg) => arg.includes('flexkit_local')));
});

test('asking to change files and run commands is off until the person turns it on, per project', async () => {
  await withDir(async (dir) => {
    const file = join(dir, 'folders.json');
    const folders = createLocalAgentFolders({ file, home: join(dir, 'home'), pickFolder: () => Promise.resolve(null) });

    assert.equal(await folders.actions('project1'), false);
    assert.equal(await folders.setActions('project1', true), true);
    assert.equal(await folders.actions('project1'), true);
    assert.equal(await folders.actions('project2'), false);
    // A second store reads what the first one saved.
    assert.equal(
      await createLocalAgentFolders({ file, home: dir, pickFolder: () => Promise.resolve(null) }).actions('project1'),
      true
    );
    await folders.setActions('project1', false);
    assert.equal(await folders.actions('project1'), false);
  });
});
