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
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { agentEnv, APPROVAL_WAIT_SECONDS, RELAY_KEY_ENV } from './driver.ts';
import type { AgentDriver, ChatChunk, RunningTurn } from './driver.ts';
import type { LocalTurnBody } from './chat-sync.ts';
import { createLocalActions } from './local-actions.ts';
import { LOCAL_MODEL_PREFIX, parseLocalModelId } from './models.ts';
import type { ApprovalAnswer, ApprovalRequest, McpRelay } from './relay.ts';
import { splitRichOutput } from './rich-output.ts';
import type { SpecPart } from './rich-output.ts';
import { LocalAgentRefusal } from './service.ts';
import type { LocalAgentLaunch } from './service.ts';

export { LOCAL_MODEL_PREFIX };

const CHAT_ID = /^local-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const PROMPT_LIMIT = 200_000;
const TITLE_LIMIT = 60;
/** How long a title the person types can be. */
const RENAME_LIMIT = 200;
/** How long a change waits for the person's answer: as long as the server keeps it open. */
const APPROVAL_TTL_MS = 10 * 60 * 1000;
/** The part that asks the person to approve a change a local agent wants to make. */
const APPROVAL_PART_TYPE = 'data-local-approval';

/** The part that says what the agent is doing on this computer itself, such as reading a file. */
const ACTIVITY_PART_TYPE = 'data-local-activity';

/**
 * The part that records what a reply sent to the web: its searches and the
 * pages it opened, in order. There is one per reply and it stays in the chat.
 */
const WEB_PART_TYPE = 'data-local-web';
/** How many searches and pages a reply's record holds. */
const WEB_ITEM_LIMIT = 200;
const WEB_TEXT_LIMIT = 2_000;

/** A stored part of a reply: text, reasoning, one tool call as the chat shows it, or a piece of a chart or table (both `data-*` parts). */
export type ChatPart = { type: 'text' | 'reasoning'; text: string } | ToolPart | SpecPart;

/** A tool call in the shape the Studio already renders for the cloud agent (`@flexkit/agent-protocol` data parts). */
interface ToolPart {
  type: `data-${string}`;
  id: string;
  data: { [key: string]: unknown; status: string; error?: { message: string } };
}

/** A chunk of the stream as the Studio reads it. */
type StreamChunk =
  | Exclude<ChatChunk, { type: 'tool-call' | 'tool-result' | 'activity' | 'web' }>
  | ToolPart
  | { type: 'finish'; messageMetadata: { flexkitTerminal: true } };

export interface ChatMessage {
  createdAt: string;
  error: string | null;
  id: string;
  kind: null;
  /** The agent, model and effort that wrote a reply, as the chat's model id was then. Absent on older chats. */
  modelId?: string | null;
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
  chunk: StreamChunk;
}

type ApprovalStatus = 'approved' | 'declined' | 'cancelled' | 'expired';

interface Run {
  id: string;
  frames: Frame[];
  finished: boolean;
  parts: ChatPart[];
  turn: RunningTurn | null;
  /** Changes waiting for the person's answer, by approval id. */
  approvals: Map<string, (answer: ApprovalAnswer, status: ApprovalStatus) => void>;
  /** Called whenever a frame is added. */
  listeners: Set<() => void>;
  /** Settles once the turn's outcome is saved. */
  saved: Promise<void>;
  /** The chat as the turn holds it and saves it at its end; a rename during the turn is made here too. */
  stored: StoredChat;
}

export interface LocalAgentChats {
  /** Starts a chat with its first message. */
  start: (projectId: string, input: { content: unknown; modelId: unknown }) => Promise<{ chat: Chat; turn: ChatTurn }>;
  /** Null for a chat that does not exist. Refuses while a reply is still being written. */
  send: (projectId: string, chatId: string, input: { content: unknown; modelId?: unknown }) => Promise<ChatTurn | null>;
  /** The project's chats on this computer, the latest first. */
  list: (projectId: string) => Promise<Chat[]>;
  /** Gives the chat another title. Null for a chat that does not exist. */
  rename: (projectId: string, chatId: string, title: unknown) => Promise<{ chat: Chat } | null>;
  /** Stops the chat's turn if one is running and deletes the chat from this computer. Null for a chat that does not exist. */
  remove: (projectId: string, chatId: string) => Promise<{ success: true } | null>;
  /** A finished turn as it is saved to Flexkit; null when it is gone or still being written. */
  turn: (projectId: string, chatId: string, turnId: string) => Promise<LocalTurnBody | null>;
  detail: (projectId: string, chatId: string) => Promise<ChatDetail | null>;
  status: (projectId: string, chatId: string) => Promise<ChatStatus | null>;
  /** The turn's stream from `startIndex` on; null when the app no longer has it. */
  stream: (chatId: string, runId: string, startIndex: number) => Response | null;
  /** Records the person's answer to a change the agent is waiting on. Null when nothing is waiting under that id. */
  decide: (
    projectId: string,
    chatId: string,
    approvalId: string,
    decision: unknown
  ) => Promise<{ approval: { id: string; status: 'approved' | 'declined' } } | null>;
  /** Stops the running turn and returns the reply as far as it got. */
  stop: (projectId: string, chatId: string) => Promise<{ message: ChatMessage } | null>;
  /** Stops every running turn; the app is quitting. */
  shutdown: () => void;
}

