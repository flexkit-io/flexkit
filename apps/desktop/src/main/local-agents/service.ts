import { mkdir } from 'node:fs/promises';
import { delimiter } from 'node:path';
import { detectAgent, readShellPath, searchDirs } from './detect.ts';
import type { DetectDeps, LocalAgentDetection } from './detect.ts';
import type { LocalAgentDefinition } from './catalog.ts';
import type { LocalAgentModel } from './models.ts';
import type { LocalAgentSettingsStore } from './settings.ts';
import { agentEnv } from './driver.ts';
import { fetchLatestVersion, isNewerVersion, latestVersionSource } from './latest-version.ts';
import type { LatestVersionSource } from './latest-version.ts';
import { startCommand as startProgramCommand } from './own-command.ts';
import type { RunningCommand, StartCommand } from './own-command.ts';

/** How long a detection is reused: the settings page refetches often, and each detection starts two programs per agent. */
const DETECTION_TTL_MS = 5_000;
/** How long an agent's model list is reused: asking for it starts the program. */
const MODELS_TTL_MS = 10 * 60 * 1000;
/** How often the newest version of a program is looked up. */
const LATEST_TTL_MS = 6 * 60 * 60 * 1000;
/** The same after a lookup that failed. */
const LATEST_RETRY_MS = 5 * 60 * 1000;
/** How long an update holds back chats. One that hangs is left alone after that: stopping it could break the program. */
const UPDATE_WAIT_MS = 30 * 60 * 1000;

/** Asks one agent's program which models it offers. Never rejects; empty when it cannot say. */
export type LocalAgentModelLister = (target: {
  path: string;
  env: NodeJS.ProcessEnv;
  run: DetectDeps['run'];
}) => Promise<LocalAgentModel[]>;

/** One agent as the Studio shows it. Mirrored in the Studio's `apps/ai/local-agents/api.ts`. */
export interface LocalAgentStatus {
  id: string;
  name: string;
  /** The person turned it on in settings. Only then is it offered in chats. */
  enabled: boolean;
  installed: boolean;
  version: string | null;
  signedIn: boolean;
  /** Where the program is; null when it was not found. */
  path: string | null;
  /** The location was picked by the person, not found by the lookup. */
  customPath: boolean;
  signInCommand: string;
  /** The program's sign-in is open in the person's browser. */
  signingIn: boolean;
  /** The last sign-in started from here ended without the person being signed in. */
  signInFailed?: boolean;
  /** Why signing in here is apart from the person's own sign-in, when it is. */
  signInNote?: string;
  /** A later version than the installed one, when there is one. */
  newVersion?: string;
  /** The newest version is being looked up: asking again soon will tell. */
  checkingForUpdate: boolean;
  /** The program's own update is running. */
  updating: boolean;
  /** The last update started from here did not bring `newVersion`, or left the program unable to start. */
  updateFailed?: boolean;
  /** The update as a command, for the person to run in a terminal. */
  updateCommand: string;
  installUrl: string;
  /** The app can run chats with it. */
  chat: boolean;
  /**
   * The models the person can pick for a chat, besides the program's own
   * default. Asked of the program itself once it is turned on and signed in;
   * empty until then, or when it cannot say.
   */
  models: LocalAgentModel[];
}

/** A request the app understood and will not carry out; the message is shown to the person. */
export class LocalAgentRefusal extends Error {}

