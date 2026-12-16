import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { LocalAgentChats } from './chats.ts';
import { claudeCodeArgs, createClaudeCodeTranslator } from './claude-code.ts';
import { codexArgs, createCodexTranslator } from './codex.ts';
import { shownPath } from './driver.ts';
import { createLocalAgentFolders } from './folders.ts';
import { createLocalAgentHandler } from './routes.ts';
import { LocalAgentRefusal } from './service.ts';
import type { LocalAgentService } from './service.ts';

async function withHome(run: (home: string) => Promise<void>): Promise<void> {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'flexkit-folders-')));

  try {
    await run(home);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}

test('picked folders are kept per project, by their real location, until removed or gone', async () => {
  await withHome(async (home) => {
    const data = join(home, 'data');
    const more = join(home, 'more');
    const link = join(home, 'link');
    let picked: string | null = link;

    await mkdir(join(data, 'inner'), { recursive: true });
    await mkdir(more);
    await symlink(data, link);

    const file = join(home, 'app', 'folders.json');
    const folders = createLocalAgentFolders({ file, home, pickFolder: () => Promise.resolve(picked) });

    assert.deepEqual(await folders.list('project1'), []);
    assert.deepEqual(await folders.add('project1'), [data]);

    picked = more;
    assert.deepEqual(await folders.add('project1'), [data, more]);
    assert.deepEqual(await folders.list('project2'), []);

    // A second store reads what the first one saved.
    const reopened = createLocalAgentFolders({ file, home, pickFolder: () => Promise.resolve(null) });

    assert.deepEqual(await reopened.list('project1'), [data, more]);

    // Cancelling the dialog, picking a folder again, or one inside a shared folder changes nothing.
    for (const again of [null, data, join(data, 'inner')]) {
      picked = again;
      assert.deepEqual(await folders.add('project1'), [data, more]);
    }

    assert.deepEqual(await folders.remove('project1', '/not/shared'), [data, more]);
    assert.deepEqual(await folders.remove('project1', { path: data }), [data, more]);
    assert.deepEqual(await folders.remove('project1', data), [more]);

    await rm(more, { recursive: true });
    assert.deepEqual(await folders.list('project1'), []);
  });
});

test('a folder that contains shared ones takes their place', async () => {
  await withHome(async (home) => {
    const outer = join(home, 'outer');
    const inner = join(outer, 'inner');
    let picked = inner;

    await mkdir(inner, { recursive: true });

    const folders = createLocalAgentFolders({
      file: join(home, 'folders.json'),
      home: join(home, 'elsewhere'),
      pickFolder: () => Promise.resolve(picked),
    });

    assert.deepEqual(await folders.add('project1'), [inner]);
    picked = outer;
    assert.deepEqual(await folders.add('project1'), [outer]);
  });
});

test('the home folder and anything above it cannot be picked', async () => {
  await withHome(async (root) => {
    const home = join(root, 'Users', 'someone');
    let picked = home;

    await mkdir(home, { recursive: true });

    const folders = createLocalAgentFolders({
      file: join(root, 'folders.json'),
      home,
      pickFolder: () => Promise.resolve(picked),
    });

    for (const path of [home, join(root, 'Users'), '/']) {
      picked = path;
      await assert.rejects(folders.add('project1'), LocalAgentRefusal, path);
    }

    picked = join(home, 'missing');
    await assert.rejects(folders.add('project1'), LocalAgentRefusal);
    assert.deepEqual(await folders.list('project1'), []);
  });
});

test('the folder routes add in the app and never take a folder to add from the page', async () => {
  const calls: string[] = [];
  let acting = false;
  const handle = createLocalAgentHandler({
    protocol: 1,
    agents: {} as LocalAgentService,
    chats: {} as LocalAgentChats,
    folders: {
      list: (projectId) => {
        calls.push(`list ${projectId}`);

        return Promise.resolve(['/Users/someone/data']);
      },
      add: (projectId) => {
        calls.push(`add ${projectId}`);

        return Promise.reject(new LocalAgentRefusal('Choose a folder inside your home folder, not all of it.'));
      },
      remove: (projectId, path) => {
        calls.push(`remove ${projectId} ${String(path)}`);

        return Promise.resolve([]);
      },
      actions: () => Promise.resolve(acting),
      setActions: (projectId, enabled) => {
        calls.push(`actions ${projectId} ${String(enabled)}`);
        acting = enabled;

        return Promise.resolve(enabled);
      },
    },
  });
  const url = 'flexkit://app/api/flexkit/project1/local-agent/folders';
  const post = (body: unknown): Promise<Response> =>
    handle(new Request(url, { method: 'POST', body: JSON.stringify(body) }), {
      projectId: 'project1',
      path: '/folders',
    });

  const shown = await handle(new Request(url), { projectId: 'project1', path: '/folders' });

  assert.deepEqual(await shown.json(), { actions: false, folders: ['/Users/someone/data'] });

  const removed = await post({ action: 'remove', folder: '/Users/someone/data' });

  assert.deepEqual(await removed.json(), { actions: false, folders: ['/Users/someone/data'] });

  // A path sent along with `add` is not looked at: the dialog decides.
  const refused = await post({ action: 'add', folder: '/etc' });

  assert.equal(refused.status, 409);
  assert.equal((await post({ folder: '/etc' })).status, 400);
  assert.equal((await post({ action: 'set', folder: '/etc' })).status, 400);
  assert.equal((await post({ action: 'remove' })).status, 400);
  assert.equal((await post({ action: 'set-actions', enabled: 'yes' })).status, 400);

  const turnedOn = await post({ action: 'set-actions', enabled: true });

  assert.deepEqual(await turnedOn.json(), { actions: true, folders: ['/Users/someone/data'] });
  assert.deepEqual(
    calls.filter((call) => !call.startsWith('list')),
    ['remove project1 /Users/someone/data', 'add project1', 'actions project1 true']
  );
});

