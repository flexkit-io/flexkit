/**
 * Saves finished turns of local chats with the person's other chats on
 * Flexkit, so a chat started here is in their history everywhere.
 *
 * A turn is queued when it ends and sent with the app's own session, through
 * the same handler the Studio's requests go through. What cannot be sent now
 * (offline, signed out, the chat busy) stays queued on disk and is tried
 * again. Sending a turn twice changes nothing: the platform knows its ids.
 *
 * A queued turn belongs to whoever was signed in when it ended. It is never
 * sent under another account, and a project the person keeps on this
 * computer has nothing queued.
 */

import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ChatAttachment } from './attachments.ts';

/** What the platform is sent for one turn (`PUT …/agent/chats/<chat>/local-turns/<turn>`). */
export interface LocalTurnBody {
  modelId: string;
  userMessage: { id: string; content: string; createdAt: string; attachments?: ChatAttachment[] };
  assistantMessage: { parts: unknown[]; status: 'complete' | 'failed'; error?: string; createdAt: string };
}

export interface ChatSync {
  /**
   * Notes who is signed in as a turn starts. A turn is saved only for that
   * person: if someone else has signed in by the time it ends, it stays on
   * this computer.
   */
  begin: (turnId: string) => void;
  /** Who is signed in: their id on Flexkit, or null when nobody is or it cannot be known. */
  user: () => Promise<string | null>;
  /** Queues a finished turn and tries to send it. Never rejects. */
  enqueue: (projectId: string, chatId: string, turnId: string) => Promise<void>;
  /** Tries again for everything queued in earlier runs of the app. */
  resume: () => Promise<void>;
  /** The project's chats that have a turn not saved to Flexkit yet. */
  waiting: (projectId: string) => Promise<Set<string>>;
  /** Settles when nothing is being sent; for the tests and for quitting. */
  idle: () => Promise<void>;
  shutdown: () => void;
}

interface QueuedTurn {
  chatId: string;
  turnId: string;
  /** Who was signed in when the turn ended. */
  userId: string;
}

const PROJECT_FILE = /^([A-Za-z0-9_-]{1,64})\.json$/;
const QUEUE_LIMIT = 2_000;
const RETRY_FIRST_MS = 30_000;
const RETRY_MAX_MS = 15 * 60 * 1000;

/** The chat's id on the platform: a local chat's id is `local-` and a UUID. */
export function platformChatId(chatId: string): string {
  return chatId.replace(/^local-/, '');
}

function isRecord(value: unknown): value is { [key: string]: unknown } {
  return typeof value === 'object' && value !== null;
}

