/**
 * The Codex driver: one `codex app-server` process per turn, spoken to in
 * JSON-RPC over its standard input and output.
 *
 * The app server is the interface Codex has for a host application. Unlike
 * `codex exec`, it asks the host before Codex changes a file, so that
 * question can be put to the person in the chat, and it sends a reply as it
 * is written.
 *
 * Codex runs with a home folder of its own (`CODEX_HOME`, set by the agent
 * service): the app server has no option to leave the person's own config,
 * rules and MCP servers out, and a separate home has none of them. The price
 * is that the person signs in to Codex once more, for that folder, with
 * Codex's own `codex login`. The app never reads what Codex keeps there.
 *
 * Codex names the conversation (a thread) itself; later turns continue it
 * with `thread/resume`.
 *
 * Never used here: the app server's own sign-in requests. Signing in is the
 * person's, in a terminal.
 */

import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { APPROVAL_WAIT_SECONDS, computerNote, MCP_SERVER_NAME, RELAY_KEY_ENV, shownPath } from './driver.ts';
import type { AgentDriver, ChatChunk, McpAccess, RunningTurn, TurnInput, TurnOutcome } from './driver.ts';
import { fileChangeQuestion, LOCAL_SERVER_NAME, writablePath } from './local-actions.ts';
import type { FileChange } from './local-actions.ts';

/**
 * Features that give Codex something to act with or load the person's own
 * additions. Checked on 0.178.0: without `apps`, a fresh Codex home still
 * connected the apps of the person's account (their mail, for one).
 */
const SHELL_FEATURE = 'shell_tool';

const DISABLED_FEATURES = [
  'apps',
  'plugins',
  'remote_plugin',
  'hooks',
  SHELL_FEATURE,
  'unified_exec',
  'browser_use',
  'browser_use_external',
  'in_app_browser',
  'computer_use',
  'image_generation',
  'multi_agent',
  'skill_search',
  'tool_suggest',
  'goals',
  'worktrees',
];

/** The name of the permission profile a turn with folders runs under. */
const READ_PROFILE = 'flexkit_read';

/** How the app names itself to Codex, which passes it on to its provider in the user agent. */
export const CLIENT_INFO = { name: 'flexkit_studio', title: 'Flexkit Studio', version: '1' };

/**
 * The arguments the app server starts with. The conversation and the prompt
 * are sent afterwards, see `createCodexSession`.
 *
 * Every turn has Codex's own web search on (`web_search="live"`), which
 * also opens pages. It runs at Codex's provider, not on this computer, and
 * needs no approval. Commands have no network.
 *
 * With folders to read, Codex gets its shell, which is how it reads files,
 * under a permission profile instead of the read-only sandbox: that sandbox
 * blocks writing but lets commands read the whole disk. The profile lets
 * commands read the picked folders, the empty folder the turn runs in, and
 * what a command needs of the system. Checked on 0.178.0: the home folder is
 * refused, writing and the network stay blocked, and a command stays inside
 * the profile even when its request to leave it is approved.
 * `project_doc_max_bytes=0` keeps an AGENTS.md from being taken as
 * instructions.
 *
 * When the person lets agents change files and run commands, Codex changes
 * files with its own editing tool, asking first (see `answerCodexRequest`),
 * and gets `run_command` on the relay for a command that needs more than its
 * sandbox allows: the app carries that one out, see `local-actions.ts`.
 */
