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
import { fetchLatestVersion, isNewerVersion, latestVersionSource } from './latest-version.ts';
import { startCommand } from './own-command.ts';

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
    realPath: (path) => Promise.resolve(path),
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
      latestVersion: () => Promise.resolve(null),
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
      latestVersion: () => Promise.resolve(null),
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

test("signing in runs the program's own command, and the program says whether it worked", async () => {
  const dir = await mkdtemp(join(tmpdir(), 'flexkit-sign-in-'));
  let signedIn = false;
  const deps = fakeDeps(
    {
      '/bin/zsh': () => ({ code: 0, stdout: '__FLEXKIT_PATH__/custom__FLEXKIT_PATH__' }),
      '/custom/codex': (args) =>
        args[0] === '--version' ? { code: 0, stdout: 'codex-cli 0.180.0' } : { code: signedIn ? 0 : 1, stdout: '' },
    },
    { env: { PATH: '/usr/bin', SHELL: '/bin/zsh', CLAUDECODE: '1' } }
  );
  const started: { path: string; args: readonly string[]; env: NodeJS.ProcessEnv; end: () => void }[] = [];
  let stops = 0;
  const service = createLocalAgentService({
    definitions: LOCAL_AGENTS,
    settings: createLocalAgentSettingsStore(join(dir, 'local-agents.json'), IDS),
    deps,
    homeDir: (agent) => join(dir, `${agent.id}-home`),
    latestVersion: () => Promise.resolve(null),
    pickFile: () => Promise.resolve(null),
    startCommand: ({ path, args, env }) => {
      let end = (): void => undefined;
      const done = new Promise<void>((resolve) => {
        end = resolve;
      });

      started.push({ path, args, env, end });

      return {
        done,
        stop: () => {
          stops += 1;
          end();
        },
      };
    },
  });
  const codex = async (): Promise<object> => {
    const found = (await service.list()).find((agent) => agent.id === 'codex');

    return { signedIn: found?.signedIn, signingIn: found?.signingIn, failed: found?.signInFailed ?? false };
  };
  const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 20));

  try {
    // Two clicks open one sign-in, in the folder Flexkit keeps for Codex, with the app's own session markers left out.
    const [first] = await Promise.all([service.signIn('codex'), service.signIn('codex')]);

    assert.equal(first?.signingIn, true);
    assert.equal(started.length, 1);
    assert.deepEqual([started[0]?.path, started[0]?.args], ['/custom/codex', ['login']]);
    assert.equal(started[0]?.env.CODEX_HOME, join(dir, 'codex-home'));
    assert.equal(started[0]?.env.CLAUDECODE, undefined);
    assert.equal(started[0]?.env.PATH?.startsWith('/custom'), true);

    // The program ending is not success: it is asked.
    started[0]?.end();
    await settle();
    assert.deepEqual(await codex(), { signedIn: false, signingIn: false, failed: true });

    // Cancelling is the person's own choice, not a failure.
    await service.signIn('codex');
    assert.deepEqual(await codex(), { signedIn: false, signingIn: true, failed: false });
    assert.equal((await service.cancelSignIn('codex'))?.signingIn, false);
    await settle();
    assert.equal(stops, 1);
    assert.deepEqual(await codex(), { signedIn: false, signingIn: false, failed: false });

    // Cancelled and started again at once: the first one ending leaves the second open.
    await service.signIn('codex');
    await service.cancelSignIn('codex');
    await service.signIn('codex');
    await settle();
    assert.deepEqual(await codex(), { signedIn: false, signingIn: true, failed: false });
    await service.cancelSignIn('codex');

    // Finished in the browser: the next look shows it, without the short cache in the way.
    await service.signIn('codex');
    signedIn = true;
    started[4]?.end();
    await settle();
    assert.deepEqual(await codex(), { signedIn: true, signingIn: false, failed: false });

    // Signed in already, not installed, not known.
    await service.signIn('codex');
    assert.equal(started.length, 5);
    await assert.rejects(service.signIn('claude-code'), /not found on this computer/);
    assert.equal(await service.signIn('other'), null);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('a program command can be stopped, ends by itself after its limit, and one that cannot start is over', async () => {
  const target = { args: ['-e', 'setInterval(() => {}, 1000)'], cwd: tmpdir(), env: { PATH: process.env.PATH } };
  const stopped = startCommand({ ...target, path: process.execPath });

  setTimeout(stopped.stop, 50);
  await stopped.done;
  stopped.stop();
  await startCommand({ ...target, path: process.execPath, limitMs: 50 }).done;
  await startCommand({ ...target, path: '/nowhere/codex' }).done;
});

/** A computer with Codex on it, whose updates and sign-ins the test ends itself. */
async function withUpdates(
  body: (context: {
    service: ReturnType<typeof createLocalAgentService>;
    codex: { version: string | null; signedIn: boolean; delay: number };
    registry: { latest: string | null; lookups: number };
    clock: { now: number };
    busy: { value: boolean };
    started: { args: readonly string[]; env: NodeJS.ProcessEnv; limitMs?: number | null; end: () => void }[];
    agent: (id?: string) => Promise<{ [key: string]: unknown }>;
    settle: () => Promise<void>;
  }) => Promise<void>
): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'flexkit-update-'));
  const codex = { version: '0.178.0' as string | null, signedIn: true, delay: 0 };
  const registry = { latest: '0.180.0' as string | null, lookups: 0 };
  const clock = { now: 1_000_000 };
  const busy = { value: false };
  const started: { args: readonly string[]; env: NodeJS.ProcessEnv; limitMs?: number | null; end: () => void }[] = [];
  const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 30));
  const base = fakeDeps({ '/bin/zsh': () => ({ code: 0, stdout: '__FLEXKIT_PATH__/custom__FLEXKIT_PATH__' }) });
  const service = createLocalAgentService({
    definitions: LOCAL_AGENTS,
    settings: createLocalAgentSettingsStore(join(dir, 'local-agents.json'), IDS),
    deps: {
      ...base,
      isExecutable: (path) => Promise.resolve(path === '/custom/codex' && codex.version !== null),
      run: async (file, args, options) => {
        if (file !== '/custom/codex') {
          return base.run(file, args, options);
        }

        const { version, signedIn, delay } = { ...codex };

        // Answers with what was true when it was asked, however long that takes.
        await new Promise((resolve) => setTimeout(resolve, delay));

        return args[0] === '--version'
          ? { code: version === null ? 1 : 0, stdout: `codex-cli ${version ?? ''}` }
          : { code: signedIn ? 0 : 1, stdout: '' };
      },
    },
    homeDir: (agent) => join(dir, `${agent.id}-home`),
    pickFile: () => Promise.resolve(null),
    now: () => clock.now,
    isBusy: () => busy.value,
    latestVersion: () => {
      registry.lookups += 1;

      return Promise.resolve(registry.latest);
    },
    startCommand: ({ args, env, limitMs }) => {
      let end = (): void => undefined;
      const done = new Promise<void>((resolve) => {
        end = resolve;
      });

      started.push({ args, env, limitMs, end });

      return { done, stop: end };
    },
  });
  const agent = async (id = 'codex'): Promise<{ [key: string]: unknown }> => {
    const found = (await service.list()).find((item) => item.id === id);

    return {
      version: found?.version,
      newVersion: found?.newVersion,
      updating: found?.updating,
      failed: found?.updateFailed ?? false,
    };
  };

  try {
    // The first look starts the lookup and does not wait for it.
    assert.equal((await service.list()).find((item) => item.id === 'codex')?.checkingForUpdate, true);
    await settle();
    await body({ service, codex, registry, clock, busy, started, agent, settle });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("an update runs the program's own command, and the program says whether it worked", async () => {
  await withUpdates(async ({ service, codex, registry, clock, started, agent, settle }) => {
    await service.setEnabled('codex', true);
    assert.deepEqual(await agent(), { version: '0.178.0', newVersion: '0.180.0', updating: false, failed: false });
    // A program that is not here is not looked up, and the others not again at once.
    assert.equal((await agent('claude-code')).newVersion, undefined);
    assert.equal(registry.lookups, 1);

    await Promise.all([service.update('codex'), service.update('codex')]);
    assert.deepEqual(
      started.map((command) => command.args),
      [['update']]
    );
    // Never stopped half way, and with the person's own home: Codex looks there to tell how it was installed.
    assert.equal(started[0]?.limitMs, null);
    assert.equal(started[0]?.env.CODEX_HOME, undefined);
    await assert.rejects(service.launch('codex'), /is updating/);
    await assert.rejects(service.update('claude-code'), /not found on this computer/);
    assert.equal(await service.update('other'), null);

    // It ended with the same version: that is said, and it can be tried again.
    started[0]?.end();
    await settle();
    assert.deepEqual(await agent(), { version: '0.178.0', newVersion: '0.180.0', updating: false, failed: true });
    await service.update('codex');
    codex.version = '0.180.0';
    started[1]?.end();
    await settle();
    assert.deepEqual(await agent(), { version: '0.180.0', newVersion: undefined, updating: false, failed: false });
    assert.equal((await service.launch('codex')).path, '/custom/codex');

    // Nothing newer, nothing to run. Later a new version shows up, and a failed lookup does not hide it.
    await service.update('codex');
    assert.equal(started.length, 2);

    for (const latest of ['0.181.0', null]) {
      registry.latest = latest;
      clock.now += 7 * 60 * 60 * 1000;
      await agent();
      await settle();
      assert.equal((await agent()).newVersion, '0.181.0');
    }
  });
});

test('a program an update has broken is not reported as updated', async () => {
  await withUpdates(async ({ service, codex, clock, started, agent, settle }) => {
    await service.update('codex');
    // Half way through, the program is not there. That is not news: the row stays as it was.
    codex.version = null;
    clock.now += 60_000;
    assert.deepEqual(await agent(), { version: '0.178.0', newVersion: '0.180.0', updating: true, failed: false });
    started[0]?.end();
    await settle();
    assert.deepEqual(await agent(), { version: null, newVersion: '0.180.0', updating: false, failed: true });
  });
});

test("an update, a sign-in and a reply do not get in each other's way", async () => {
  await withUpdates(async ({ service, codex, clock, busy, started, settle }) => {
    busy.value = true;
    await assert.rejects(service.update('codex'), /writing a reply/);
    busy.value = false;

    codex.signedIn = false;
    clock.now += 60_000;
    await service.signIn('codex');
    await assert.rejects(service.update('codex'), /Finish or cancel signing in/);
    await service.cancelSignIn('codex');
    await service.update('codex');
    await assert.rejects(service.signIn('codex'), /is updating/);
    assert.deepEqual(
      started.map((command) => command.args),
      [['login'], ['update']]
    );
    started[1]?.end();
    await settle();
  });
});

test('a slow look that began before a sign-in ended does not hide what came of it', async () => {
  await withUpdates(async ({ service, codex, clock, started, settle }) => {
    codex.signedIn = false;
    clock.now += 60_000;
    await service.signIn('codex');
    clock.now += 60_000;
    codex.delay = 60;

    const slow = service.list();

    await new Promise((resolve) => setTimeout(resolve, 10));
    codex.delay = 0;
    codex.signedIn = true;
    started[0]?.end();
    await settle();
    // The slow one still says a sign-in is open, so the page asks again.
    assert.equal((await slow).find((item) => item.id === 'codex')?.signingIn, true);
    await settle();

    const last = (await service.list()).find((item) => item.id === 'codex');

    assert.deepEqual([last?.signedIn, last?.signingIn], [true, false]);
  });
});

test('a program Homebrew installed is compared with what Homebrew has', async () => {
  const npm = { package: '@openai/codex', tag: 'latest' };
  const real = (path: string) => (): Promise<string> => Promise.resolve(path);

  assert.deepEqual(await latestVersionSource(npm, '/x', real('/opt/homebrew/Caskroom/codex/0.180.0/codex')), {
    cask: 'codex',
  });
  assert.deepEqual(
    await latestVersionSource(npm, '/x', real('/opt/homebrew/lib/node_modules/@openai/codex/x.js')),
    npm
  );
  assert.deepEqual(await latestVersionSource(npm, '/x', () => Promise.reject(new Error('gone'))), npm);

  const asked: string[] = [];
  const version = await fetchLatestVersion({ cask: 'claude-code@latest' }, (url) => {
    asked.push(url as string);

    return Promise.resolve(Response.json({ version: '2.1.352' }));
  });

  assert.equal(version, '2.1.352');
  assert.deepEqual(asked, ['https://formulae.brew.sh/api/cask/claude-code%40latest.json']);
});

test('versions are compared as releases, and only a plain version is taken from the registry', async () => {
  assert.equal(isNewerVersion('0.180.0', '0.99.9'), true);
  assert.equal(isNewerVersion('2.1.352', '2.1.358'), false);
  assert.equal(isNewerVersion('2.1.358', '2.1.358'), false);
  assert.equal(isNewerVersion('0.180.0', '0.181.0-alpha.22'), false);
  assert.equal(isNewerVersion('0.182.0', '0.181.0-alpha.22'), true);
  assert.equal(isNewerVersion('nonsense', '0.181.0'), false);

  const asked: string[] = [];
  const registry =
    (body: unknown, status = 200): typeof fetch =>
    (url) => {
      asked.push(url as string);

      return Promise.resolve(Response.json(body, { status }));
    };
  const source = { package: '@openai/codex', tag: 'latest' };

  assert.equal(await fetchLatestVersion(source, registry({ latest: '0.180.0', alpha: '0.181.0-alpha.22' })), '0.180.0');
  assert.deepEqual(asked, ['https://registry.npmjs.org/-/package/@openai/codex/dist-tags']);
  assert.equal(await fetchLatestVersion(source, registry({ latest: '1.0.0; rm -rf /' })), null);
  assert.equal(await fetchLatestVersion(source, registry({}, 500)), null);
  assert.equal(await fetchLatestVersion(source, () => Promise.reject(new Error('offline'))), null);
});
