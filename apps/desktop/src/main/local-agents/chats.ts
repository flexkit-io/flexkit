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
import { attachmentsSummary, fetchAttachments, fileKind, readAttachments } from './attachments.ts';
import type { ChatAttachment, UploadPlace } from './attachments.ts';
import { agentEnv, APPROVAL_WAIT_SECONDS, RELAY_KEY_ENV } from './driver.ts';
import type { AgentDriver, ChatChunk, RunningTurn } from './driver.ts';
import { catchUpPrompt } from './catch-up.ts';
import type { LocalTurnBody } from './chat-sync.ts';
import { createLocalActions } from './local-actions.ts';
import { LOCAL_MODEL_PREFIX, parseLocalModelId } from './models.ts';
import type { ApprovalAnswer, ApprovalRequest, McpRelay } from './relay.ts';
import { splitRichOutput } from './rich-output.ts';
import type { SpecPart } from './rich-output.ts';
import { createSuggestionFilter } from './suggested-prompt.ts';
import type { SuggestedPromptPart } from './suggested-prompt.ts';
import { LocalAgentRefusal } from './service.ts';
import type { LocalAgentLaunch } from './service.ts';

export { LOCAL_MODEL_PREFIX };

const CHAT_ID = /^local-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const PROMPT_LIMIT = 200_000;
/** Where a project's attached files are kept, inside the folder its turns run in. */
const ATTACHMENTS_FOLDER = 'attachments';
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

/**
 * A stored part of a reply: text, reasoning, one tool call as the chat shows it, a piece of a chart or table, or
 * the next message the agent suggests (the last three are `data-*` parts).
 */
export type ChatPart =
  | { type: 'text' | 'reasoning'; text: string }
  | FilePart
  | ToolPart
  | SpecPart
  | SuggestedPromptPart;

/** A file the person attached to their message, as the Studio shows it. */
interface FilePart extends ChatAttachment {
  type: 'file';
}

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
  | SuggestedPromptPart
  | { type: 'finish'; messageMetadata: { flexkitTerminal: true } };

