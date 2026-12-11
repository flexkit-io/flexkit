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

/** A chunk of the chat stream (the AI SDK's `UIMessageChunk`), as far as local agents produce them. */
export type ChatChunk =
  | { type: 'text-start' | 'text-end' | 'reasoning-start' | 'reasoning-end'; id: string }
  | { type: 'text-delta' | 'reasoning-delta'; id: string; delta: string };

export interface TurnOutcome {
  status: 'complete' | 'failed' | 'interrupted';
  /** Shown to the person when the turn failed. */
  error: string | null;
  /** The program created or continued its session, so the next turn resumes it. */
  sessionStarted: boolean;
}

export interface TurnInput {
  /** The program to start. */
  path: string;
  /** The folder it runs in. */
  cwd: string;
  env: NodeJS.ProcessEnv;
  /** The conversation's id in the program's own session store. */
  sessionId: string;
  /** False for the conversation's first turn, true to continue it. */
  resume: boolean;
  prompt: string;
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
}

/** Reads one line of the program's output and reports what it means. */
export interface TurnTranslator {
  push: (line: string) => ChatChunk[];
  /** Closes whatever is still open once the output has ended. */
  end: () => ChatChunk[];
  /** What the program itself reported about the turn, if it got that far. */
  result: () => { status: 'complete' | 'failed'; error: string | null } | null;
  sessionStarted: () => boolean;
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
      const sessionStarted = translator.sessionStarted();

      if (interrupted) {
        resolve({ status: 'interrupted', error: null, sessionStarted });
      } else if (result) {
        resolve({ ...result, sessionStarted });
      } else {
        const detail = exit.failure ?? stderr.trim().split('\n').pop() ?? '';

        resolve({
          status: 'failed',
          error: detail ? `${name} stopped before it replied: ${detail}` : `${name} stopped before it replied.`,
          sessionStarted,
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
