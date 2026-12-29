/**
 * What every local agent driver does: run one turn of a conversation in the
 * person's own program and report it as the chat's stream chunks.
 *
 * A driver starts the program the person installed, as it is, on the sign-in
 * they made themselves. It never reads the program's credentials or its saved
 * sessions, and passes no sign-in of its own.
 */

import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import type { FileKind, TurnFile } from './attachments.ts';
import type { LocalActionStyle } from './local-actions.ts';
import type { ApprovalAnswer, ApprovalRequest } from './relay.ts';
import { SUGGESTED_PROMPT_NOTE } from './suggested-prompt.ts';

/**
 * What a turn reports as it runs. Text and reasoning are chunks of the chat
 * stream as they are (the AI SDK's `UIMessageChunk`); a tool call and its
 * result are turned into the chat's own tool parts by the chat store.
 */
export type ChatChunk =
  | { type: 'text-start' | 'text-end' | 'reasoning-start' | 'reasoning-end'; id: string }
  | { type: 'text-delta' | 'reasoning-delta'; id: string; delta: string }
  /** The agent called one of Flexkit's tools. `name` is the tool's own name, without the agent's prefix. */
  | { type: 'tool-call'; id: string; name: string; input: unknown }
  /** The agent did something on this computer itself, such as reading a file. It ends with a `tool-result`. */
  | { type: 'activity'; id: string; label: string }
  /** The agent searched the web or opened a page. Kept in the chat as a record, unlike an activity. */
  | { type: 'web'; kind: 'search' | 'page'; text: string }
  | { type: 'tool-result'; id: string; error: string | null };

/** The name the Flexkit MCP server has in an agent's configuration. */
export const MCP_SERVER_NAME = 'flexkit';

export interface TurnOutcome {
  status: 'complete' | 'failed' | 'interrupted';
  /** Shown to the person when the turn failed. */
  error: string | null;
  /** The conversation's id in the program's own session store, once it has one; the next turn resumes it. */
  sessionId: string | null;
}

/**
 * Where the agent finds Flexkit's tools: the relay's URL on this computer.
 * The key for it is in the agent's environment as `RELAY_KEY_ENV`, never in
 * its arguments, and `writes` says the agent may ask to change records.
 */
export interface McpAccess {
  url: string;
  writes: boolean;
  /**
   * Where the agent asks to change files and run commands, each decided by
   * the person in the chat (see `local-actions.ts`). Null or absent when the
   * person has not turned that on: the agent then cannot do either.
   */
  actionsUrl?: string | null;
  /**
   * Where the app's own small MCP server for this turn is, when there is one.
   * Claude Code sends its permission questions there even when the person has
   * not turned changes and commands on, so the app can check each page it
   * wants to fetch.
   */
  localUrl?: string | null;
}

/** How long an agent is told to wait for a tool: the server keeps a change open for approval for ten minutes. */
export const APPROVAL_WAIT_SECONDS = 11 * 60;

/**
 * A path as it is shown to the person: from the picked folder it is in. With
 * several folders, the folder's own name comes first.
 */
export function shownPath(folders: readonly string[], path: string): string {
  for (const folder of folders) {
    const base = folder.replace(/\/+$/, '');

    if (path.startsWith(`${base}/`)) {
      const inside = path.slice(base.length + 1);

      return folders.length > 1 ? `${base.split('/').pop() ?? ''}/${inside}` : inside;
    }
  }

  return path;
}

/**
 * What an agent is told about the person's computer: the folders it may
 * read, and how changing a file or running a command works when the person
 * allows asking for that (`acting` says how, in the agent's own terms). Null
 * when there is nothing to tell.
 */
export function computerNote(folders: readonly string[], acting: string | null = null): string | null {
  const lines =
    folders.length === 0
      ? []
      : [
          folders.length === 1
            ? 'The person lets you read the files in this folder on their computer:'
            : 'The person lets you read the files in these folders on their computer:',
          ...folders,
          acting === null
            ? 'You can list, search and read them. You cannot change files, and nothing else on the computer is yours to read.'
            : 'You can list, search and read them. Nothing else on the computer is yours to read.',
          // Without this, an agent asked about the project has gone looking for it in the files.
          "They are the person's own files, not the Flexkit project: for the project's content and schema, use the Flexkit tools.",
        ];

  if (acting !== null) {
    lines.push(
      acting,
      'The person is asked to approve each one in the chat and sees exactly what it is. When they decline, do not try another way.'
    );
  }

  return lines.length > 0 ? lines.join('\n') : null;
}

/** Everything an agent is told besides the person's message: about their computer, and how to suggest a next message. */
export function agentNote(folders: readonly string[], acting: string | null = null): string {
  return [computerNote(folders, acting), SUGGESTED_PROMPT_NOTE].filter(Boolean).join('\n\n');
}

/** The environment variable that holds the relay key for the agent. */
export const RELAY_KEY_ENV = 'FLEXKIT_RELAY_KEY';

export interface TurnInput {
  /** The program to start. */
  path: string;
  /** The folder it runs in. */
  cwd: string;
  env: NodeJS.ProcessEnv;
  /** The session to continue; null for the conversation's first turn. */
  sessionId: string | null;
  prompt: string;
  /**
   * The model and reasoning effort the person picked for this turn, as the
   * program names them; null for the program's own default. Both are checked
   * to be plain names before they get here (see `models.ts`).
   */
  model?: string | null;
  effort?: string | null;
  /**
   * Images and PDFs the person attached to this message, fetched into the
   * folder the turn runs in. Text files are part of the prompt already.
   */
  files?: TurnFile[];
  /** The folders the person lets the agent read; empty for none. The agent cannot change them. */
  folders: string[];
  /** The relay through which the agent reaches Flexkit's tools; null to run without them. */
  mcp: McpAccess | null;
  /**
   * Puts something the agent wants to do on this computer to the person, in
   * the chat, and waits for their answer. Null when the person has not let
   * agents ask to change files and run commands.
   */
  approve: ((request: ApprovalRequest) => Promise<ApprovalAnswer>) | null;
  onChunk: (chunk: ChatChunk) => void;
}