export interface ChatMessage {
  createdAt: string;
  error: string | null;
  id: string;
  kind: null;
  /** The agent, model and effort that wrote a reply, as the chat's model id was then. Absent on older chats. */
  modelId?: string | null;
  /**
   * Written elsewhere (by a cloud model, or on another computer) and brought
   * into this chat so its history is whole. It is never saved to Flexkit
   * from here: it came from there.
   */
  imported?: true;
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
  /**
   * How many of the chat's messages the agent's session has seen. The ones
   * after it were written without the agent and are handed over with the
   * next message. Absent in chats where the agent wrote every reply.
   */
  sessionSeen?: number;
  /** Who started the chat, by their id on Flexkit; absent when nobody was signed in. */
  userId?: string;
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
  /** Whether an agent is writing a reply in any chat, or a reply is about to start. */
  isRunning: (agentId: string) => boolean;
  /** Starts a chat with its first message. */
  start: (
    projectId: string,
    input: { content: unknown; modelId: unknown; attachments?: unknown }
  ) => Promise<{ chat: Chat; turn: ChatTurn }>;
  /** Null for a chat that does not exist. Refuses while a reply is still being written. */
  /**
   * `history` is the chat as Flexkit has it. Messages of it that are not here
   * yet are added first, so a chat that went on with a cloud model, or began
   * with one, continues here whole; a chat that is not on this computer at
   * all is created from it. A model of another agent moves the chat to that agent.
   */
  send: (
    projectId: string,
    chatId: string,
    input: { content: unknown; modelId?: unknown; attachments?: unknown; history?: unknown; title?: unknown }
  ) => Promise<ChatTurn | null>;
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

const MESSAGE_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
/** How many messages of a chat, and how much of them, are taken from Flexkit at once. */
const HISTORY_LIMIT = 500;
const HISTORY_BYTES = 8 * 1024 * 1024;

/**
 * The messages of a chat as Flexkit has them, as the page passes them on.
 * Only finished messages with a proper id are kept, in the shape the chat
 * stores; anything else is left out.
 */
function readHistory(value: unknown): ChatMessage[] {
  if (!Array.isArray(value)) {
    return [];
  }

  const messages: ChatMessage[] = [];
  let size = 0;

  for (const entry of value.slice(-HISTORY_LIMIT)) {
    if (typeof entry !== 'object' || entry === null) {
      continue;
    }

    const message = entry as { [key: string]: unknown };
    const { createdAt, id, role, textContent } = message;

    if (
      typeof id !== 'string' ||
      !MESSAGE_ID.test(id) ||
      (role !== 'user' && role !== 'assistant') ||
      (message.status !== 'complete' && message.status !== 'failed') ||
      typeof createdAt !== 'string' ||
      Number.isNaN(Date.parse(createdAt)) ||
      typeof textContent !== 'string' ||
      // A notice in the chat, such as a watcher's report, is not part of what was said.
      (message.kind !== undefined && message.kind !== null)
    ) {
      continue;
    }

    const parts = Array.isArray(message.parts)
      ? message.parts.filter(
          (part): part is ChatPart =>
            typeof part === 'object' && part !== null && typeof (part as { type?: unknown }).type === 'string'
        )
      : null;

    size += JSON.stringify(parts).length + textContent.length;

    if (size > HISTORY_BYTES) {
      break;
    }

    messages.push({
      createdAt,
      error: typeof message.error === 'string' ? message.error : null,
      id,
      imported: true,
      kind: null,
      modelId: typeof message.modelId === 'string' ? message.modelId : null,
      parts,
      role,
      status: message.status,
      textContent,
      workflowRunId: null,
    });
  }

  return messages;
}

/**
 * A message as an agent that was not there is told of it: its words, and
 * where its files and the images made in it are, which the words leave out.
 */
function heardText(message: ChatMessage): string {
  const notes = (message.parts ?? []).flatMap((part) => {
    const { data, filename, url } = part as { data?: { url?: unknown }; filename?: unknown; url?: unknown };

    if (part.type === 'file' && typeof url === 'string') {
      return [`[Attached file "${typeof filename === 'string' ? filename : 'file'}": ${url}]`];
    }

    return part.type === 'data-generated-image' && typeof data?.url === 'string'
      ? [`[An image was created here: ${data.url}]`]
      : [];
  });

  return [message.textContent, ...notes].join('\n');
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
  onTurnStarted,
  user,
  uploads,
  download,
  now = () => new Date(),
}: {
  /** Fetches an attached file from Flexkit's file store; the tests pass their own. */
  download?: (url: string) => Promise<Buffer>;
  /** Told once a turn has ended and is saved here, so it can be saved to Flexkit too. */
  onTurnSaved?: (projectId: string, chatId: string, turnId: string) => void;
  /**
   * Who is signed in to Flexkit. A chat belongs to whoever started it: with
   * someone else signed in it is not listed, opened or changed. Without this,
   * or for a chat started while nobody was signed in, chats belong to the computer.
   */
  user?: () => Promise<string | null>;
  /**
   * Where the signed-in person's uploads in a project are, as Flexkit says;
   * null when it cannot be asked. With this, an attachment is fetched only
   * from there.
   */
  uploads?: (projectId: string) => Promise<UploadPlace | null>;
  /** Told as a turn starts, with the id it will be saved under. */
  onTurnStarted?: (turnId: string) => void;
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

  /** A chat of the person who is signed in. One that is someone else's is as good as not there. */
  async function load(projectId: string, chatId: string): Promise<StoredChat | null> {
    const stored = await loadAny(projectId, chatId);

    return stored && (await isMine(stored)) ? stored : null;
  }

  async function isMine(stored: StoredChat): Promise<boolean> {
    return stored.userId === undefined || user === undefined || stored.userId === (await user());
  }

  async function loadAny(projectId: string, chatId: string): Promise<StoredChat | null> {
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

  /** Whose a new chat is. */
  async function owner(): Promise<{ userId?: string }> {
    const userId = (await user?.().catch(() => null)) ?? null;

    return userId === null ? {} : { userId };
  }

  /** The person's message: their words, their files, or both. */
  async function readMessage(
    projectId: string,
    input: { content: unknown; attachments?: unknown }
  ): Promise<{ content: string; attachments: ChatAttachment[] }> {
    const named = Array.isArray(input.attachments) && input.attachments.length > 0;
    const place = named && uploads ? await uploads(projectId).catch(() => null) : undefined;

    if (place === null) {
      throw new LocalAgentRefusal('The attached files could not be verified: Flexkit could not be reached.');
    }

    const attachments = readAttachments(input.attachments, projectId, place);
    const content = typeof input.content === 'string' ? input.content : '';

    if (!content.trim() && attachments.length === 0) {
      throw new LocalAgentRefusal('Write a message first.');
    }

    if (content.length > PROMPT_LIMIT) {
      throw new LocalAgentRefusal('That message is too long.');
    }

    return { content: content.trim() ? content : '', attachments };
  }

  /**
   * A chat that began on Flexkit and continues here: it gets the id it has
   * there, with `local-` in front, and its messages so far. Null without a
   * local model to run it or a proper id.
   */
  function adopt(
    chatId: string,
    choice: ReturnType<typeof parseLocalModelId>,
    history: ChatMessage[],
    title: unknown
  ): StoredChat | null {
    if (!CHAT_ID.test(chatId) || !choice || history.length === 0) {
      return null;
    }

    const at = now().toISOString();
    const first = history.find((message) => message.role === 'user');

    return {
      version: 1,
      agentId: choice.agentId,
      sessionId: null,
      sessionSeen: 0,
      chat: {
        createdAt: history[0]?.createdAt ?? at,
        id: chatId,
        lastMessageAt: null,
        modelId: `${LOCAL_MODEL_PREFIX}${choice.agentId}`,
        title:
          typeof title === 'string' && title.trim()
            ? title.trim().slice(0, RENAME_LIMIT)
            : titleOf(first?.textContent ?? ''),
        updatedAt: at,
      },
      messages: [],
    };
  }

  /** Adds the turn's two messages to the chat, saves it, and starts the agent. */
  async function runTurn(
    projectId: string,
    stored: StoredChat,
    { content, attachments }: { content: string; attachments: ChatAttachment[] }
  ): Promise<ChatTurn> {
    const driver = drivers[stored.agentId];
    const target = await launch(stored.agentId);

    if (!driver) {
      throw new LocalAgentRefusal(`${target.definition.name} cannot be used in chats yet.`);
    }

    for (const attachment of attachments) {
      const kind = fileKind(attachment.mediaType);

      if (kind !== null && kind !== 'text' && !driver.reads?.includes(kind)) {
        throw new LocalAgentRefusal(
          `${target.definition.name} cannot read ${kind === 'pdf' ? 'PDF files' : 'images'} here. Pick another model for this message.`
        );
      }
    }

    const cwd = workspaceDir(projectId);
    const at = now().toISOString();
    const userMessageId = randomUUID();
    // The files are fetched into the folder the turn runs in, before anything is kept: a file that cannot be
    // had refuses the message.
    const fetched =
      attachments.length === 0
        ? { files: [], text: '' }
        : await fetchAttachments({
            attachments,
            dir: join(cwd, ATTACHMENTS_FOLDER, stored.chat.id, userMessageId),
            download,
          });
    const choice = parseLocalModelId(stored.chat.modelId);
    // What was said without this agent: everything, when its session is new; otherwise what came after its last turn.
    const seen = stored.sessionId === null ? 0 : (stored.sessionSeen ?? stored.messages.length);
    const prompt = catchUpPrompt(
      stored.messages
        .slice(seen)
        .filter((message) => message.status !== 'streaming')
        .map((message) => ({ role: message.role, textContent: heardText(message) })),
      [fetched.text, content || 'See the attached files.'].filter(Boolean).join('\n\n')
    );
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
      id: userMessageId,
      kind: null,
      parts: [
        ...attachments.map((attachment): FilePart => ({ ...attachment, type: 'file' })),
        ...(content ? [{ type: 'text' as const, text: content }] : []),
      ],
      role: 'user',
      status: 'complete',
      textContent: content || attachmentsSummary(attachments),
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
    onTurnStarted?.(assistantMessage.id);
    stored.messages.push(userMessage, assistantMessage);
    stored.chat.lastMessageAt = at;
    stored.chat.updatedAt = at;
    await save(projectId, stored);

    const open = new Map<string, TextPart>();
    const tools = new Map<string, ToolPart>();
    /** Takes the agent's suggested next message out of the reply's text. */
    const suggestions = createSuggestionFilter();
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
      files: fetched.files,
      prompt,
      model: choice?.model ?? null,
      effort: choice?.effort ?? null,
      mcp: mcp
        ? { url: mcp.url, writes: true, localUrl: mcp.localUrl, actionsUrl: acting ? mcp.localUrl : null }
        : null,
      folders: readable,
      approve: acting ? askPerson : null,
      onChunk: (chunk) => {
        if (chunk.type === 'tool-call' || chunk.type === 'activity') {
          suggestions.reset();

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
        } else if (chunk.type === 'text-delta' || chunk.type === 'text-end') {
          const text =
            chunk.type === 'text-delta' ? suggestions.push(chunk.id, chunk.delta) : suggestions.end(chunk.id);

          if (text) {
            const shown = { type: 'text-delta', id: chunk.id, delta: text } as const;

            applyChunk(run.parts, open, shown);
            push(shown);
          }

          if (chunk.type === 'text-end') {
            applyChunk(run.parts, open, chunk);
            push(chunk);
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

      const prompt = outcome.status === 'complete' ? suggestions.suggestion() : null;

      if (prompt !== null) {
        const suggested: SuggestedPromptPart = { type: 'data-suggested-prompt', data: { prompt } };

        kept.push(suggested);
        push(suggested);
      }

      assistantMessage.parts = kept;
      assistantMessage.textContent = textOf(kept);
      // A stopped reply is kept as far as it got, like any finished one.
      assistantMessage.status = outcome.status === 'failed' ? 'failed' : 'complete';
      assistantMessage.error = outcome.error;
      stored.sessionId = outcome.sessionId ?? stored.sessionId;
      // The agent has now been given everything up to its own reply.
      stored.sessionSeen = stored.messages.length;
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
    // A chat that is starting has already been told it may; which agent it is for is not known here.
    isRunning: (agentId) =>
      starting.size > 0 || [...runs.values()].some((run) => !run.finished && run.stored.agentId === agentId),
    start: async (projectId, input) => {
      const message = await readMessage(projectId, input);
      const choice = parseLocalModelId(input.modelId);

      if (!choice || typeof input.modelId !== 'string') {
        throw new LocalAgentRefusal('Choose a local agent for this chat.');
      }

      const { agentId } = choice;
      const at = now().toISOString();
      const stored: StoredChat = {
        ...(await owner()),
        version: 1,
        agentId,
        sessionId: null,
        chat: {
          createdAt: at,
          id: `local-${randomUUID()}`,
          lastMessageAt: null,
          modelId: input.modelId,
          title: titleOf(message.content || attachmentsSummary(message.attachments)),
          updatedAt: at,
        },
        messages: [],
      };
      const turn = await exclusively(stored.chat.id, () => runTurn(projectId, stored, message));

      return { chat: stored.chat, turn };
    },
    send: async (projectId, chatId, input) => {
      const message = await readMessage(projectId, input);

      return exclusively(chatId, async () => {
        const choice = parseLocalModelId(input.modelId);
        const history = readHistory(input.history);
        const here = await loadAny(projectId, chatId);

        // Someone else's chat on this computer is neither continued nor replaced.
        if (here && !(await isMine(here))) {
          return null;
        }

        const stored = here ?? adopt(chatId, choice, history, input.title);

        if (!stored) {
          return null;
        }

        if (!here) {
          Object.assign(stored, await owner());
        }

        // What Flexkit has of this chat and this computer does not: turns a cloud model wrote.
        const known = new Set(stored.messages.map((message) => message.id));

        stored.messages.push(...history.filter((message) => !known.has(message.id)));

        if (choice && typeof input.modelId === 'string') {
          // Another agent starts its own session and is handed the conversation so far.
          if (choice.agentId !== stored.agentId) {
            stored.agentId = choice.agentId;
            stored.sessionId = null;
            stored.sessionSeen = 0;
          }

          stored.chat.modelId = input.modelId;
        }

        return runTurn(projectId, stored, message);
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
      await rm(join(workspaceDir(projectId), ATTACHMENTS_FOLDER, chatId), { force: true, recursive: true });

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

      const attached = (asked.parts ?? [])
        .filter((part): part is FilePart => part.type === 'file')
        .map(({ type: _type, ...attachment }) => attachment);

      return {
        modelId: reply.modelId ?? stored.chat.modelId,
        userMessage: {
          id: asked.id,
          content: asked.textContent,
          createdAt: asked.createdAt,
          ...(attached.length > 0 ? { attachments: attached } : {}),
        },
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