/**
 * How a call to one of Flexkit's tools is shown while it runs. The tools the
 * chat already has a line for use it; any other is shown by its name. Loading
 * the chart format is the agent getting ready, not work on the project: it has
 * no line, as when the cloud agent loads the same instructions.
 */
function toolPart(id: string, name: string, input: unknown): ToolPart | null {
  const args = typeof input === 'object' && input !== null ? (input as { [key: string]: unknown }) : {};
  const text = (value: unknown): string | undefined => (typeof value === 'string' && value ? value : undefined);

  switch (name) {
    case 'load_rich_output':
      return null;
    case 'search_schema':
      return { type: 'data-search-schema', id, data: { query: text(args.query), status: 'loading' } };
    case 'execute_graphql_query':
      return { type: 'data-execute-graphql', id, data: { operationType: 'query', status: 'loading' } };
    case 'validate_graphql':
      return { type: 'data-validate-graphql', id, data: { status: 'loading' } };
    case 'load_skill':
      return {
        type: 'data-load-skill',
        id,
        data: { skillName: text(args.name) ?? text(args.skillName), status: 'loading' },
      };
    default:
      return { type: 'data-plugin-call', id, data: { pluginId: 'flexkit', tool: name, status: 'loading' } };
  }
}

/** The same part once its call has ended. */
function finishedToolPart(part: ToolPart, error: string | null): ToolPart {
  const done = part.type === 'data-validate-graphql' ? 'valid' : 'done';

  return {
    ...part,
    data: {
      ...part.data,
      status: error === null ? done : 'error',
      ...(error === null ? {} : { error: { message: error } }),
    },
  };
}

type TextPart = Extract<ChatPart, { text: string }>;

