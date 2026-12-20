import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { LOCAL_AGENTS, parseAgentVersion } from './catalog.ts';
import type { LocalAgentCommandResult, LocalAgentDefinition } from './catalog.ts';
import { detectAgent, readShellPath, searchDirs } from './detect.ts';
import type { DetectDeps } from './detect.ts';
import { createLocalAgentService, LocalAgentRefusal } from './service.ts';
import { createLocalAgentSettingsStore, parseLocalAgentSettings } from './settings.ts';

const IDS = LOCAL_AGENTS.map((agent) => agent.id);

function definition(id: string): LocalAgentDefinition {
  const found = LOCAL_AGENTS.find((agent) => agent.id === id);

  assert.ok(found);

  return found;
}

/** A computer with the given programs: path -> what each argument list answers. */
function fakeDeps(
  programs: { [path: string]: (args: string[]) => LocalAgentCommandResult },
  overrides: Partial<DetectDeps> = {}
): DetectDeps & { runs: string[]; homes: (string | undefined)[] } {
  const runs: string[] = [];
  /** The Codex home each program was started with. */
  const homes: (string | undefined)[] = [];

  return {
    env: { PATH: '/usr/bin', SHELL: '/bin/zsh' },
    platform: 'darwin',
    home: '/Users/someone',
    isExecutable: (path) => Promise.resolve(path in programs),
    run: (file, args, options) => {
      runs.push(`${file} ${args.join(' ')}`);
      homes.push(options.env.CODEX_HOME);

      return Promise.resolve(programs[file]?.(args) ?? { code: null, stdout: '' });
    },
    runs,
    homes,
    ...overrides,
  };
}

const claudeProgram =
  (signedIn: boolean) =>
  (args: string[]): LocalAgentCommandResult =>
    args[0] === '--version'
      ? { code: 0, stdout: '2.1.341 (Claude Code)\n' }
      : { code: signedIn ? 0 : 1, stdout: JSON.stringify({ loggedIn: signedIn, email: 'person@example.com' }) };

test('versions are read from what the programs print', () => {
  assert.equal(parseAgentVersion('2.1.341 (Claude Code)\n'), '2.1.341');
  assert.equal(parseAgentVersion('codex-cli 0.163.0'), '0.163.0');
  assert.equal(parseAgentVersion('nothing here'), null);
});

test('sign-in is read from the status command, not from credentials', () => {
  const claude = definition('claude-code');
  const codex = definition('codex');

  assert.equal(claude.isSignedIn({ code: 0, stdout: '{"loggedIn":true}' }), true);
  assert.equal(claude.isSignedIn({ code: 0, stdout: '{"loggedIn":false}' }), false);
  assert.equal(claude.isSignedIn({ code: 1, stdout: '{"loggedIn":true}' }), false);
  assert.equal(claude.isSignedIn({ code: 0, stdout: 'Logged in' }), true);
  assert.equal(claude.isSignedIn({ code: null, stdout: '' }), false);
  assert.equal(codex.isSignedIn({ code: 0, stdout: 'Logged in using ChatGPT' }), true);
  assert.equal(codex.isSignedIn({ code: 1, stdout: '' }), false);
});

test("the login shell's PATH is read between marks, with the app's PATH as the fallback", async () => {
  const shell = (stdout: string): DetectDeps => fakeDeps({ '/bin/zsh': () => ({ code: 0, stdout }) });

  assert.equal(await readShellPath(shell('motd\n__FLEXKIT_PATH__/a:/b__FLEXKIT_PATH__')), '/a:/b');
  assert.equal(await readShellPath(shell('no marks')), '/usr/bin');
  assert.equal(await readShellPath(shell('__FLEXKIT_PATH____FLEXKIT_PATH__')), '/usr/bin');
  assert.equal(await readShellPath(fakeDeps({}, { platform: 'win32' })), '/usr/bin');
  assert.equal(await readShellPath(fakeDeps({}, { env: { PATH: '/x', SHELL: 'zsh' } })), '/x');
});

test('search folders keep the shell order, add the common ones and drop repeats and relative entries', () => {
  const dirs = searchDirs('/opt/homebrew/bin:relative:/custom:/opt/homebrew/bin', '/Users/someone');

  assert.deepEqual(dirs.slice(0, 2), ['/opt/homebrew/bin', '/custom']);
  assert.ok(dirs.includes('/Users/someone/.local/bin'));
  assert.equal(dirs.filter((dir) => dir === '/opt/homebrew/bin').length, 1);
  assert.ok(!dirs.includes('relative'));
});