export function codexArgs({
  mcp = null,
  folders = [],
  acting = false,
}: {
  mcp?: McpAccess | null;
  folders?: string[];
  /** The person lets agents ask to change files and run commands. */
  acting?: boolean;
}): string[] {
  const note = computerNote(folders, acting ? actingNote(folders, mcp?.actionsUrl ?? null) : null);

  return [
    'app-server',
    '-c',
    'web_search="live"',
    ...(folders.length === 0
      ? ['-c', 'sandbox_mode="read-only"']
      : [
          '-c',
          `default_permissions="${READ_PROFILE}"`,
          '-c',
          // The values are TOML, and a JSON string is a TOML string, so any folder name is safe here.
          `permissions.${READ_PROFILE}.filesystem={":root"="deny",":minimal"="read",":workspace_roots"={"."="read"},${folders
            .map((folder) => `${JSON.stringify(folder)}="read"`)
            .join(',')}}`,
          '-c',
          'project_doc_max_bytes=0',
        ]),
    // The value is TOML: a JSON string is one.
    ...(mcp === null
      ? []
      : [
          '-c',
          `mcp_servers.${MCP_SERVER_NAME}.url=${JSON.stringify(mcp.url)}`,
          // Codex reads the key from its environment, so it is not among the arguments.
          '-c',
          `mcp_servers.${MCP_SERVER_NAME}.bearer_token_env_var=${JSON.stringify(RELAY_KEY_ENV)}`,
          ...(mcp.writes
            ? [
                // The relay puts a change to records to the person in the chat, so Codex does not ask about the
                // tool itself, and the call waits for their answer.
                '-c',
                `mcp_servers.${MCP_SERVER_NAME}.default_tools_approval_mode="approve"`,
                '-c',
                `mcp_servers.${MCP_SERVER_NAME}.tool_timeout_sec=${APPROVAL_WAIT_SECONDS.toString()}`,
              ]
            : []),
          ...(mcp.actionsUrl
            ? [
                '-c',
                `mcp_servers.${LOCAL_SERVER_NAME}.url=${JSON.stringify(mcp.actionsUrl)}`,
                '-c',
                `mcp_servers.${LOCAL_SERVER_NAME}.bearer_token_env_var=${JSON.stringify(RELAY_KEY_ENV)}`,
                // As with a change to records: the app asks the person.
                '-c',
                `mcp_servers.${LOCAL_SERVER_NAME}.default_tools_approval_mode="approve"`,
                '-c',
                `mcp_servers.${LOCAL_SERVER_NAME}.tool_timeout_sec=${APPROVAL_WAIT_SECONDS.toString()}`,
              ]
            : []),
        ]),
    // A resumed conversation ignores instructions sent with the request (checked on 0.178.0), so they go here.
    ...(note === null ? [] : ['-c', `developer_instructions=${JSON.stringify(note)}`]),
    ...DISABLED_FEATURES.filter((feature) => folders.length === 0 || feature !== SHELL_FEATURE).flatMap((feature) => [
      '--disable',
      feature,
    ]),
  ];
}

/** What Codex is told about changing files and running commands. */
function actingNote(folders: readonly string[], actionsUrl: string | null): string {
  return [
    ...(folders.length === 0
      ? []
      : [
          'You can also change files in the shared folders, with your own file-editing tool (apply_patch) and never with a shell command.',
          'Your shell is confined: it cannot write, use the network, or read outside those folders, and asking for approval does not change that.',
        ]),
    ...(actionsUrl === null
      ? []
      : [
          `For a command that needs more than that, use the ${LOCAL_SERVER_NAME} tool run_command.${folders.length === 0 ? '' : ' To list, search or read the shared files, use your own shell, which needs no approval.'}`,
        ]),
  ].join(' ');
}

