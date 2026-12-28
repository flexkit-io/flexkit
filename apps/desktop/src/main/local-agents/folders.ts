/**
 * The folders on this computer that local agents may read, per project.
 *
 * The person picks each one in the system's own dialog; the page never names
 * a folder to add. An agent can read what is in them and nothing else of
 * theirs, and cannot change them.
 */

import { mkdir, readFile, realpath, rename, stat, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, relative, sep } from 'node:path';
import { LocalAgentRefusal } from './service.ts';

/** How many folders a project can have. */
const FOLDER_LIMIT = 10;

export interface LocalAgentFolders {
  /** The project's folders that are still there, in the order they were added. */
  list: (projectId: string) => Promise<string[]>;
  /** Opens the system's folder dialog and adds what is picked. Returns the project's folders afterwards; cancelling changes nothing. */
  add: (projectId: string) => Promise<string[]>;
  /** Stops sharing one folder. A path that is not among the project's folders changes nothing. */
  remove: (projectId: string, path: unknown) => Promise<string[]>;
  /** Whether agents may ask to change files and run commands in the project. Off until the person turns it on. */
  actions: (projectId: string) => Promise<boolean>;
  setActions: (projectId: string, enabled: boolean) => Promise<boolean>;
  /**
   * Whether the project's local chats stay on this computer. Off until the
   * person turns it on: a local chat is otherwise saved with their other
   * chats on Flexkit.
   */
  keepLocal: (projectId: string) => Promise<boolean>;
  setKeepLocal: (projectId: string, enabled: boolean) => Promise<boolean>;
}

