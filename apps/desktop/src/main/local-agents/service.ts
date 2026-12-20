import { mkdir } from 'node:fs/promises';
import { delimiter } from 'node:path';
import { detectAgent, readShellPath, searchDirs } from './detect.ts';
import type { DetectDeps, LocalAgentDetection } from './detect.ts';
import type { LocalAgentDefinition } from './catalog.ts';
import type { LocalAgentModel } from './models.ts';
import type { LocalAgentSettingsStore } from './settings.ts';

/** How long a detection is reused: the settings page refetches often, and each detection starts two programs per agent. */
const DETECTION_TTL_MS = 5_000;
/** How long an agent's model list is reused: asking for it starts the program. */
const MODELS_TTL_MS = 10 * 60 * 1000;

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
  /** Why signing in here is apart from the person's own sign-in, when it is. */
  signInNote?: string;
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
  now = Date.now,
}: {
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
  const detections = new Map<string, { at: number; path: string | undefined; detection: LocalAgentDetection }>();
  const modelLists = new Map<string, { at: number; key: string; models: Promise<LocalAgentModel[]> }>();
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

  async function detect(
    definition: LocalAgentDefinition,
    customPath: string | undefined,
    fresh: boolean
  ): Promise<LocalAgentDetection> {
    const cached = detections.get(definition.id);

    if (!fresh && cached && cached.path === customPath && now() - cached.at < DETECTION_TTL_MS) {
      return cached.detection;
    }

    const env = ownEnv(definition);

    // The folder has to be there for the program's own sign-in command to use it.
    await Promise.all(Object.values(env).map((dir) => mkdir(dir, { recursive: true, mode: 0o700 }).catch(() => null)));

    const detection = await detectAgent(definition, { customPath, dirs: await getDirs(), deps, env });

    detections.set(definition.id, { at: now(), path: customPath, detection });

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

  async function status(definition: LocalAgentDefinition, fresh: boolean): Promise<LocalAgentStatus> {
    const setting = (await settings.read()).agents[definition.id];
    const detection = await detect(definition, setting?.path, fresh);
    const enabled = setting?.enabled === true;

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
      ...(Object.keys(ownEnv(definition)).length > 0
        ? {
            signInNote: `Flexkit keeps a separate ${definition.name} sign-in, so your own ${definition.name} setup stays out of chats.`,
          }
        : {}),
      installUrl: definition.installUrl,
      chat: definition.chat,
      // Only a program the person turned on is started to ask.
      models: enabled && definition.chat ? await modelsOf(definition, detection, fresh) : [],
    };
  }

  function find(id: string): LocalAgentDefinition | undefined {
    return definitions.find((definition) => definition.id === id);
  }

  return {
    list: ({ fresh = false } = {}) => Promise.all(definitions.map((definition) => status(definition, fresh))),
    launch: async (id) => {
      const definition = find(id);

      if (!definition) {
        throw new LocalAgentRefusal('That agent is not available.');
      }

      const current = await status(definition, false);

      if (!current.enabled) {
        throw new LocalAgentRefusal(`Turn on ${definition.name} in Local agents first.`);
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
  };
}
