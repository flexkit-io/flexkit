import { spawn } from 'node:child_process';

/** How long the person has to finish in the browser before the program is stopped. */
const COMMAND_LIMIT_MS = 10 * 60 * 1000;
/** How long a program gets to stop by itself before it is ended. */
const STOP_GRACE_MS = 3_000;

export interface RunningCommand {
  /** Settles when the program has exited, however it ended. Never rejects. */
  done: Promise<void>;
  stop: () => void;
}

export type StartCommand = (target: {
  path: string;
  args: readonly string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  /** When it is stopped if it has not ended; null for never. Ten minutes when left out. */
  limitMs?: number | null;
}) => RunningCommand;

/**
 * Runs a program's own command for signing in or updating, without a
 * terminal. What it prints is neither read nor kept: for a sign-in it holds
 * the address of that one sign-in. The exit code is not used either: Claude
 * Code also exits with 0 when its sign-in is stopped. Whether it worked is
 * asked of the program afterwards.
 */
export function startCommand({
  path,
  args,
  cwd,
  env,
  limitMs = COMMAND_LIMIT_MS,
}: Parameters<StartCommand>[0]): RunningCommand {
  const child = spawn(path, [...args], { cwd, env, stdio: 'ignore', windowsHide: true });
  let killTimer: NodeJS.Timeout | undefined;

  function stop(): void {
    if (killTimer || child.exitCode !== null || child.signalCode !== null) {
      return;
    }

    child.kill('SIGINT');
    killTimer = setTimeout(() => child.kill('SIGKILL'), STOP_GRACE_MS);
  }

  const limit = limitMs === null ? undefined : setTimeout(stop, limitMs);
  const done = new Promise<void>((resolve) => {
    function finish(): void {
      clearTimeout(limit);
      clearTimeout(killTimer);
      resolve();
    }

    // A program that cannot be started reports that here and never exits.
    child.once('error', finish);
    child.once('exit', finish);
  });

  return { done, stop };
}
