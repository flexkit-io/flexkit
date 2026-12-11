import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute } from 'node:path';

/** What the person chose for one agent. Nothing is on until they turn it on. */
export interface LocalAgentSetting {
  enabled: boolean;
  /** A location they picked for the program, instead of the lookup. */
  path?: string;
}

export interface LocalAgentSettings {
  agents: { [id: string]: LocalAgentSetting };
}

/** Reads stored settings, keeping only what is well formed and for an agent the app knows. */
export function parseLocalAgentSettings(text: string, knownIds: readonly string[]): LocalAgentSettings {
  const settings: LocalAgentSettings = { agents: {} };
  let stored: unknown;

  try {
    stored = JSON.parse(text);
  } catch {
    return settings;
  }

  const agents: unknown = typeof stored === 'object' && stored !== null && 'agents' in stored ? stored.agents : null;

  if (typeof agents !== 'object' || agents === null) {
    return settings;
  }

  for (const id of knownIds) {
    const entry: unknown = (agents as { [id: string]: unknown })[id];

    if (typeof entry !== 'object' || entry === null) {
      continue;
    }

    const { enabled, path } = entry as { enabled?: unknown; path?: unknown };

    settings.agents[id] = {
      enabled: enabled === true,
      ...(typeof path === 'string' && isAbsolute(path) ? { path } : {}),
    };
  }

  return settings;
}

export interface LocalAgentSettingsStore {
  read: () => Promise<LocalAgentSettings>;
  /** Changes one agent's settings; a `path` of null goes back to the lookup. */
  update: (id: string, patch: { enabled?: boolean; path?: string | null }) => Promise<LocalAgentSettings>;
}

/** The person's local agent choices, kept in a file in the app's data folder on this computer. */
export function createLocalAgentSettingsStore(file: string, knownIds: readonly string[]): LocalAgentSettingsStore {
  // One change at a time: two quick toggles must not overwrite each other.
  let queue: Promise<unknown> = Promise.resolve();

  async function read(): Promise<LocalAgentSettings> {
    try {
      return parseLocalAgentSettings(await readFile(file, 'utf8'), knownIds);
    } catch {
      return { agents: {} };
    }
  }

  async function write(settings: LocalAgentSettings): Promise<void> {
    const temporary = `${file}.tmp`;

    await mkdir(dirname(file), { recursive: true });
    await writeFile(temporary, `${JSON.stringify({ version: 1, ...settings }, null, 2)}\n`, { mode: 0o600 });
    await rename(temporary, file);
  }

  return {
    read,
    update: (id, patch) => {
      const next = queue.then(async () => {
        const settings = await read();
        const current = settings.agents[id] ?? { enabled: false };
        const updated: LocalAgentSetting = { enabled: patch.enabled ?? current.enabled };
        const path = patch.path === undefined ? current.path : patch.path;

        if (path) {
          updated.path = path;
        }

        settings.agents[id] = updated;
        await write(settings);

        return settings;
      });

      queue = next.catch(() => undefined);

      return next;
    },
  };
}