function applyChunk(
  parts: ChatPart[],
  open: Map<string, TextPart>,
  chunk: Exclude<ChatChunk, { type: 'tool-call' | 'tool-result' | 'activity' | 'web' }>
): void {
  if (chunk.type === 'text-start' || chunk.type === 'reasoning-start') {
    const part: TextPart = { type: chunk.type === 'text-start' ? 'text' : 'reasoning', text: '' };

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
    .filter((part): part is TextPart => part.type === 'text')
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
  relay,
  folders,
  actions,
  env,
  onTurnSaved,
  now = () => new Date(),
}: {
  /** Told once a turn has ended and is saved here, so it can be saved to Flexkit too. */
  onTurnSaved?: (projectId: string, chatId: string, turnId: string) => void;
  /** Where chats are kept: one file per chat, in a folder per project. */
  dir: string;
  /** The folder an agent runs in for a project. It starts empty; the agent has no access to it yet. */
  workspaceDir: (projectId: string) => string;
  launch: (agentId: string) => Promise<LocalAgentLaunch>;
  drivers: { [agentId: string]: AgentDriver | undefined };
  /** Gives the agent a way to Flexkit's tools for one turn. Without it, or when it fails, turns run without tools. */
  relay?: Pick<McpRelay, 'open'>;
  /** The folders the person lets agents read in a project. */
  folders?: (projectId: string) => Promise<string[]>;
  /** Whether the person lets agents ask to change files and run commands in a project. */
  actions?: (projectId: string) => Promise<boolean>;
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
    const choice = parseLocalModelId(stored.chat.modelId);
    const run: Run = {
      id: `local-${randomUUID()}`,
      frames: [],
      finished: false,
      parts: [],
      turn: null,
      approvals: new Map(),
      listeners: new Set(),
      saved: Promise.resolve(),
      stored,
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
      // A moment after the message it answers, so the two never share a time where chats are read in time order.
      createdAt: new Date(Date.parse(at) + 1).toISOString(),
      error: null,
      id: randomUUID(),
      kind: null,
      modelId: stored.chat.modelId,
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

    const open = new Map<string, TextPart>();
    const tools = new Map<string, ToolPart>();
    /** The reply's record of what it sent to the web, once there is something in it. */
    let web: ToolPart | null = null;
    // No way to Flexkit (signed out, or the platform has the feature off) is not a reason to refuse the turn.
    const readable = (await folders?.(projectId).catch(() => [])) ?? [];
    const environment = agentEnv(env, target.searchPath);
    const acting = driver.actions !== undefined && ((await actions?.(projectId).catch(() => false)) ?? false);
    const mcp =
      (await relay
        ?.open(projectId, {
          onApproval: askPerson,
          local:
            // Claude Code always gets its permission tool: the app checks every page it fetches there. Codex
            // gets its command tool only when the person lets agents act.
            driver.actions !== undefined && (acting || driver.actions === 'permission-prompt')
              ? createLocalActions({
                  style: driver.actions,
                  actions: acting,
                  // A command runs where the person's files are, or in the turn's own empty folder.
                  cwd: readable[0] ?? cwd,
                  folders: readable,
                  // Without the relay key, which is the agent's alone.
                  env: environment,
                  shell: env.SHELL,
                  ask: askPerson,
                })
              : undefined,
        })
        .catch(() => null)) ?? null;

    /**
     * Shows a change the agent wants to make as a question in the chat and
     * waits for the answer. The agent's tool call waits with it.
     */
    function askPerson(request: ApprovalRequest): Promise<ApprovalAnswer> {
      return new Promise((resolve) => {
        const id = `local-approval-${randomUUID()}`;
        let part: ToolPart = {
          type: APPROVAL_PART_TYPE,
          id,
          data: {
            approvalId: id,
            chatId: stored.chat.id,
            tool: request.tool,
            message: request.message,
            // What a command will do, for a Studio that knows how to show it; an older one shows the message.
            ...(request.command ? { command: request.command } : {}),
            status: 'pending',
          },
        };
        const settle = (answer: ApprovalAnswer, status: ApprovalStatus): void => {
          if (!run.approvals.delete(id)) {
            return;
          }

          clearTimeout(timer);

          const settled: ToolPart = { ...part, data: { ...part.data, status } };

          run.parts[run.parts.indexOf(part)] = settled;
          part = settled;
          // The same id replaces the question in the page.
          push(settled);
          resolve(answer);
        };
        const timer = setTimeout(() => settle('cancel', 'expired'), APPROVAL_TTL_MS);

        run.approvals.set(id, settle);
        run.parts.push(part);
        push(part);
      });
    }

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
      // The relay key goes in the environment, which other people on the computer cannot read.
      env: {
        ...environment,
        ...target.env,
        ...(mcp
          ? {
              [RELAY_KEY_ENV]: mcp.key,
              // Claude Code gives up on a tool after a minute and calls it again unless told how long to wait;
              // a change waits for the person much longer than that. Codex is told in its arguments.
              MCP_TOOL_TIMEOUT: (APPROVAL_WAIT_SECONDS * 1000).toString(),
            }
          : {}),
      },
      sessionId: stored.sessionId,
      prompt: content,
      model: choice?.model ?? null,
      effort: choice?.effort ?? null,
      mcp: mcp
        ? { url: mcp.url, writes: true, localUrl: mcp.localUrl, actionsUrl: acting ? mcp.localUrl : null }
        : null,
      folders: readable,
      approve: acting ? askPerson : null,
      onChunk: (chunk) => {
        if (chunk.type === 'tool-call' || chunk.type === 'activity') {
          const part: ToolPart | null =
            chunk.type === 'activity'
              ? { type: ACTIVITY_PART_TYPE, id: chunk.id, data: { label: chunk.label, status: 'loading' } }
              : toolPart(chunk.id, chunk.name, chunk.input);

          if (part) {
            tools.set(chunk.id, part);
            run.parts.push(part);
            push(part);
          }
        } else if (chunk.type === 'web') {
          const items = web ? (web.data.items as unknown[]) : [];

          if (items.length < WEB_ITEM_LIMIT) {
            const next: ToolPart = {
              type: WEB_PART_TYPE,
              id: `local-web-${run.id}`,
              data: {
                items: [...items, { kind: chunk.kind, text: chunk.text.slice(0, WEB_TEXT_LIMIT) }],
                status: 'done',
              },
            };

            if (web) {
              run.parts[run.parts.indexOf(web)] = next;
            } else {
              run.parts.push(next);
            }

            web = next;
            // The same id replaces the record in the page.
            push(next);
          }
        } else if (chunk.type === 'tool-result') {
          const started = tools.get(chunk.id);

          if (started) {
            const part = finishedToolPart(started, chunk.error);

            tools.delete(chunk.id);
            run.parts[run.parts.indexOf(started)] = part;
            // The same id replaces the running line in the page.
            push(part);
          }
        } else {
          applyChunk(run.parts, open, chunk);
          push(chunk);
        }
      },
    });
    run.saved = run.turn.done.then(async (outcome) => {
      const finishedAt = now().toISOString();
      mcp?.close();

      // A question nobody answered before the turn ended is no longer open.
      for (const settle of [...run.approvals.values()]) {
        settle('cancel', 'cancelled');
      }

      // A call cut short by a stop has no result; it is not left spinning.
      for (const started of tools.values()) {
        run.parts[run.parts.indexOf(started)] = finishedToolPart(started, null);
      }

      // Charts and tables are saved the way the page drew them while the reply streamed.
      const parts = run.parts.flatMap((part) => (part.type === 'text' ? splitRichOutput(part.text) : [part]));
      const kept = parts.filter((part) => !('text' in part) || part.text);

      assistantMessage.parts = kept;
      assistantMessage.textContent = textOf(kept);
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

      onTurnSaved?.(projectId, stored.chat.id, assistantMessage.id);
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

      const choice = parseLocalModelId(input.modelId);

      if (!choice || typeof input.modelId !== 'string') {
        throw new LocalAgentRefusal('Choose a local agent for this chat.');
      }

      const { agentId } = choice;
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

        if (!stored) {
          return null;
        }

        // The person can pick another model or effort of the same agent between messages. The agent itself
        // stays: its program holds the conversation.
        if (typeof input.modelId === 'string' && parseLocalModelId(input.modelId)?.agentId === stored.agentId) {
          stored.chat.modelId = input.modelId;
        }

        return runTurn(projectId, stored, content);
      });
    },
    list: async (projectId) => {
      const names = await readdir(join(dir, projectId)).catch(() => [] as string[]);
      const chats = await Promise.all(
        names
          .filter((name) => name.endsWith('.json') && CHAT_ID.test(name.slice(0, -'.json'.length)))
          .map(async (name) => (await load(projectId, name.slice(0, -'.json'.length)))?.chat ?? null)
      );

      return chats
        .filter((chat): chat is Chat => chat !== null)
        .sort((a, b) => (b.lastMessageAt ?? b.createdAt).localeCompare(a.lastMessageAt ?? a.createdAt));
    },
    rename: async (projectId, chatId, title) => {
      if (typeof title !== 'string' || !title.trim() || title.length > RENAME_LIMIT) {
        throw new LocalAgentRefusal('Give the chat a title.');
      }

      const stored = await load(projectId, chatId);

      if (!stored) {
        return null;
      }

      const active = runs.get(chatId);

      stored.chat.title = title.trim();
      stored.chat.updatedAt = now().toISOString();

      // A running turn saves its own copy when it ends: the new title goes there too.
      if (active && !active.finished) {
        active.stored.chat.title = stored.chat.title;
      }

      await save(projectId, stored);

      return { chat: stored.chat };
    },
    remove: async (projectId, chatId) => {
      if (!(await load(projectId, chatId))) {
        return null;
      }

      const run = runs.get(chatId);

      if (run && !run.finished) {
        run.turn?.interrupt();
        await run.saved.catch(() => undefined);
      }

      runs.delete(chatId);
      await rm(fileOf(projectId, chatId), { force: true });

      return { success: true };
    },
    turn: async (projectId, chatId, turnId) => {
      const stored = await load(projectId, chatId);
      const index = stored?.messages.findIndex((message) => message.id === turnId && message.role === 'assistant');
      const reply = stored && index !== undefined && index > 0 ? stored.messages[index] : undefined;
      const asked = stored && index !== undefined && index > 0 ? stored.messages[index - 1] : undefined;

      if (!stored || !reply || asked?.role !== 'user' || reply.status === 'streaming') {
        return null;
      }

      return {
        modelId: reply.modelId ?? stored.chat.modelId,
        userMessage: { id: asked.id, content: asked.textContent, createdAt: asked.createdAt },
        assistantMessage: {
          parts: reply.parts ?? [],
          status: reply.status,
          ...(reply.error ? { error: reply.error } : {}),
          createdAt: reply.createdAt,
        },
      };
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
    decide: async (projectId, chatId, approvalId, decision) => {
      if (decision !== 'approve' && decision !== 'decline') {
        throw new LocalAgentRefusal('Approve or decline the change.');
      }

      const settle = (await load(projectId, chatId)) ? runs.get(chatId)?.approvals.get(approvalId) : undefined;

      if (!settle) {
        return null;
      }

      const status = decision === 'approve' ? 'approved' : 'declined';

      settle(decision === 'approve' ? 'accept' : 'decline', status);

      return { approval: { id: approvalId, status } };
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
