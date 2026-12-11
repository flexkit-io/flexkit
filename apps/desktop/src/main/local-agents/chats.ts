/**
 * Chats with a local agent: their history on this computer, and the turn that
 * is running.
 *
 * The shapes match the cloud chat API (`@flexkit/agent-protocol`), so the
 * Studio's chat page shows a local chat with the code it already has. A turn's
 * stream is kept in memory while the app runs, which is what lets the page
 * reload mid-turn and pick up where it was.
 */

import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { agentEnv } from './driver.ts';
import type { AgentDriver, ChatChunk, RunningTurn } from './driver.ts';
import { LocalAgentRefusal } from './service.ts';
import type { LocalAgentLaunch } from './service.ts';

/** A local chat's model id: this prefix and the agent's id. It has no colon, which the Studio reads as an effort. */
export const LOCAL_MODEL_PREFIX = 'local-agent/';

const CHAT_ID = /^local-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const PROMPT_LIMIT = 200_000;
const TITLE_LIMIT = 60;

export interface ChatPart {
  type: 'text' | 'reasoning';
  text: string;
}

export interface ChatMessage {
  createdAt: string;
  error: string | null;
  id: string;
  kind: null;
  parts: ChatPart[] | null;
  role: 'user' | 'assistant';
  status: 'streaming' | 'complete' | 'failed';
  textContent: string;
  workflowRunId: string | null;
}

export interface Chat {
  createdAt: string;
  id: string;
  lastMessageAt: string | null;
  modelId: string;
  title: string | null;
  updatedAt: string;
}

export interface ChatTurn {
  assistantMessage: ChatMessage;
  userMessage: ChatMessage;
  workflowRunId: string;
}

export interface ChatDetail {
  chat: Chat;
  hasMore: false;
  messages: ChatMessage[];
  monitors: [];
  nextCursor: null;
  pendingApproval: null;
}

export interface ChatStatus {
  activeMonitorCount: 0;
  chat: Chat;
  latestApproval: null;
  latestMessage: { id: string; status: ChatMessage['status']; workflowRunId: string | null } | null;
}

interface StoredChat {
  version: 1;
  agentId: string;
  /** The conversation's id in the agent's own session store; null until its first turn has begun one. */
  sessionId: string | null;
  /** Written by earlier versions, which named the session before it existed. */
  sessionStarted?: boolean;
  chat: Chat;
  messages: ChatMessage[];
}

/** One line of a turn's stream, as the Studio's reader expects it. */
interface Frame {
  index: number;
  chunk: ChatChunk | { type: 'finish'; messageMetadata: { flexkitTerminal: true } };
}

interface Run {
  id: string;
  frames: Frame[];
  finished: boolean;
  parts: ChatPart[];
  turn: RunningTurn | null;
  /** Called whenever a frame is added. */
  listeners: Set<() => void>;
  /** Settles once the turn's outcome is saved. */
  saved: Promise<void>;
}

export interface LocalAgentChats {
  /** Starts a chat with its first message. */
  start: (projectId: string, input: { content: unknown; modelId: unknown }) => Promise<{ chat: Chat; turn: ChatTurn }>;
  /** Null for a chat that does not exist. Refuses while a reply is still being written. */
  send: (projectId: string, chatId: string, input: { content: unknown }) => Promise<ChatTurn | null>;
  detail: (projectId: string, chatId: string) => Promise<ChatDetail | null>;
  status: (projectId: string, chatId: string) => Promise<ChatStatus | null>;
  /** The turn's stream from `startIndex` on; null when the app no longer has it. */
  stream: (chatId: string, runId: string, startIndex: number) => Response | null;
  /** Stops the running turn and returns the reply as far as it got. */
  stop: (projectId: string, chatId: string) => Promise<{ message: ChatMessage } | null>;
  /** Stops every running turn; the app is quitting. */
  shutdown: () => void;
}

function applyChunk(parts: ChatPart[], open: Map<string, ChatPart>, chunk: ChatChunk): void {
  if (chunk.type === 'text-start' || chunk.type === 'reasoning-start') {
    const part: ChatPart = { type: chunk.type === 'text-start' ? 'text' : 'reasoning', text: '' };

    parts.push(part);
    open.set(chunk.id, part);
  } else if (chunk.type === 'text-delta' || chunk.type === 'reasoning-delta') {
    const part = open.get(chunk.id);

    if (part) {
      part.text += chunk.delta;
    }
  } else {
    open.delete(chunk.id);
  }
}

function textOf(parts: ChatPart[]): string {
  return parts
    .filter((part) => part.type === 'text')
    .map((part) => part.text)
    .join('\n\n');
}

