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

function parse(text: string): { [projectId: string]: string[] } {
  const folders: { [projectId: string]: string[] } = {};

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
  } catch {
    // An unreadable file is the same as no choices.
  }

  return folders;
}

export function createLocalAgentFolders({
  file,
  home,
  pickFolder,
}: {
  /** Where the choices are kept, in the app's data folder. */
  file: string;
  /** The person's home folder. */
  home: string;
  /** Opens the system's folder dialog; null when the person cancels. */
  pickFolder: () => Promise<string | null>;
}): LocalAgentFolders {
  // One change at a time, so two quick changes do not overwrite each other.
  let queue: Promise<unknown> = Promise.resolve();

  async function read(): Promise<{ [projectId: string]: string[] }> {
    try {
      return parse(await readFile(file, 'utf8'));
    } catch {
      return {};
    }
  }

  function change(projectId: string, update: (current: string[]) => string[]): Promise<void> {
    const next = queue.then(async () => {
      const folders = await read();
      const updated = update(folders[projectId] ?? []);

      if (updated.length === 0) {
        delete folders[projectId];
      } else {
        folders[projectId] = updated;
      }

      const temporary = `${file}.tmp`;

      await mkdir(dirname(file), { recursive: true });
      await writeFile(temporary, `${JSON.stringify({ version: 2, folders }, null, 2)}\n`, { mode: 0o600 });
      await rename(temporary, file);
    });

    queue = next.catch(() => undefined);

    return next;
  }

  async function list(projectId: string): Promise<string[]> {
    const paths = (await read())[projectId] ?? [];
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

      const current = (await read())[projectId] ?? [];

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
  };
}