/** A command as the person would type it: Codex wraps each one in a shell. */
function shownCommand(command: string): string {
  const match = /^\S+ -l?c (?:(['"])([\s\S]*)\1|(\S+))$/.exec(command);

  return match?.[2] ?? match?.[3] ?? command;
}

function isRecord(value: unknown): value is { [key: string]: unknown } {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function messageOf(value: unknown): string | null {
  if (typeof value === 'string' && value.trim()) {
    return value;
  }

  return isRecord(value) ? messageOf(value.message) : null;
}

/** The file changes of one of Codex's edits, in the app's own terms. Null when any of it is not understood. */
function fileChangesOf(item: { [key: string]: unknown }): FileChange[] | null {
  if (!Array.isArray(item.changes) || item.changes.length === 0) {
    return null;
  }

  const changes: FileChange[] = [];

  for (const change of item.changes as unknown[]) {
    const kind = isRecord(change) && isRecord(change.kind) ? change.kind : null;

    if (
      !isRecord(change) ||
      kind === null ||
      typeof change.path !== 'string' ||
      (kind.type !== 'add' && kind.type !== 'update' && kind.type !== 'delete')
    ) {
      return null;
    }

    const movedTo = kind.move_path ?? kind.movePath ?? null;

    if (movedTo !== null && typeof movedTo !== 'string') {
      return null;
    }

    changes.push({
      path: change.path,
      kind: kind.type,
      movedTo,
      diff: typeof change.diff === 'string' ? change.diff : '',
    });
  }

  return changes;
}

/** Reads the app server's notifications and reports what they mean for the chat. */
export interface CodexTranslator {
  push: (method: string, params: unknown) => ChatChunk[];
  /** Closes whatever is still open once the turn has ended. */
  end: () => ChatChunk[];
  /** How the turn ended, once Codex has said so. */
  result: () => { status: TurnOutcome['status']; error: string | null } | null;
  /** The file changes of an edit Codex has announced. */
  fileChanges: (itemId: string) => FileChange[] | null;
}

/**
 * Turns the app server's notifications into chat chunks. Messages and
 * reasoning summaries arrive piece by piece; tool calls, commands, edits and
 * web searches become the chat's status lines. Everything else is skipped.
 */
export function createCodexTranslator(folders: readonly string[] = []): CodexTranslator {
  let error: string | null = null;
  let result: { status: TurnOutcome['status']; error: string | null } | null = null;
  /** Tool calls already reported as started. */
  const calls = new Set<string>();
  /** Text and reasoning parts that have started and not ended, by item. */
  const open = new Map<string, 'text' | 'reasoning'>();
  const edits = new Map<string, FileChange[]>();

  /** A piece of a message or of a reasoning summary. */
  function delta(kind: 'text' | 'reasoning', params: { [key: string]: unknown }): ChatChunk[] {
    if (typeof params.itemId !== 'string' || typeof params.delta !== 'string' || !params.delta) {
      return [];
    }

    const chunks: ChatChunk[] = [];

    if (!open.has(params.itemId)) {
      open.set(params.itemId, kind);
      chunks.push({ type: `${kind}-start`, id: params.itemId });
    }

    chunks.push({ type: `${kind}-delta`, id: params.itemId, delta: params.delta });

    return chunks;
  }

  /** The end of a message or reasoning item. One that never arrived in pieces is sent whole. */
  function closeText(kind: 'text' | 'reasoning', item: { [key: string]: unknown }): ChatChunk[] {
    if (typeof item.id !== 'string') {
      return [];
    }

    if (open.delete(item.id)) {
      return [{ type: `${kind}-end`, id: item.id }];
    }

    const whole =
      typeof item.text === 'string'
        ? item.text
        : Array.isArray(item.summary)
          ? item.summary.filter((part) => typeof part === 'string').join('\n\n')
          : '';

    return whole
      ? [
          { type: `${kind}-start`, id: item.id },
          { type: `${kind}-delta`, id: item.id, delta: whole },
          { type: `${kind}-end`, id: item.id },
        ]
      : [];
  }

  /** Something Codex does itself, shown as a status line from its start to its end. */
  function activity(id: unknown, label: string, finished: boolean, extra: ChatChunk[] = []): ChatChunk[] {
    if (typeof id !== 'string') {
      return [];
    }

    const chunks: ChatChunk[] = [];

    if (!calls.has(id)) {
      calls.add(id);
      chunks.push({ type: 'activity', id, label });
    }

    if (finished) {
      // How it ended is for Codex to read, not a failure of the turn.
      chunks.push(...extra, { type: 'tool-result', id, error: null });
    }

    return chunks;
  }

  /** A call to an MCP tool, when it starts and when it ends. */
  function toolCall(item: { [key: string]: unknown }, finished: boolean): ChatChunk[] {
    if (typeof item.id !== 'string' || typeof item.tool !== 'string') {
      return [];
    }

    // A command the app runs after the person approves: the question in the chat says what it is.
    if (item.server === LOCAL_SERVER_NAME) {
      const command = isRecord(item.arguments) ? item.arguments.command : null;

      return activity(item.id, `Running ${typeof command === 'string' ? command : ''}`.trim(), finished);
    }

    if (item.server !== MCP_SERVER_NAME) {
      return [];
    }

    const chunks: ChatChunk[] = [];

    if (!calls.has(item.id)) {
      calls.add(item.id);
      chunks.push({ type: 'tool-call', id: item.id, name: item.tool, input: item.arguments ?? {} });
    }

    if (finished) {
      const failed = item.status === 'failed' || (item.error !== null && item.error !== undefined);

      chunks.push({
        type: 'tool-result',
        id: item.id,
        error: failed ? (messageOf(item.error) ?? 'The tool call failed.') : null,
      });
    }

    return chunks;
  }

  /** A web search or an opened page. Codex says what it was only when it is done, so the record is made then. */
  function webSearch(item: { [key: string]: unknown }, finished: boolean): ChatChunk[] {
    const action = isRecord(item.action) ? item.action : {};
    const text = (value: unknown): string | null => (typeof value === 'string' && value ? value : null);
    const url = text(action.url);
    const query = text(action.query) ?? text(item.query);
    const record: ChatChunk[] = url
      ? [{ type: 'web', kind: 'page', text: url }]
      : query
        ? [{ type: 'web', kind: 'search', text: query }]
        : [];

    return activity(item.id, 'Using the web', finished, record);
  }

  function item(value: { [key: string]: unknown }, finished: boolean): ChatChunk[] {
    switch (value.type) {
      case 'agentMessage':
        return finished ? closeText('text', value) : [];
      case 'reasoning':
        return finished ? closeText('reasoning', value) : [];
      case 'mcpToolCall':
        return toolCall(value, finished);
      case 'commandExecution':
        return typeof value.command === 'string'
          ? activity(value.id, `Running ${shownCommand(value.command)}`, finished)
          : [];
      case 'webSearch':
        return webSearch(value, finished);
      case 'fileChange': {
        const changes = fileChangesOf(value);

        if (typeof value.id === 'string' && changes) {
          edits.set(value.id, changes);
        }

        return activity(
          value.id,
          `Writing ${(changes ?? []).map((change) => shownPath(folders, change.path)).join(', ')}`.trim(),
          finished
        );
      }
      default:
        return [];
    }
  }

  return {
    push: (method, params) => {
      if (!isRecord(params)) {
        return [];
      }

      if (method === 'item/agentMessage/delta') {
        return delta('text', params);
      }

      if (method === 'item/reasoning/summaryTextDelta') {
        return delta('reasoning', params);
      }

      if ((method === 'item/started' || method === 'item/completed') && isRecord(params.item)) {
        return item(params.item, method === 'item/completed');
      }

      if (method === 'error') {
        // Codex also reports retries this way; only a failed turn makes it the outcome.
        error = messageOf(params.error) ?? error;
      } else if (method === 'turn/completed') {
        const turn = isRecord(params.turn) ? params.turn : {};

        result =
          turn.status === 'failed'
            ? { status: 'failed', error: messageOf(turn.error) ?? error ?? 'Codex could not finish the reply.' }
            : { status: turn.status === 'interrupted' ? 'interrupted' : 'complete', error: null };
      }

      return [];
    },
    end: () => {
      const chunks: ChatChunk[] = [...open].map(([id, kind]) => ({ type: `${kind}-end`, id }));

      open.clear();

      return chunks;
    },
    result: () => result,
    fileChanges: (itemId) => edits.get(itemId) ?? null,
  };
}

/**
 * Answers a question the app server puts to its host. Never rejects.
 *
 * - A file change is put to the person, when they have turned that on and
 *   every file is inside a folder they share. Codex writes an approved change
 *   wherever it points (checked on 0.178.0: one outside the shared folders
 *   was written), so that check is the app's to make, before the person is
 *   asked and again after they answer.
 * - A command is always declined. Codex asks to run one outside its sandbox,
 *   but an approved one stays inside the read profile all the same (checked
 *   on 0.178.0), so approving would promise what does not happen. For such a
 *   command Codex has `run_command`, see `local-actions.ts`.
 * - Anything else, the app server's sign-in requests among them, is refused.
 */
export async function answerCodexRequest(
  method: string,
  params: unknown,
  {
    folders,
    approve,
    fileChanges,
  }: {
    folders: readonly string[];
    approve: TurnInput['approve'];
    fileChanges: (itemId: string) => FileChange[] | null;
  }
): Promise<{ result: unknown } | { error: { code: number; message: string } }> {
  if (method === 'item/commandExecution/requestApproval') {
    return { result: { decision: 'decline' } };
  }

  if (method !== 'item/fileChange/requestApproval') {
    return { error: { code: -32601, message: 'Not supported by this host.' } };
  }

  const decline = { result: { decision: 'decline' } };
  const changes = isRecord(params) && typeof params.itemId === 'string' ? fileChanges(params.itemId) : null;

  if (!approve || !changes) {
    return decline;
  }

  const allShared = async (): Promise<boolean> => {
    for (const change of changes) {
      for (const path of [change.path, ...(change.movedTo ? [change.movedTo] : [])]) {
        if ((await writablePath(folders, path).catch(() => null)) === null) {
          return false;
        }
      }
    }

    return true;
  };

  if (!(await allShared())) {
    return decline;
  }

  const answer = await approve({ tool: 'apply_patch', message: fileChangeQuestion(changes) }).catch(
    () => 'cancel' as const
  );

  // Checked again: the answer can come minutes after the question.
  return answer === 'accept' && (await allShared()) ? { result: { decision: 'accept' } } : decline;
}

/** One turn's conversation with the app server, apart from the process that carries it. */
export interface CodexSession {
  /** Sends the first request. */
  begin: () => void;
  /** Takes one line of the app server's output. */
  receive: (line: string) => void;
  /** Asks Codex to stop the turn. */
  interrupt: () => void;
  /** The conversation's id, once Codex has given it one. */
  threadId: () => string | null;
  /** How the turn ended, once it has; null while it runs. */
  result: () => { status: TurnOutcome['status']; error: string | null } | null;
}

const STARTED_OVER_ID = 'codex-started-over';
/** The first lines of a reply when Codex could not pick its conversation up again. It stays in the chat. */
export const STARTED_OVER_NOTE =
  '_Codex no longer has this conversation, so it started a new one. It does not remember the earlier messages._';

/**
 * Runs the protocol of one turn: say hello, start or resume the conversation,
 * send the prompt, then report what comes back until Codex says the turn is
 * over. `write` sends one message; `onEnd` is called once, when the turn has
 * ended and the process can go.
 */
export function createCodexSession({
  input,
  write,
  onEnd,
}: {
  input: Pick<
    TurnInput,
    'cwd' | 'sessionId' | 'prompt' | 'files' | 'folders' | 'approve' | 'onChunk' | 'model' | 'effort'
  >;
  write: (message: { [key: string]: unknown }) => void;
  onEnd: () => void;
}): CodexSession {
  const translator = createCodexTranslator(input.folders);
  /** What each request the app sent is for, by its id. */
  const sent = new Map<number, 'initialize' | 'thread' | 'new-thread' | 'turn' | 'interrupt'>();
  let nextId = 1;
  let threadId: string | null = null;
  let turnId: string | null = null;
  let wantsStop = false;
  let result: { status: TurnOutcome['status']; error: string | null } | null = null;

  function request(
    kind: 'initialize' | 'thread' | 'new-thread' | 'turn' | 'interrupt',
    method: string,
    params: object
  ): void {
    const id = nextId;

    nextId += 1;
    sent.set(id, kind);
    write({ jsonrpc: '2.0', id, method, params });
  }

  function emit(chunks: ChatChunk[]): void {
    for (const chunk of chunks) {
      input.onChunk(chunk);
    }
  }

  function finish(outcome: { status: TurnOutcome['status']; error: string | null }): void {
    if (result) {
      return;
    }

    emit(translator.end());
    result = outcome;
    onEnd();
  }

  function startThread(kind: 'thread' | 'new-thread', resume: string | null): void {
    // Without the person's say, Codex asks nobody and its sandbox is the whole answer.
    const settings = { cwd: input.cwd, approvalPolicy: input.approve ? 'on-request' : 'never' };

    if (resume === null) {
      request(kind, 'thread/start', settings);
    } else {
      request(kind, 'thread/resume', { ...settings, threadId: resume });
    }
  }

  function stopTurn(): void {
    if (threadId !== null && turnId !== null) {
      request('interrupt', 'turn/interrupt', { threadId, turnId });
    }
  }

  function onResponse(kind: string, message: { [key: string]: unknown }): void {
    const failure = message.error === undefined ? null : (messageOf(message.error) ?? 'unknown error');
    const response = isRecord(message.result) ? message.result : {};

    if (kind === 'initialize') {
      if (failure !== null) {
        finish({ status: 'failed', error: `Codex could not start: ${failure}` });

        return;
      }

      write({ jsonrpc: '2.0', method: 'initialized' });
      startThread('thread', input.sessionId);
    } else if (kind === 'thread' || kind === 'new-thread') {
      const id = isRecord(response.thread) ? response.thread.id : null;

      if (failure !== null || typeof id !== 'string') {
        // A conversation Codex no longer has (it was begun before Codex got a home of its own) starts over.
        if (kind === 'thread' && input.sessionId !== null) {
          startThread('new-thread', null);
        } else {
          finish({ status: 'failed', error: `Codex could not start the conversation: ${failure ?? 'no reply'}` });
        }

        return;
      }

      threadId = id;

      if (kind === 'new-thread') {
        // Said in the reply, so the person knows why Codex has forgotten the earlier messages.
        emit([
          { type: 'text-start', id: STARTED_OVER_ID },
          { type: 'text-delta', id: STARTED_OVER_ID, delta: STARTED_OVER_NOTE },
          { type: 'text-end', id: STARTED_OVER_ID },
        ]);
      }

      request('turn', 'turn/start', {
        threadId,
        // An attached image goes to Codex as a file on this computer, next to the message.
        input: [
          ...(input.files ?? [])
            .filter((file) => file.kind === 'image')
            .map((file) => ({ type: 'localImage', path: file.path })),
          { type: 'text', text: input.prompt },
        ],
        // The person's pick for this turn; without one Codex keeps its own default.
        ...(input.model ? { model: input.model } : {}),
        ...(input.model && input.effort ? { effort: input.effort } : {}),
      });
    } else if (kind === 'turn') {
      const id = isRecord(response.turn) ? response.turn.id : null;

      if (failure !== null) {
        finish({ status: 'failed', error: `Codex could not take the message: ${failure}` });

        return;
      }

      turnId = typeof id === 'string' ? id : null;

      if (wantsStop) {
        stopTurn();
      }
    }
  }

  return {
    begin: () => {
      request('initialize', 'initialize', { clientInfo: CLIENT_INFO });
    },
    receive: (line) => {
      let message: unknown;

      try {
        message = JSON.parse(line);
      } catch {
        return;
      }

      if (!isRecord(message) || result) {
        return;
      }

      const { id, method } = message;

      if (typeof method !== 'string') {
        const kind = typeof id === 'number' ? sent.get(id) : undefined;

        if (kind) {
          sent.delete(id as number);
          onResponse(kind, message);
        }

        return;
      }

      // A message with both a method and an id is a question to the host.
      if (id !== undefined) {
        void answerCodexRequest(method, message.params, {
          folders: input.folders,
          approve: input.approve,
          fileChanges: translator.fileChanges,
        }).then((answer) => {
          if (!result) {
            write({ jsonrpc: '2.0', id, ...answer });
          }
        });

        return;
      }

      emit(translator.push(method, message.params));

      const ended = translator.result();

      if (ended) {
        finish(ended);
      }
    },
    interrupt: () => {
      wantsStop = true;
      stopTurn();
    },
    threadId: () => threadId,
    result: () => result,
  };
}

/** How long Codex gets to stop after an interrupt before it is ended. */
const INTERRUPT_GRACE_MS = 5_000;
const STDERR_LIMIT = 2_000;

/** Runs one turn as one app server process. */
function startCodexTurn(input: TurnInput): RunningTurn {
  let interrupted = false;
  let killTimer: NodeJS.Timeout | undefined;
  let stderr = '';
  const child = spawn(
    input.path,
    codexArgs({ mcp: input.mcp, folders: input.folders, acting: input.approve !== null }),
    { cwd: input.cwd, env: input.env, stdio: ['pipe', 'pipe', 'pipe'] }
  );
  const session = createCodexSession({
    input,
    write: (message) => {
      if (child.stdin.writable) {
        child.stdin.write(`${JSON.stringify(message)}\n`);
      }
    },
    // The app server stays up after a turn; the turn's end is the process's.
    onEnd: () => child.kill('SIGTERM'),
  });

  const done = new Promise<TurnOutcome>((resolve) => {
    let failure: string | null = null;
    let settled = false;

    function settle(): void {
      if (settled) {
        return;
      }

      settled = true;
      clearTimeout(killTimer);

      const result = session.result();
      const sessionId = session.threadId();

      if (interrupted) {
        resolve({ status: 'interrupted', error: null, sessionId });
      } else if (result) {
        resolve({ ...result, sessionId });
      } else {
        const detail = failure ?? stderr.trim().split('\n').pop() ?? '';

        resolve({
          status: 'failed',
          error: detail ? `Codex stopped before it replied: ${detail}` : 'Codex stopped before it replied.',
          sessionId,
        });
      }
    }

    createInterface({ input: child.stdout, crlfDelay: Infinity }).on('line', (line) => {
      if (line.trim()) {
        session.receive(line);
      }
    });
    child.stderr.on('data', (data: Buffer) => {
      stderr = (stderr + data.toString('utf8')).slice(-STDERR_LIMIT);
    });
    child.on('error', (error) => {
      failure = error.message;
      settle();
    });
    child.on('close', settle);
  });

  child.stdin.on('error', () => undefined);
  session.begin();

  return {
    done,
    interrupt: () => {
      if (interrupted) {
        return;
      }

      interrupted = true;
      session.interrupt();
      killTimer = setTimeout(() => child.kill('SIGKILL'), INTERRUPT_GRACE_MS);
    },
  };
}

export const codexDriver: AgentDriver = {
  actions: 'command',
  // Codex takes an image next to the message. It has no way to open a PDF here.
  reads: ['image'],
  start: startCodexTurn,
};