test('with folders, Claude Code gets its reading tools only, confined to them', () => {
  const args = claudeCodeArgs({
    sessionId: 's',
    resume: false,
    folders: ['/Users/someone/data', '/Users/someone/My Files'],
  });

  assert.equal(args[args.indexOf('--tools') + 1], 'Read,Glob,Grep,WebSearch,WebFetch');
  assert.deepEqual(args.slice(args.indexOf('--add-dir') + 1, args.indexOf('--add-dir') + 4), [
    '/Users/someone/data',
    '/Users/someone/My Files',
    '--append-system-prompt',
  ]);
  // The reading tools are not pre-allowed: they are confined to the folders instead.
  assert.ok(!args.slice(args.indexOf('--allowedTools'), args.indexOf('--permission-prompts')).includes('Read'));
  assert.equal(args[args.indexOf('--permission-prompts') + 1], 'none');
  assert.ok(args.includes('--restricted'));
  assert.deepEqual(args.slice(-2), ['--session-id', 's']);

  for (const tool of ['Bash', 'Write', 'Edit']) {
    assert.ok(!args.some((arg, index) => args[index - 1] !== '--append-system-prompt' && arg.includes(tool)), tool);
  }

  const without = claudeCodeArgs({ sessionId: 's', resume: false });

  assert.equal(without[without.indexOf('--tools') + 1], 'WebSearch,WebFetch');
  assert.ok(!without.includes('--add-dir'));
});

test('with folders, Codex gets its shell under a profile that reads them and nothing else of the person', () => {
  const folders = ['/Users/someone/data', '/Users/someone/My "Files"'];
  const first = codexArgs({ sessionId: null, folders });
  const later = codexArgs({ sessionId: 'thread-1', folders });

  for (const args of [first, later]) {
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
  }

  assert.deepEqual(later.slice(-2), ['thread-1', '-']);
});

test("Claude Code's own tools are reported as what the agent is doing, with paths from the folder", () => {
  const translator = createClaudeCodeTranslator('s', ['/Users/someone/data']);
  const event = (inner: object): string => JSON.stringify({ type: 'stream_event', event: inner });
  const call = (index: number, id: string, name: string, input: object): string[] => [
    event({ type: 'content_block_start', index, content_block: { type: 'tool_use', id, name } }),
    event({
      type: 'content_block_delta',
      index,
      delta: { type: 'input_json_delta', partial_json: JSON.stringify(input) },
    }),
    event({ type: 'content_block_stop', index }),
  ];
  const chunks = [
    event({ type: 'message_start' }),
    ...call(0, 't1', 'Read', { file_path: '/Users/someone/data/sub/categories.csv' }),
    ...call(1, 't2', 'Glob', { pattern: '**/*.csv' }),
    ...call(2, 't3', 'Grep', { pattern: 'lamp' }),
    ...call(3, 't4', 'Read', { file_path: '/etc/hosts' }),
    ...call(4, 't5', 'mcp__flexkit__search_schema', { query: 'x' }),
    JSON.stringify({
      type: 'user',
      message: { content: [{ type: 'tool_result', tool_use_id: 't4', is_error: true, content: 'outside' }] },
    }),
  ].flatMap((line) => translator.push(line));

  assert.deepEqual(chunks, [
    { type: 'activity', id: 't1', label: 'Reading sub/categories.csv' },
    { type: 'activity', id: 't2', label: 'Looking for files named **/*.csv' },
    { type: 'activity', id: 't3', label: 'Searching files for "lamp"' },
    { type: 'activity', id: 't4', label: 'Reading /etc/hosts' },
    { type: 'tool-call', id: 't5', name: 'search_schema', input: { query: 'x' } },
    { type: 'tool-result', id: 't4', error: 'outside' },
  ]);
});

test('a command Codex runs is reported as what the agent is doing', () => {
  const translator = createCodexTranslator();
  const item = { id: 'item_0', type: 'command_execution', command: "/bin/zsh -lc 'cat categories.csv'" };
  const chunks = [
    JSON.stringify({ type: 'item.started', item: { ...item, status: 'in_progress', exit_code: null } }),
    JSON.stringify({ type: 'item.completed', item: { ...item, status: 'failed', exit_code: 1 } }),
  ].flatMap((line) => translator.push(line));

  assert.deepEqual(chunks, [
    { type: 'activity', id: 'item_0', label: 'Running cat categories.csv' },
    { type: 'tool-result', id: 'item_0', error: null },
  ]);
  assert.deepEqual(
    translator.push(
      JSON.stringify({
        type: 'item.started',
        item: { id: 'item_1', type: 'command_execution', command: '/bin/zsh -c pwd' },
      })
    ),
    [{ type: 'activity', id: 'item_1', label: 'Running pwd' }]
  );
});

test('a path is shown from the folder it is in, with the folder named when there are several', () => {
  assert.equal(shownPath(['/a/data'], '/a/data/sub/x.csv'), 'sub/x.csv');
  assert.equal(shownPath(['/a/data', '/a/more'], '/a/more/x.csv'), 'more/x.csv');
  assert.equal(shownPath(['/a/data'], '/a/database/x.csv'), '/a/database/x.csv');
  assert.equal(shownPath([], '/a/x.csv'), '/a/x.csv');
});