test('an agent is found on the search folders and asked for its version and sign-in', async () => {
  const deps = fakeDeps({ '/custom/claude': claudeProgram(true) });
  const found = await detectAgent(definition('claude-code'), { dirs: ['/empty', '/custom'], deps });

  assert.deepEqual(found, { installed: true, path: '/custom/claude', version: '2.1.341', signedIn: true });
  assert.deepEqual(deps.runs, ['/custom/claude --version', '/custom/claude auth status --json']);

  const signedOut = await detectAgent(definition('claude-code'), {
    dirs: ['/custom'],
    deps: fakeDeps({ '/custom/claude': claudeProgram(false) }),
  });

  assert.deepEqual(signedOut, { installed: true, path: '/custom/claude', version: '2.1.341', signedIn: false });
});

test('a missing, relative or broken program is not installed', async () => {
  const missing = { installed: false, path: null, version: null, signedIn: false };
  const claude = definition('claude-code');

  assert.deepEqual(await detectAgent(claude, { dirs: ['/custom'], deps: fakeDeps({}) }), missing);
  assert.deepEqual(
    await detectAgent(claude, { customPath: 'claude', dirs: [], deps: fakeDeps({ claude: claudeProgram(true) }) }),
    missing
  );
  assert.deepEqual(
    await detectAgent(claude, {
      dirs: ['/custom'],
      deps: fakeDeps({ '/custom/claude': () => ({ code: 127, stdout: '' }) }),
    }),
    missing
  );
});

test('a picked location replaces the lookup', async () => {
  const deps = fakeDeps({ '/custom/claude': claudeProgram(true), '/picked/claude': claudeProgram(true) });
  const found = await detectAgent(definition('claude-code'), { customPath: '/picked/claude', dirs: ['/custom'], deps });

  assert.equal(found.path, '/picked/claude');
});

test('stored settings keep only well-formed entries for known agents', () => {
  const parsed = parseLocalAgentSettings(
    JSON.stringify({
      agents: {
        'claude-code': { enabled: true, path: '/picked/claude' },
        codex: { enabled: 'yes', path: 'relative' },
        other: { enabled: true },
      },
    }),
    IDS
  );

  assert.deepEqual(parsed, {
    agents: { 'claude-code': { enabled: true, path: '/picked/claude' }, codex: { enabled: false } },
  });
  assert.deepEqual(parseLocalAgentSettings('not json', IDS), { agents: {} });
  assert.deepEqual(parseLocalAgentSettings('{"agents":[]}', IDS), { agents: {} });
  assert.deepEqual(parseLocalAgentSettings('null', IDS), { agents: {} });
});

