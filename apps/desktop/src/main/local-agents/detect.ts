import { execFile } from 'node:child_process';
import { access, constants, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';
import { parseAgentVersion } from './catalog.ts';
import type { LocalAgentCommandResult, LocalAgentDefinition } from './catalog.ts';

const COMMAND_TIMEOUT_MS = 10_000;
const SHELL_TIMEOUT_MS = 5_000;
const PATH_MARK = '__FLEXKIT_PATH__';

export interface DetectDeps {
  env: NodeJS.ProcessEnv;
  platform: NodeJS.Platform;
  home: string;
  run: (
    file: string,
    args: string[],
    options: { env: NodeJS.ProcessEnv; timeoutMs: number }
  ) => Promise<LocalAgentCommandResult>;
  isExecutable: (path: string) => Promise<boolean>;
  /** Where a program really is, behind any links. */
  realPath: (path: string) => Promise<string>;
}

export interface LocalAgentDetection {
  installed: boolean;
  /** Where the program was found; null when it was not. */
  path: string | null;
  version: string | null;
  signedIn: boolean;
}

const NOT_INSTALLED: LocalAgentDetection = { installed: false, path: null, version: null, signedIn: false };

/** Runs a program without a shell. Never rejects: a program that cannot start or times out has no exit code. */
function run(
  file: string,
  args: string[],
  options: { env: NodeJS.ProcessEnv; timeoutMs: number }
): Promise<LocalAgentCommandResult> {
  return new Promise((resolve) => {
    execFile(
      file,
      args,
      { env: options.env, timeout: options.timeoutMs, maxBuffer: 1024 * 1024, windowsHide: true },
      (error, stdout) => {
        if (!error) {
          resolve({ code: 0, stdout });

          return;
        }

        resolve({ code: typeof error.code === 'number' ? error.code : null, stdout });
      }
    );
  });
}

async function isExecutable(path: string): Promise<boolean> {
  try {
    await access(path, constants.X_OK);

    return true;
  } catch {
    return false;
  }
}

export function defaultDetectDeps(): DetectDeps {
  return {
    env: process.env,
    platform: process.platform,
    home: homedir(),
    run,
    isExecutable,
    realPath: (path) => realpath(path),
  };
}

/**
 * The PATH of the person's login shell. An app opened from Finder or the Dock
 * gets a minimal PATH, without the folders their shell profile adds, which is
 * where these programs (and the `node` some of them need) live.
 */
export async function readShellPath({ env, platform, run: runCommand }: DetectDeps): Promise<string> {
  const fallback = env.PATH ?? '';
  const shell = env.SHELL;

  if (platform === 'win32' || !shell || !isAbsolute(shell)) {
    return fallback;
  }

  // Interactive and login, so both kinds of profile file apply. The marks set
  // the value apart from anything a profile prints.
  const { stdout } = await runCommand(shell, ['-ilc', `printf '${PATH_MARK}%s${PATH_MARK}' "$PATH"`], {
    env,
    timeoutMs: SHELL_TIMEOUT_MS,
  });
  const start = stdout.indexOf(PATH_MARK);
  const end = stdout.lastIndexOf(PATH_MARK);

  if (start === -1 || end <= start) {
    return fallback;
  }

  return stdout.slice(start + PATH_MARK.length, end) || fallback;
}

/** The shell's PATH, then the folders installers commonly use, without repeats. */
export function searchDirs(shellPath: string, home: string): string[] {
  const common = [
    join(home, '.local', 'bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    join(home, '.npm-global', 'bin'),
    join(home, '.bun', 'bin'),
    join(home, '.volta', 'bin'),
  ];

  return [...new Set([...shellPath.split(delimiter), ...common].filter((dir) => isAbsolute(dir)))];
}

async function findCommand(command: string, dirs: string[], deps: DetectDeps): Promise<string | null> {
  for (const dir of dirs) {
    const candidate = join(dir, command);

    if (await deps.isExecutable(candidate)) {
      return candidate;
    }
  }

  return null;
}

/**
 * Whether an agent is installed, which version, and whether it is signed in.
 * `customPath` is a location the person chose; it replaces the lookup.
 */
export async function detectAgent(
  definition: LocalAgentDefinition,
  {
    customPath,
    dirs,
    deps,
    env = {},
  }: {
    customPath?: string;
    dirs: string[];
    deps: DetectDeps;
    /** Variables the program gets on top of the app's own, such as its own home folder. */
    env?: { [name: string]: string };
  }
): Promise<LocalAgentDetection> {
  const path = customPath ?? (await findCommand(definition.command, dirs, deps));

  if (!path || !isAbsolute(path) || !(await deps.isExecutable(path))) {
    return NOT_INSTALLED;
  }

  // The programs find their own helpers (`node`, for one) on this PATH.
  const options = { env: { ...deps.env, ...env, PATH: dirs.join(delimiter) }, timeoutMs: COMMAND_TIMEOUT_MS };
  const version = await deps.run(path, definition.versionArgs, options);

  if (version.code !== 0) {
    return NOT_INSTALLED;
  }

  const status = await deps.run(path, definition.statusArgs, options);

  return { installed: true, path, version: parseAgentVersion(version.stdout), signedIn: definition.isSignedIn(status) };
}
