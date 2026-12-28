/**
 * The coding agents the app knows how to run. Each is a program the person
 * installed and signed in to themselves; the app only ever starts it. Adding
 * an agent means adding an entry here (and, later, a driver for it).
 */

import type { LatestVersionSource } from './latest-version.ts';

export interface LocalAgentCommandResult {
  /** Exit code; null when the program could not be started or timed out. */
  code: number | null;
  stdout: string;
}

export interface LocalAgentDefinition {
  /** Stable id: stored in settings and used in routes. */
  id: string;
  /** The product's name, shown as plain text. */
  name: string;
  /** The program looked up on the person's PATH. */
  command: string;
  versionArgs: string[];
  /** Asks the program whether it is signed in. The app never reads its credentials. */
  statusArgs: string[];
  isSignedIn: (result: LocalAgentCommandResult) => boolean;
  /** What the person runs in a terminal to sign in: always the vendor's own flow. */
  signInCommand: string;
  /** The same command as arguments, for the app to run. It opens the browser by itself and needs no terminal. */
  signInArgs: readonly string[];
  /** The program's own update command. It updates the way the program was installed: npm, Homebrew or its installer. */
  updateArgs: readonly string[];
  latestVersion: LatestVersionSource;
  /**
   * The variable that names the folder the program keeps its sign-in and
   * settings in. When set, the app gives the program a folder of its own, so
   * a chat loads none of the person's own setup, and the person signs in
   * once more for that folder.
   */
  homeEnv?: string;
  installUrl: string;
  /** The app has a driver that runs chats with it. */
  chat: boolean;
}

/** `claude auth status` prints JSON and exits 0 when signed in. Only `loggedIn` is read; the account details are dropped. */
function isClaudeSignedIn({ code, stdout }: LocalAgentCommandResult): boolean {
  if (code !== 0) {
    return false;
  }

  try {
    const status: unknown = JSON.parse(stdout);

    if (typeof status === 'object' && status !== null && 'loggedIn' in status) {
      return status.loggedIn === true;
    }
  } catch {
    // Not JSON (an older version printing text): the exit code decides.
  }

  return true;
}

export const LOCAL_AGENTS: readonly LocalAgentDefinition[] = [
  {
    id: 'claude-code',
    name: 'Claude Code',
    command: 'claude',
    versionArgs: ['--version'],
    statusArgs: ['auth', 'status', '--json'],
    isSignedIn: isClaudeSignedIn,
    signInCommand: 'claude auth login',
    signInArgs: ['auth', 'login'],
    updateArgs: ['update'],
    // Claude Code updates itself, to its latest or its stable release as the person chose. Only one behind both is old.
    latestVersion: { package: '@anthropic-ai/claude-code', tag: 'stable' },
    installUrl: 'https://claude.com/claude-code',
    chat: true,
  },
  {
    id: 'codex',
    name: 'Codex',
    command: 'codex',
    versionArgs: ['--version'],
    statusArgs: ['login', 'status'],
    isSignedIn: ({ code }) => code === 0,
    signInCommand: 'codex login',
    signInArgs: ['login'],
    updateArgs: ['update'],
    latestVersion: { package: '@openai/codex', tag: 'latest' },
    // The app server cannot leave the person's own config and MCP servers out; a home of its own has none.
    homeEnv: 'CODEX_HOME',
    installUrl: 'https://developers.openai.com/codex',
    chat: true,
  },
];

/** The version number in what `--version` printed (`2.1.341 (Claude Code)`, `codex-cli 0.163.0`). */
export function parseAgentVersion(output: string): string | null {
  return /\d+\.\d+\.\d+[\w.-]*/.exec(output)?.[0] ?? null;
}