export interface RunningTurn {
  /** Settles when the program has exited. Never rejects. */
  done: Promise<TurnOutcome>;
  /** Asks the program to stop the turn; `done` then settles as interrupted. */
  interrupt: () => void;
}

export interface AgentDriver {
  start: (input: TurnInput) => RunningTurn;
  /** The kinds of attached file the program can open, besides text (which is put into the message). */
  reads?: readonly Exclude<FileKind, 'text'>[];
  /** How this agent gets to change files and run commands; absent when it cannot yet. */
  actions?: LocalActionStyle;
}

/** Reads one line of the program's output and reports what it means. */
export interface TurnTranslator {
  push: (line: string) => ChatChunk[];
  /** Closes whatever is still open once the output has ended. */
  end: () => ChatChunk[];
  /** What the program itself reported about the turn, if it got that far. */
  result: () => { status: 'complete' | 'failed'; error: string | null } | null;
  /** The session the program reported, or null if it never got one. */
  sessionId: () => string | null;
}

/** How long a program gets to stop after an interrupt before it is ended. */
const INTERRUPT_GRACE_MS = 5_000;
const STDERR_LIMIT = 2_000;

/**
 * Variables that mark "this process runs inside another agent session". They
 * reach the app only when it was started from such a session (in development)
 * and would make the program behave as that session's child.
 */
const SESSION_MARKERS = [
  /^CLAUDECODE$/,
  /^CLAUDE_PID$/,
  /^CLAUDE_EFFORT$/,
  /^CLAUDE_CODE_(?:SESSION|CHILD|MESSAGING)_/,
  /^CLAUDE_CODE_(?:ENTRYPOINT|EXECPATH|PLUGIN_DIRS|CHILD_SESSION|STARTER_READS_FOLDER_SETTINGS|FORCE_TERMINAL_IMAGES)$/,
  /^ELECTRON_RUN_AS_NODE$/,
];

/**
 * The environment a program is started with: the app's own, with the person's
 * PATH. Their provider settings (keys, proxies, config folders) pass through
 * untouched, so the program signs in exactly as it does in their terminal.
 */
export function agentEnv(env: NodeJS.ProcessEnv, searchPath: string): NodeJS.ProcessEnv {
  const next: NodeJS.ProcessEnv = {};

  for (const [key, value] of Object.entries(env)) {
    if (!SESSION_MARKERS.some((marker) => marker.test(key))) {
      next[key] = value;
    }
  }

  next.PATH = searchPath;

  return next;
}

/**
 * Runs one turn as one process: the prompt goes in on standard input, each
 * line of output goes through the translator, and the process ending ends the
 * turn. There is no shell in between.
 */
export function runTurnProcess({
  input,
  args,
  translator,
  name,
}: {
  input: TurnInput;
  args: string[];
  translator: TurnTranslator;
  /** The program's name, for messages. */
  name: string;
}): RunningTurn {
  let interrupted = false;
  let killTimer: NodeJS.Timeout | undefined;
  let stderr = '';
  const child = spawn(input.path, args, { cwd: input.cwd, env: input.env, stdio: ['pipe', 'pipe', 'pipe'] });

  function emit(chunks: ChatChunk[]): void {
    for (const chunk of chunks) {
      input.onChunk(chunk);
    }
  }

  const done = new Promise<TurnOutcome>((resolve) => {
    let settled = false;
    let exit: { code: number | null; failure: string | null } | null = null;
    let outputEnded = false;

    function settle(): void {
      if (settled || !exit || !outputEnded) {
        return;
      }

      settled = true;
      clearTimeout(killTimer);
      emit(translator.end());

      const result = translator.result();
      const sessionId = translator.sessionId();

      if (interrupted) {
        resolve({ status: 'interrupted', error: null, sessionId });
      } else if (result) {
        resolve({ ...result, sessionId });
      } else {
        const detail = exit.failure ?? stderr.trim().split('\n').pop() ?? '';

        resolve({
          status: 'failed',
          error: detail ? `${name} stopped before it replied: ${detail}` : `${name} stopped before it replied.`,
          sessionId,
        });
      }
    }

    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });

    lines.on('line', (line) => {
      if (line.trim()) {
        emit(translator.push(line));
      }
    });
    lines.on('close', () => {
      outputEnded = true;
      settle();
    });
    child.stderr.on('data', (data: Buffer) => {
      stderr = (stderr + data.toString('utf8')).slice(-STDERR_LIMIT);
    });
    child.on('error', (error) => {
      exit = { code: null, failure: error.message };
      outputEnded = true;
      settle();
    });
    child.on('close', (code) => {
      exit ??= { code, failure: null };
      settle();
    });
  });

  // A program that is gone before it reads the prompt reports that through its exit.
  child.stdin.on('error', () => undefined);
  child.stdin.end(input.prompt);

  return {
    done,
    interrupt: () => {
      if (interrupted) {
        return;
      }

      interrupted = true;
      child.kill('SIGINT');
      killTimer = setTimeout(() => child.kill('SIGKILL'), INTERRUPT_GRACE_MS);
    },
  };
}