function titleOf(content: string): string {
  const line = content.trim().split('\n')[0]?.trim() ?? '';

  return line.length > TITLE_LIMIT ? `${line.slice(0, TITLE_LIMIT - 1).trimEnd()}…` : line;
}

export function createLocalAgentChats({
  dir,
  workspaceDir,
  launch,
  drivers,
  env,
  now = () => new Date(),
}: {
  /** Where chats are kept: one file per chat, in a folder per project. */
  dir: string;
  /** The folder an agent runs in for a project. It starts empty; the agent has no access to it yet. */
  workspaceDir: (projectId: string) => string;
  launch: (agentId: string) => Promise<LocalAgentLaunch>;
  drivers: { [agentId: string]: AgentDriver | undefined };
  env: NodeJS.ProcessEnv;
  now?: () => Date;
}): LocalAgentChats {
  /** The latest run of each chat. It stays after it finishes so a late reader still gets its end. */
  const runs = new Map<string, Run>();
  /** Chats being started or sent to, between the check and the run being registered. */
  const starting = new Set<string>();

  function fileOf(projectId: string, chatId: string): string {
    return join(dir, projectId, `${chatId}.json`);
  }

  async function save(projectId: string, stored: StoredChat): Promise<void> {
    const file = fileOf(projectId, stored.chat.id);
    const temporary = `${file}.${randomUUID()}.tmp`;

    await mkdir(dirname(file), { recursive: true, mode: 0o700 });
    await writeFile(temporary, JSON.stringify(stored), { mode: 0o600 });
    await rename(temporary, file);
  }

  async function load(projectId: string, chatId: string): Promise<StoredChat | null> {
    if (!CHAT_ID.test(chatId)) {
      return null;
    }

    let stored: StoredChat;

    try {
      stored = JSON.parse(await readFile(fileOf(projectId, chatId), 'utf8')) as StoredChat;
    } catch {
      return null;
    }

    if (stored.sessionStarted === false) {
      stored.sessionId = null;
    }

    delete stored.sessionStarted;

    // A reply still marked as being written with no turn running was cut off by the app closing.
    const active = runs.get(chatId);
    let repaired = false;

    for (const message of stored.messages) {
      if (message.status === 'streaming' && !(active && !active.finished && active.id === message.workflowRunId)) {
        message.status = 'failed';
        message.error = 'The app closed before this reply finished.';
        repaired = true;
      }
    }

    if (repaired) {
      await save(projectId, stored);
    }

    return stored;
  }

  function readContent(input: { content: unknown }): string {
    if (typeof input.content !== 'string' || !input.content.trim()) {
      throw new LocalAgentRefusal('Write a message first.');
    }

    if (input.content.length > PROMPT_LIMIT) {
      throw new LocalAgentRefusal('That message is too long.');
    }

    return input.content;
  }

  /** Adds the turn's two messages to the chat, saves it, and starts the agent. */
  async function runTurn(projectId: string, stored: StoredChat, content: string): Promise<ChatTurn> {
    const driver = drivers[stored.agentId];
    const target = await launch(stored.agentId);

    if (!driver) {
      throw new LocalAgentRefusal(`${target.definition.name} cannot be used in chats yet.`);
    }

    const cwd = workspaceDir(projectId);
    const at = now().toISOString();
    const run: Run = {
      id: `local-${randomUUID()}`,
      frames: [],
      finished: false,
      parts: [],
      turn: null,
      listeners: new Set(),
      saved: Promise.resolve(),
    };
    const userMessage: ChatMessage = {
      createdAt: at,
      error: null,
      id: randomUUID(),
      kind: null,
      parts: [{ type: 'text', text: content }],
      role: 'user',
      status: 'complete',
      textContent: content,
      workflowRunId: null,
    };
    const assistantMessage: ChatMessage = {
      createdAt: at,
      error: null,
      id: randomUUID(),
      kind: null,
      parts: null,
      role: 'assistant',
      status: 'streaming',
      textContent: '',
      workflowRunId: run.id,
    };

    await mkdir(cwd, { recursive: true, mode: 0o700 });
    stored.messages.push(userMessage, assistantMessage);
    stored.chat.lastMessageAt = at;
    stored.chat.updatedAt = at;
    await save(projectId, stored);

    const open = new Map<string, ChatPart>();

    function push(chunk: Frame['chunk']): void {
      run.frames.push({ index: run.frames.length, chunk });

      for (const listener of run.listeners) {
        listener();
      }
    }

    runs.set(stored.chat.id, run);
    run.turn = driver.start({
      path: target.path,
      cwd,
      env: agentEnv(env, target.searchPath),
      sessionId: stored.sessionId,
      prompt: content,
      onChunk: (chunk) => {
        applyChunk(run.parts, open, chunk);
        push(chunk);
      },
    });
    run.saved = run.turn.done.then(async (outcome) => {
      const finishedAt = now().toISOString();
      const parts = run.parts.filter((part) => part.text);

      assistantMessage.parts = parts;
      assistantMessage.textContent = textOf(parts);
      // A stopped reply is kept as far as it got, like any finished one.
      assistantMessage.status = outcome.status === 'failed' ? 'failed' : 'complete';
      assistantMessage.error = outcome.error;
      stored.sessionId = outcome.sessionId ?? stored.sessionId;
      stored.chat.updatedAt = finishedAt;

      try {
        await save(projectId, stored);
      } finally {
        // The record is saved before the stream ends, so the page's next read sees the finished reply.
        run.finished = true;
        push({ type: 'finish', messageMetadata: { flexkitTerminal: true } });
      }
    });
    void run.saved.catch(() => undefined);

    return { assistantMessage: { ...assistantMessage }, userMessage, workflowRunId: run.id };
  }

  /** One turn at a time per chat: a second message waits for the reply. */
  async function exclusively<T>(chatId: string, action: () => Promise<T>): Promise<T> {
    const active = runs.get(chatId);

    if (starting.has(chatId) || (active && !active.finished)) {
      throw new LocalAgentRefusal('Wait for the reply to finish, or stop it, before sending another message.');
    }

    starting.add(chatId);

    try {
      return await action();
    } finally {
      starting.delete(chatId);
    }
  }

  return {
    start: async (projectId, input) => {
      const content = readContent(input);

      if (typeof input.modelId !== 'string' || !input.modelId.startsWith(LOCAL_MODEL_PREFIX)) {
        throw new LocalAgentRefusal('Choose a local agent for this chat.');
      }

      const agentId = input.modelId.slice(LOCAL_MODEL_PREFIX.length);
      const at = now().toISOString();
      const stored: StoredChat = {
        version: 1,
        agentId,
        sessionId: null,
        chat: {
          createdAt: at,
          id: `local-${randomUUID()}`,
          lastMessageAt: null,
          modelId: input.modelId,
          title: titleOf(content),
          updatedAt: at,
        },
        messages: [],
      };
      const turn = await exclusively(stored.chat.id, () => runTurn(projectId, stored, content));

      return { chat: stored.chat, turn };
    },
    send: (projectId, chatId, input) => {
      const content = readContent(input);

      return exclusively(chatId, async () => {
        const stored = await load(projectId, chatId);

        return stored ? runTurn(projectId, stored, content) : null;
      });
    },
    detail: async (projectId, chatId) => {
      const stored = await load(projectId, chatId);

      return stored
        ? {
            chat: stored.chat,
            hasMore: false,
            messages: stored.messages,
            monitors: [],
            nextCursor: null,
            pendingApproval: null,
          }
        : null;
    },
    status: async (projectId, chatId) => {
      const stored = await load(projectId, chatId);

      if (!stored) {
        return null;
      }

      const latest = [...stored.messages].reverse().find((message) => message.role === 'assistant');

      return {
        activeMonitorCount: 0,
        chat: stored.chat,
        latestApproval: null,
        latestMessage: latest ? { id: latest.id, status: latest.status, workflowRunId: latest.workflowRunId } : null,
      };
    },
    stream: (chatId, runId, startIndex) => {
      const run = runs.get(chatId);

      if (!run || run.id !== runId) {
        return null;
      }

      const encoder = new TextEncoder();
      let next = startIndex;
      let listener: (() => void) | null = null;
      const body = new ReadableStream<Uint8Array>({
        start: (controller) => {
          const flush = (): void => {
            for (; next < run.frames.length; next += 1) {
              controller.enqueue(encoder.encode(`${JSON.stringify(run.frames[next])}\n`));
            }

            if (run.finished && listener) {
              run.listeners.delete(listener);
              listener = null;
              controller.close();
            }
          };

          listener = flush;
          run.listeners.add(flush);
          flush();
        },
        cancel: () => {
          if (listener) {
            run.listeners.delete(listener);
          }
        },
      });

      return new Response(body, {
        headers: {
          'Cache-Control': 'no-store',
          'Content-Type': 'application/x-ndjson; charset=utf-8',
          'x-flexkit-stream-version': '2',
        },
      });
    },
    stop: async (projectId, chatId) => {
      const run = runs.get(chatId);

      if (run && !run.finished) {
        run.turn?.interrupt();
        await run.saved.catch(() => undefined);
      }

      const stored = await load(projectId, chatId);
      const message = stored ? [...stored.messages].reverse().find((item) => item.role === 'assistant') : undefined;

      return message ? { message } : null;
    },
    shutdown: () => {
      for (const run of runs.values()) {
        if (!run.finished) {
          run.turn?.interrupt();
        }
      }
    },
  };
}