export function createChatSync({
  dir,
  request,
  getSessionToken,
  readTurn,
  keepLocal,
  setTimer = (run, ms) => {
    const timer = setTimeout(run, ms);

    timer.unref();

    return () => clearTimeout(timer);
  },
}: {
  /** Where the queue is kept: one file per project. */
  dir: string;
  /** The app's own API handler: it adds the session and reaches the platform. */
  request: (request: Request) => Promise<Response>;
  getSessionToken: () => Promise<string>;
  /** The turn as it is sent; null when it is gone or still being written. */
  readTurn: (projectId: string, chatId: string, turnId: string) => Promise<LocalTurnBody | null>;
  keepLocal: (projectId: string) => Promise<boolean>;
  /** Runs something later and returns how to call that off. */
  setTimer?: (run: () => void, ms: number) => () => void;
}): ChatSync {
  /** One change at a time per project, so the queue file is never written from two places. */
  const chains = new Map<string, Promise<unknown>>();
  let known: { token: string; userId: string } | null = null;
  let cancelRetry: (() => void) | null = null;
  let retryMs = RETRY_FIRST_MS;
  let stopped = false;
  // Not a `.json` file: those in this folder are the projects' queues.
  const accountFile = join(dir, 'account.known');

  function fileOf(projectId: string): string {
    return join(dir, `${projectId}.json`);
  }

  async function read(projectId: string): Promise<QueuedTurn[]> {
    try {
      const stored: unknown = JSON.parse(await readFile(fileOf(projectId), 'utf8'));
      const turns = isRecord(stored) && Array.isArray(stored.turns) ? stored.turns : [];

      return turns.filter(
        (turn): turn is QueuedTurn =>
          isRecord(turn) &&
          typeof turn.chatId === 'string' &&
          typeof turn.turnId === 'string' &&
          typeof turn.userId === 'string'
      );
    } catch {
      return [];
    }
  }

  async function write(projectId: string, turns: QueuedTurn[]): Promise<void> {
    const file = fileOf(projectId);
    const temporary = `${file}.${randomUUID()}.tmp`;

    await mkdir(dir, { recursive: true, mode: 0o700 });
    await writeFile(temporary, JSON.stringify({ version: 1, turns }), { mode: 0o600 });
    await rename(temporary, file);
  }

  function inTurn<T>(projectId: string, action: () => Promise<T>): Promise<T> {
    const next = (chains.get(projectId) ?? Promise.resolve()).then(action, action);

    chains.set(
      projectId,
      next.catch(() => undefined)
    );

    return next;
  }

  /** Who is signed in, asked of the platform once per session token. Null when signed out or unreachable. */
  async function whoAmI(): Promise<string | null> {
    const token = await getSessionToken().catch(() => '');

    if (!token) {
      return null;
    }

    if (known?.token === token) {
      return known.userId;
    }

    let response: Response;

    try {
      response = await request(new Request('flexkit://app/api/flexkit/-/me'));
    } catch {
      // Flexkit cannot be reached: the person is who this sign-in was last known to be.
      return remembered(token);
    }

    try {
      const data: unknown = response.ok ? await response.json() : null;
      const userId = isRecord(data) && isRecord(data.user) ? data.user.id : null;

      if (typeof userId !== 'string' || !userId) {
        return response.status >= 500 ? await remembered(token) : null;
      }

      known = { token, userId };
      await mkdir(dir, { recursive: true, mode: 0o700 });
      await writeFile(accountFile, JSON.stringify({ sign: fingerprint(token), userId }), { mode: 0o600 }).catch(
        () => undefined
      );

      return userId;
    } catch {
      return null;
    }
  }

  /** The sign-in itself is never written down, only a fingerprint that tells it apart from another. */
  function fingerprint(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }

  /** Who a sign-in was when Flexkit last answered, for when it cannot be asked. */
  async function remembered(token: string): Promise<string | null> {
    try {
      const stored: unknown = JSON.parse(await readFile(accountFile, 'utf8'));

      return isRecord(stored) && stored.sign === fingerprint(token) && typeof stored.userId === 'string'
        ? stored.userId
        : null;
    } catch {
      return null;
    }
  }

  function retryLater(ms: number): void {
    if (stopped || cancelRetry) {
      return;
    }

    cancelRetry = setTimer(() => {
      cancelRetry = null;
      void resume();
    }, ms);
  }

  /** Sends one turn. `done` takes it off the queue; `later` keeps it. */
  async function send(projectId: string, turn: QueuedTurn): Promise<'done' | 'later' | 'stop'> {
    const body = await readTurn(projectId, turn.chatId, turn.turnId).catch(() => null);

    if (!body) {
      return 'done';
    }

    let response: Response;

    try {
      response = await request(
        new Request(
          `flexkit://app/api/flexkit/${projectId}/agent/chats/${platformChatId(turn.chatId)}/local-turns/${turn.turnId}`,
          { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
        )
      );
    } catch {
      return 'stop';
    }

    // Saved, or saved before. A turn the platform will never take (its shape, its size) is not tried again:
    // it stays in the chat on this computer.
    if (response.ok || response.status === 400 || response.status === 413) {
      return 'done';
    }

    // A cloud turn is running in the chat: this chat waits, the others go on.
    if (response.status === 409) {
      return 'later';
    }

    // Signed out, the platform not taking local chats, too many at once, or unreachable.
    return 'stop';
  }

  async function flush(projectId: string): Promise<boolean> {
    let turns = await read(projectId);

    if (turns.length === 0) {
      return true;
    }

    // The person chose to keep this project's chats here: nothing waits to leave.
    if (await keepLocal(projectId).catch(() => true)) {
      await write(projectId, []);

      return true;
    }

    const userId = await whoAmI();

    if (userId === null) {
      return false;
    }

    const held = new Set<string>();
    let clear = true;

    for (const turn of [...turns]) {
      // Another account's turns wait for that account; a chat's turns go in order.
      if (turn.userId !== userId || held.has(turn.chatId)) {
        continue;
      }

      const outcome = await send(projectId, turn);

      if (outcome === 'done') {
        turns = turns.filter((queued) => queued !== turn);
        await write(projectId, turns);
      } else {
        clear = false;
        held.add(turn.chatId);

        if (outcome === 'stop') {
          break;
        }
      }
    }

    return clear;
  }

  async function run(projectIds: string[]): Promise<void> {
    const results = await Promise.all(
      projectIds.map((projectId) => inTurn(projectId, () => flush(projectId)).catch(() => false))
    );

    if (results.every(Boolean)) {
      retryMs = RETRY_FIRST_MS;
    } else {
      retryLater(retryMs);
      retryMs = Math.min(retryMs * 2, RETRY_MAX_MS);
    }
  }

  async function resume(): Promise<void> {
    if (stopped) {
      return;
    }

    const names = await readdir(dir).catch(() => [] as string[]);

    await run(names.flatMap((name) => PROJECT_FILE.exec(name)?.[1] ?? []));
  }

  /** Who was signed in when each running turn began. */
  const begun = new Map<string, Promise<string | null>>();

  return {
    user: whoAmI,
    begin: (turnId) => {
      begun.set(
        turnId,
        whoAmI().catch(() => null)
      );
    },
    enqueue: async (projectId, chatId, turnId) => {
      try {
        const starter = begun.get(turnId);

        begun.delete(turnId);

        if (stopped || (await keepLocal(projectId))) {
          return;
        }

        const userId = await whoAmI();

        // Nobody to save it for, or not the person who asked: the turn stays on this computer.
        if (userId === null || (starter !== undefined && (await starter) !== userId)) {
          return;
        }

        await inTurn(projectId, async () => {
          const turns = await read(projectId);

          if (!turns.some((turn) => turn.chatId === chatId && turn.turnId === turnId)) {
            await write(projectId, [...turns, { chatId, turnId, userId }].slice(-QUEUE_LIMIT));
          }
        });
        await run([projectId]);
      } catch {
        // Saving to Flexkit never gets in the way of the chat itself.
      }
    },
    resume,
    waiting: async (projectId) => new Set((await read(projectId)).map((turn) => turn.chatId)),
    idle: async () => {
      await Promise.all([...chains.values()]);
    },
    shutdown: () => {
      stopped = true;
      cancelRetry?.();
      cancelRetry = null;
    },
  };
}