export interface LocalAgentService {
  /** Every agent the app knows, with its state on this computer. `fresh` skips the short cache. */
  list: (options?: { fresh?: boolean }) => Promise<LocalAgentStatus[]>;
  /** Null for an agent the app does not know. */
  setEnabled: (id: string, enabled: boolean) => Promise<LocalAgentStatus | null>;
  /** Lets the person pick the program in a system dialog. Their choice never comes from the page. */
  choosePath: (id: string) => Promise<LocalAgentStatus | null>;
  resetPath: (id: string) => Promise<LocalAgentStatus | null>;
  /**
   * Starts the program's own sign-in, which opens the person's browser, and
   * returns without waiting for them. The status says how it goes. Does
   * nothing when they are signed in already or a sign-in is open.
   */
  signIn: (id: string) => Promise<LocalAgentStatus | null>;
  /** Stops a sign-in started here; the status is the one after it has stopped. */
  cancelSignIn: (id: string) => Promise<LocalAgentStatus | null>;
  /**
   * Runs the program's own update and returns without waiting for it; the
   * status says how it goes. Refuses while the agent is writing a reply or a
   * sign-in is open.
   */
  update: (id: string) => Promise<LocalAgentStatus | null>;
  /** Stops every open sign-in; for quitting. An update is left to finish: stopped half way, the program may not start. */
  shutdown: () => void;
  /**
   * What is needed to start an agent for a chat. Refuses an agent that is
   * unknown, not turned on, or no longer on this computer.
   */
  launch: (id: string) => Promise<LocalAgentLaunch>;
}

export interface LocalAgentLaunch {
  definition: LocalAgentDefinition;
  /** The program to start. */
  path: string;
  /** The PATH the program gets: the person's login shell's, plus the common install folders. */
  searchPath: string;
  /** Variables the program is started with on top of the app's own, such as its own home folder. */
  env: { [name: string]: string };
}