/** True when `inner` is `outer` or inside it. */
function isWithin(outer: string, inner: string): boolean {
  const path = relative(outer, inner);

  return path === '' || (!path.startsWith(`..${sep}`) && path !== '..' && !isAbsolute(path));
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

interface Stored {
  folders: { [projectId: string]: string[] };
  /** The projects where agents may ask to change files and run commands. */
  actions: { [projectId: string]: true };
  /** The projects whose local chats are kept on this computer only. */
  keepLocal: { [projectId: string]: true };
}

/** The projects a stored on/off map has turned on. */
function turnedOn(stored: unknown, key: string): { [projectId: string]: true } {
  const on: { [projectId: string]: true } = {};
  const entries: unknown =
    typeof stored === 'object' && stored !== null ? (stored as { [name: string]: unknown })[key] : null;

  if (typeof entries === 'object' && entries !== null) {
    for (const [projectId, value] of Object.entries(entries)) {
      if (value === true) {
        on[projectId] = true;
      }
    }
  }

  return on;
}

function parse(text: string): Stored {
  const folders: Stored['folders'] = {};
  let actions: Stored['actions'] = {};
  let keepLocal: Stored['keepLocal'] = {};

  try {
    const stored: unknown = JSON.parse(text);
    const entries: unknown =
      typeof stored === 'object' && stored !== null && 'folders' in stored ? stored.folders : null;

    if (typeof entries === 'object' && entries !== null) {
      for (const [projectId, value] of Object.entries(entries)) {
        // Earlier versions kept one folder per project.
        const paths = (Array.isArray(value) ? value : [value]).filter(
          (path): path is string => typeof path === 'string' && isAbsolute(path)
        );

        if (paths.length > 0) {
          folders[projectId] = paths.slice(0, FOLDER_LIMIT);
        }
      }
    }

    actions = turnedOn(stored, 'actions');
    keepLocal = turnedOn(stored, 'keepLocal');
  } catch {
    // An unreadable file is the same as no choices.
  }

  return { folders, actions, keepLocal };
}

export function createLocalAgentFolders({
  file,
  home,
  pickFolder,
  confirmActions = () => Promise.resolve(true),
}: {
  /**
   * Asks the person, in a dialog of the system's own, whether agents may ask
   * to change files and run commands. The page can request the setting but
   * cannot answer this, so script in the page cannot turn it on by itself.
   */
  confirmActions?: () => Promise<boolean>;
  /** Where the choices are kept, in the app's data folder. */
  file: string;
  /** The person's home folder. */
  home: string;
  /** Opens the system's folder dialog; null when the person cancels. */
  pickFolder: () => Promise<string | null>;
}): LocalAgentFolders {
  // One change at a time, so two quick changes do not overwrite each other.
  let queue: Promise<unknown> = Promise.resolve();

  async function read(): Promise<Stored> {
    try {
      return parse(await readFile(file, 'utf8'));
    } catch {
      return { folders: {}, actions: {}, keepLocal: {} };
    }
  }

  function write(update: (stored: Stored) => void): Promise<void> {
    const next = queue.then(async () => {
      const stored = await read();

      update(stored);

      const temporary = `${file}.tmp`;

      await mkdir(dirname(file), { recursive: true });
      await writeFile(temporary, `${JSON.stringify({ version: 2, ...stored }, null, 2)}\n`, { mode: 0o600 });
      await rename(temporary, file);
    });

    queue = next.catch(() => undefined);

    return next;
  }

  function change(projectId: string, update: (current: string[]) => string[]): Promise<void> {
    return write(({ folders }) => {
      const updated = update(folders[projectId] ?? []);

      if (updated.length === 0) {
        delete folders[projectId];
      } else {
        folders[projectId] = updated;
      }
    });
  }

  async function list(projectId: string): Promise<string[]> {
    const paths = (await read()).folders[projectId] ?? [];
    const present = await Promise.all(paths.map(isDirectory));

    return paths.filter((_, index) => present[index]);
  }

  return {
    list,
    add: async (projectId) => {
      const picked = await pickFolder();

      if (picked === null) {
        return list(projectId);
      }

      // The real location is kept, so a link cannot make the folder mean somewhere else later.
      const path = await realpath(picked).catch(() => null);

      if (path === null || !(await isDirectory(path))) {
        throw new LocalAgentRefusal('That folder could not be opened.');
      }

      const realHome = await realpath(home).catch(() => home);

      // The home folder, or anything above it, would hand over everything the person has.
      if (isWithin(path, realHome)) {
        throw new LocalAgentRefusal('Choose a folder inside your home folder, not all of it.');
      }

      const current = (await read()).folders[projectId] ?? [];

      // A folder inside one that is already shared adds nothing.
      if (!current.some((folder) => isWithin(folder, path))) {
        // Folders inside the new one are covered by it from now on.
        const kept = current.filter((folder) => !isWithin(path, folder));

        if (kept.length >= FOLDER_LIMIT) {
          throw new LocalAgentRefusal(
            `A project can share up to ${FOLDER_LIMIT.toString()} folders. Remove one first.`
          );
        }

        await change(projectId, () => [...kept, path]);
      }

      return list(projectId);
    },
    remove: async (projectId, path) => {
      if (typeof path === 'string') {
        await change(projectId, (current) => current.filter((folder) => folder !== path));
      }

      return list(projectId);
    },
    actions: async (projectId) => (await read()).actions[projectId] === true,
    setActions: async (projectId, enabled) => {
      // Turning it on is the person's own decision; turning it off needs no asking.
      if (enabled && (await read()).actions[projectId] !== true && !(await confirmActions())) {
        return false;
      }

      await write(({ actions }) => {
        if (enabled) {
          actions[projectId] = true;
        } else {
          delete actions[projectId];
        }
      });

      return enabled;
    },
    keepLocal: async (projectId) => (await read()).keepLocal[projectId] === true,
    setKeepLocal: async (projectId, enabled) => {
      await write(({ keepLocal }) => {
        if (enabled) {
          keepLocal[projectId] = true;
        } else {
          delete keepLocal[projectId];
        }
      });

      return enabled;
    },
  };
}