test('settings persist, are private to the person, and nothing is on by default', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'flexkit-local-agents-'));
  const file = join(dir, 'nested', 'local-agents.json');

  try {
    const store = createLocalAgentSettingsStore(file, IDS);

    assert.deepEqual(await store.read(), { agents: {} });

    await Promise.all([
      store.update('claude-code', { enabled: true }),
      store.update('codex', { path: '/picked/codex' }),
    ]);

    const reopened = await createLocalAgentSettingsStore(file, IDS).read();

    assert.deepEqual(reopened, {
      agents: { 'claude-code': { enabled: true }, codex: { enabled: false, path: '/picked/codex' } },
    });
    assert.equal((await stat(file)).mode & 0o777, 0o600);
    assert.equal(JSON.parse(await readFile(file, 'utf8')).version, 1);

    await store.update('codex', { path: null });

    assert.deepEqual((await store.read()).agents.codex, { enabled: false });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

async function withService(
  programs: { [path: string]: (args: string[]) => LocalAgentCommandResult },
  body: (context: {
    service: ReturnType<typeof createLocalAgentService>;
    deps: ReturnType<typeof fakeDeps>;
    pick: { next: string | null };
    clock: { now: number };
  }) => Promise<void>
): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'flexkit-local-agents-'));
  const deps = fakeDeps({
    '/bin/zsh': () => ({ code: 0, stdout: '__FLEXKIT_PATH__/custom__FLEXKIT_PATH__' }),
    ...programs,
  });
  const pick = { next: null as string | null };
  const clock = { now: 1_000_000 };

  try {
    const service = createLocalAgentService({
      definitions: LOCAL_AGENTS,
      settings: createLocalAgentSettingsStore(join(dir, 'local-agents.json'), IDS),
      deps,
      pickFile: () => Promise.resolve(pick.next),
      now: () => clock.now,
    });

    await body({ service, deps, pick, clock });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('the list reports every agent without account details, and nothing starts enabled', async () => {
  await withService({ '/custom/claude': claudeProgram(true) }, async ({ service }) => {
    const agents = await service.list();

    assert.deepEqual(
      agents.map(({ id, enabled, installed, signedIn, version, path, customPath }) => ({
        id,
        enabled,
        installed,
        signedIn,
        version,
        path,
        customPath,
      })),
      [
        {
          id: 'claude-code',
          enabled: false,
          installed: true,
          signedIn: true,
          version: '2.1.341',
          path: '/custom/claude',
          customPath: false,
        },
        {
          id: 'codex',
          enabled: false,
          installed: false,
          signedIn: false,
          version: null,
          path: null,
          customPath: false,
        },
      ]
    );
    assert.ok(!JSON.stringify(agents).includes('person@example.com'));
  });
});

test('detections are reused briefly and the shell is started once', async () => {
  await withService({ '/custom/claude': claudeProgram(true) }, async ({ service, deps, clock }) => {
    await service.list();
    await service.list();

    assert.equal(deps.runs.filter((run) => run.startsWith('/bin/zsh')).length, 1);
    assert.equal(deps.runs.filter((run) => run === '/custom/claude --version').length, 1);

    await service.list({ fresh: true });
    clock.now += 6_000;
    await service.list();

    assert.equal(deps.runs.filter((run) => run === '/custom/claude --version').length, 3);
    assert.equal(deps.runs.filter((run) => run.startsWith('/bin/zsh')).length, 1);
  });
});

test('only an installed agent can be turned on', async () => {
  await withService({ '/custom/claude': claudeProgram(false) }, async ({ service }) => {
    assert.equal((await service.setEnabled('claude-code', true))?.enabled, true);
    assert.equal((await service.list())[0]?.enabled, true);
    assert.equal((await service.setEnabled('claude-code', false))?.enabled, false);
    await assert.rejects(service.setEnabled('codex', true), LocalAgentRefusal);
    assert.equal(await service.setEnabled('unknown', true), null);
  });
});

test('a picked program must answer as the agent, and resetting it goes back to the lookup', async () => {
  await withService(
    {
      '/picked/codex': (args) => ({ code: 0, stdout: args[0] === '--version' ? 'codex-cli 0.163.0' : '' }),
      '/bin/ls': () => ({ code: 2, stdout: '' }),
    },
    async ({ service, pick }) => {
      pick.next = '/bin/ls';
      await assert.rejects(service.choosePath('codex'), LocalAgentRefusal);
      assert.equal((await service.list())[1]?.customPath, false);

      pick.next = null;
      assert.equal((await service.choosePath('codex'))?.installed, false);

      pick.next = '/picked/codex';

      const picked = await service.choosePath('codex');

      assert.deepEqual(
        { installed: picked?.installed, path: picked?.path, customPath: picked?.customPath, version: picked?.version },
        { installed: true, path: '/picked/codex', customPath: true, version: '0.163.0' }
      );

      await service.setEnabled('codex', true);

      const reset = await service.resetPath('codex');

      assert.deepEqual(
        { installed: reset?.installed, customPath: reset?.customPath, enabled: reset?.enabled },
        { installed: false, customPath: false, enabled: false }
      );
      assert.equal(await service.choosePath('unknown'), null);
      assert.equal(await service.resetPath('unknown'), null);
    }
  );
});

test("an agent with a home of its own is checked and signed in to there, not in the person's own", async () => {
  const dir = await mkdtemp(join(tmpdir(), 'flexkit-local-agents-'));
  const home = join(dir, "it's home", 'codex-home');
  const deps = fakeDeps({
    '/bin/zsh': () => ({ code: 0, stdout: '__FLEXKIT_PATH__/custom__FLEXKIT_PATH__' }),
    '/custom/claude': claudeProgram(true),
    '/custom/codex': (args) =>
      args[0] === '--version' ? { code: 0, stdout: 'codex-cli 0.178.0' } : { code: 1, stdout: '' },
  });

  try {
    const service = createLocalAgentService({
      definitions: LOCAL_AGENTS,
      settings: createLocalAgentSettingsStore(join(dir, 'local-agents.json'), IDS),
      deps,
      pickFile: () => Promise.resolve(null),
      homeDir: (agent) => join(dir, "it's home", `${agent.id}-home`),
    });
    const [claude, codex] = await service.list();

    // Only Codex has one: Claude Code can leave the person's setup out by itself.
    assert.equal(claude?.signInCommand, 'claude auth login');
    assert.equal(codex?.signedIn, false);
    // Safe to paste into a shell whatever the folder is called.
    assert.equal(codex?.signInCommand, `CODEX_HOME='${home.replace("'", "'\\''")}' codex login`);
    assert.deepEqual([...new Set(deps.homes)], [undefined, home]);
    // The folder is there for the sign-in to use, and private.
    assert.equal((await stat(home)).mode & 0o777, 0o700);

    await service.setEnabled('codex', true);
    assert.deepEqual((await service.launch('codex')).env, { CODEX_HOME: home });
    await service.setEnabled('claude-code', true);
    assert.deepEqual((await service.launch('claude-code')).env, {});
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