/** A value as one word of a shell command, for a command the person copies into a terminal. */
function shellWord(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

export function createLocalAgentService({
  definitions,
  settings,
  deps,
  pickFile,
  homeDir,
  models: listers = {},
  startCommand = startProgramCommand,
  latestVersion = fetchLatestVersion,
  isBusy = () => false,
  now = Date.now,
}: {
  /** Runs a program's own sign-in or update command; the tests pass their own. */
  startCommand?: StartCommand;
  /** Looks up a program's newest version; the tests pass their own. */
  latestVersion?: (source: LatestVersionSource) => Promise<string | null>;
  /** Whether an agent is writing a reply. */
  isBusy?: (agentId: string) => boolean;
  /** How each agent's models are listed, by agent id. An agent without one offers its default only. */
  models?: { [agentId: string]: LocalAgentModelLister | undefined };
  /**
   * The folder an agent with a home of its own keeps its sign-in in. Without
   * it such an agent uses the person's own home, as in their terminal.
   */
  homeDir?: (definition: LocalAgentDefinition) => string;
  definitions: readonly LocalAgentDefinition[];
  settings: LocalAgentSettingsStore;
  deps: DetectDeps;
  /** Opens the system's file dialog; null when the person cancels. */
  pickFile: (definition: LocalAgentDefinition) => Promise<string | null>;
  now?: () => number;
}): LocalAgentService {
  const detections = new Map<
    string,
    { at: number; order: number; path: string | undefined; detection: LocalAgentDetection }
  >();
  let probes = 0;
  const modelLists = new Map<string, { at: number; key: string; models: Promise<LocalAgentModel[]> }>();
  const signIns = new Map<string, RunningCommand & { cancelled: boolean }>();
  /** Agents whose last sign-in ended without one. */
  const failedSignIns = new Set<string>();
  const updates = new Set<string>();
  /** Agents whose last update did not work, with the version it was meant to bring. */
  const failedUpdates = new Map<string, string>();
  /** The last lookup of each agent's newest version, for the program at `path`. */
  const latestVersions = new Map<string, { at: number; path: string; pending: boolean; version: string | null }>();
  let dirs: Promise<string[]> | null = null;

  /** The shell's PATH is read once per run of the app: starting a login shell is slow. */
  function getDirs(): Promise<string[]> {
    dirs ??= readShellPath(deps).then((shellPath) => searchDirs(shellPath, deps.home));

    return dirs;
  }

  /** The variables an agent is started with, here and in a chat. */
  function ownEnv(definition: LocalAgentDefinition): { [name: string]: string } {
    return definition.homeEnv && homeDir ? { [definition.homeEnv]: homeDir(definition) } : {};
  }

  /** An agent's program and sign-in, from a recent look when there is one. */
  async function detect(
    definition: LocalAgentDefinition,
    customPath: string | undefined,
    fresh: boolean
  ): Promise<LocalAgentDetection> {
    const cached = detections.get(definition.id);

    // An update replaces the program: until it is done, what was there before it is the answer.
    if (
      cached?.path === customPath &&
      cached !== undefined &&
      (updates.has(definition.id) || (!fresh && now() - cached.at < DETECTION_TTL_MS))
    ) {
      return cached.detection;
    }

    return probe(definition, customPath);
  }

  /** Asks the program itself. Of two looks at once, the one that began last is kept, whichever ends first. */
  async function probe(definition: LocalAgentDefinition, customPath: string | undefined): Promise<LocalAgentDetection> {
    probes += 1;

    const order = probes;
    const env = ownEnv(definition);

    // The folder has to be there for the program's own sign-in command to use it.
    await Promise.all(Object.values(env).map((dir) => mkdir(dir, { recursive: true, mode: 0o700 }).catch(() => null)));

    const detection = await detectAgent(definition, { customPath, dirs: await getDirs(), deps, env });
    const kept = detections.get(definition.id);

    if (kept && kept.order > order && kept.path === customPath) {
      return kept.detection;
    }

    detections.set(definition.id, { at: now(), order, path: customPath, detection });

    return detection;
  }

  /** The models of a program that is on and signed in. Reused until the program or its version changes. */
  async function modelsOf(
    definition: LocalAgentDefinition,
    detection: LocalAgentDetection,
    fresh: boolean
  ): Promise<LocalAgentModel[]> {
    const lister = listers[definition.id];

    if (!lister || !detection.path || !detection.signedIn) {
      return [];
    }

    const key = `${detection.path}\n${detection.version ?? ''}`;
    const cached = modelLists.get(definition.id);

    if (cached?.key === key && !fresh && now() - cached.at < MODELS_TTL_MS) {
      return cached.models;
    }

    const { path } = detection;
    const env = { ...deps.env, ...ownEnv(definition), PATH: (await getDirs()).join(delimiter) };
    const listed = lister({ path, env, run: deps.run }).catch(() => []);

    modelLists.set(definition.id, { at: now(), key, models: listed });

    return listed;
  }

  /**
   * Starts looking up a program's newest version, now and then, without
   * waiting for the answer: the list also fills the chat's model picker.
   */
  function lookUpLatest(definition: LocalAgentDefinition, path: string): void {
    const last = latestVersions.get(definition.id);
    const known = last?.path === path ? last : undefined;

    if (known && (known.pending || now() - known.at < (known.version === null ? LATEST_RETRY_MS : LATEST_TTL_MS))) {
      return;
    }

    const entry = { at: now(), path, pending: true, version: known?.version ?? null };

    latestVersions.set(definition.id, entry);
    void latestVersionSource(definition.latestVersion, path, deps.realPath)
      .then(latestVersion)
      .catch(() => null)
      .then((version) => {
        entry.version = version ?? entry.version;
        entry.pending = false;
      });
  }

  async function status(definition: LocalAgentDefinition, fresh: boolean): Promise<LocalAgentStatus> {
    // Read before the program is asked: a command that ends meanwhile is then still open in this answer, and the
    // next one has what it brought. The other way round, an old version could be shown as the result of an update.
    const signingIn = signIns.has(definition.id);
    const updating = updates.has(definition.id);
    const setting = (await settings.read()).agents[definition.id];
    const detection = await detect(definition, setting?.path, fresh);
    const enabled = setting?.enabled === true;
    const isBehind = (version: string | null | undefined): version is string =>
      typeof version === 'string' && detection.version !== null && isNewerVersion(version, detection.version);
    const latest = latestVersions.get(definition.id)?.version;
    const attempted = failedUpdates.get(definition.id);
    // A program that no longer says its version after an update was broken by it.
    const updateFailed = attempted !== undefined && (detection.version === null || isBehind(attempted));
    const newVersion = isBehind(latest) ? latest : updateFailed ? attempted : undefined;

    return {
      id: definition.id,
      name: definition.name,
      enabled,
      installed: detection.installed,
      version: detection.version,
      signedIn: detection.signedIn,
      path: detection.path,
      customPath: setting?.path !== undefined,
      signInCommand: [
        ...Object.entries(ownEnv(definition)).map(([name, value]) => `${name}=${shellWord(value)}`),
        definition.signInCommand,
      ].join(' '),
      signingIn,
      ...(failedSignIns.has(definition.id) && !detection.signedIn ? { signInFailed: true } : {}),
      ...(Object.keys(ownEnv(definition)).length > 0
        ? {
            signInNote: `You sign in to ${definition.name} once for Flexkit. Your own ${definition.name} setup is not used.`,
          }
        : {}),
      ...(newVersion === undefined ? {} : { newVersion }),
      checkingForUpdate: false,
      updating,
      ...(updateFailed ? { updateFailed } : {}),
      updateCommand: [definition.command, ...definition.updateArgs].join(' '),
      installUrl: definition.installUrl,
      chat: definition.chat,
      // Only a program the person turned on is started to ask.
      models: enabled && definition.chat ? await modelsOf(definition, detection, fresh) : [],
    };
  }

  /** Once a sign-in has ended, asks the program whether the person is signed in. */
  async function finishSignIn(
    definition: LocalAgentDefinition,
    running: RunningCommand & { cancelled: boolean }
  ): Promise<void> {
    await running.done;

    const customPath = (await settings.read()).agents[definition.id]?.path;
    const { signedIn } = await probe(definition, customPath);

    // Cancelled, and perhaps started again since: this one has no say any more.
    if (signIns.get(definition.id) !== running) {
      return;
    }

    if (!signedIn && !running.cancelled) {
      failedSignIns.add(definition.id);
    }

    signIns.delete(definition.id);
  }

  /** Once an update has ended, asks the program for its version. */
  async function finishUpdate(
    definition: LocalAgentDefinition,
    running: RunningCommand,
    target: string
  ): Promise<void> {
    let timer: NodeJS.Timeout | undefined;

    await Promise.race([
      running.done,
      new Promise((resolve) => {
        timer = setTimeout(resolve, UPDATE_WAIT_MS);
        timer.unref();
      }),
    ]);
    clearTimeout(timer);

    try {
      const { version } = await probe(definition, (await settings.read()).agents[definition.id]?.path);

      if (version === null || isNewerVersion(target, version)) {
        failedUpdates.set(definition.id, target);
      }
    } catch {
      failedUpdates.set(definition.id, target);
    }
  }

  function find(id: string): LocalAgentDefinition | undefined {
    return definitions.find((definition) => definition.id === id);
  }

  return {
    list: ({ fresh = false } = {}) =>
      Promise.all(
        definitions.map(async (definition) => {
          const current = await status(definition, fresh);

          // Only a program that is here can be behind.
          if (current.path === null) {
            return current;
          }

          lookUpLatest(definition, current.path);

          return { ...current, checkingForUpdate: latestVersions.get(definition.id)?.pending === true };
        })
      ),
    launch: async (id) => {
      const definition = find(id);

      if (!definition) {
        throw new LocalAgentRefusal('That agent is not available.');
      }

      const current = await status(definition, false);

      if (!current.enabled) {
        throw new LocalAgentRefusal(`Turn on ${definition.name} in Local agents first.`);
      }

      if (updates.has(id)) {
        throw new LocalAgentRefusal(`${definition.name} is updating. Try again in a moment.`);
      }

      if (!current.installed || !current.path) {
        throw new LocalAgentRefusal(`${definition.name} was not found on this computer.`);
      }

      return {
        definition,
        path: current.path,
        searchPath: (await getDirs()).join(delimiter),
        env: ownEnv(definition),
      };
    },
    setEnabled: async (id, enabled) => {
      const definition = find(id);

      if (!definition) {
        return null;
      }

      // Turning an agent on is the person saying "use this program": there has to be one.
      if (enabled && !(await status(definition, true)).installed) {
        throw new LocalAgentRefusal(`${definition.name} was not found on this computer.`);
      }

      await settings.update(id, { enabled });

      return status(definition, false);
    },
    choosePath: async (id) => {
      const definition = find(id);

      if (!definition) {
        return null;
      }

      const path = await pickFile(definition);

      if (path === null) {
        return status(definition, false);
      }

      const detection = await detectAgent(definition, {
        customPath: path,
        dirs: await getDirs(),
        deps,
        env: ownEnv(definition),
      });

      if (!detection.installed) {
        throw new LocalAgentRefusal(
          `That file did not answer as ${definition.name}. Choose the "${definition.command}" program.`
        );
      }

      await settings.update(id, { path });

      return status(definition, true);
    },
    resetPath: async (id) => {
      const definition = find(id);

      if (!definition) {
        return null;
      }

      await settings.update(id, { path: null });

      const next = await status(definition, true);

      // The picked location was the only one: without it the agent cannot stay on.
      if (next.enabled && !next.installed) {
        await settings.update(id, { enabled: false });

        return status(definition, false);
      }

      return next;
    },
    signIn: async (id) => {
      const definition = find(id);

      if (!definition) {
        return null;
      }

      const current = await status(definition, true);

      if (!current.path) {
        throw new LocalAgentRefusal(`${definition.name} was not found on this computer.`);
      }

      // Read again: another request may have started one while the program was being asked.
      if (!current.signedIn && !signIns.has(id)) {
        failedSignIns.delete(id);

        const searchPath = (await getDirs()).join(delimiter);

        if (updates.has(id)) {
          throw new LocalAgentRefusal(`${definition.name} is updating. Sign in when it is done.`);
        }

        if (!signIns.has(id)) {
          const running = {
            ...startCommand({
              path: current.path,
              args: definition.signInArgs,
              cwd: deps.home,
              env: { ...agentEnv(deps.env, searchPath), ...ownEnv(definition) },
            }),
            cancelled: false,
          };

          signIns.set(id, running);
          void finishSignIn(definition, running).catch(() => signIns.delete(id));
        }
      }

      return status(definition, false);
    },
    cancelSignIn: async (id) => {
      const definition = find(id);

      if (!definition) {
        return null;
      }

      const running = signIns.get(id);

      if (running) {
        running.cancelled = true;
        running.stop();
        await running.done;

        if (signIns.get(id) === running) {
          signIns.delete(id);
        }
      }

      return status(definition, true);
    },
    update: async (id) => {
      const definition = find(id);

      if (!definition) {
        return null;
      }

      const current = await status(definition, false);

      if (!current.path) {
        throw new LocalAgentRefusal(`${definition.name} was not found on this computer.`);
      }

      // The program's own home, not Flexkit's: Codex looks there to tell how it was installed.
      const env = agentEnv(deps.env, (await getDirs()).join(delimiter));

      // Nothing is awaited from here to the start, so a chat or a sign-in cannot begin in between.
      if (isBusy(id)) {
        throw new LocalAgentRefusal(`${definition.name} is writing a reply. Update it when the reply is done.`);
      }

      if (signIns.has(id)) {
        throw new LocalAgentRefusal(`Finish or cancel signing in to ${definition.name} before you update it.`);
      }

      if (current.newVersion !== undefined && !updates.has(id)) {
        const running = startCommand({
          path: current.path,
          args: definition.updateArgs,
          cwd: deps.home,
          env,
          limitMs: null,
        });

        updates.add(id);
        failedUpdates.delete(id);
        void finishUpdate(definition, running, current.newVersion).finally(() => updates.delete(id));
      }

      return status(definition, false);
    },
    shutdown: () => {
      for (const running of signIns.values()) {
        running.cancelled = true;
        running.stop();
      }
    },
  };
}
