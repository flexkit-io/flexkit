/**
 * The Claude Code driver: one `claude -p` process per turn, printing its
 * events as lines of JSON.
 *
 * The first turn names the session (`--session-id`), later turns continue it
 * (`--resume`). Claude Code keeps the conversation in its own session store;
 * the app never reads it.
 */

import { randomUUID } from 'node:crypto';
import { filesNote } from './attachments.ts';
import { computerNote, MCP_SERVER_NAME, RELAY_KEY_ENV, runTurnProcess, shownPath } from './driver.ts';
import type { AgentDriver, ChatChunk, McpAccess, TurnTranslator } from './driver.ts';
import { LOCAL_SERVER_NAME, NOT_FETCHED, PERMISSION_TOOL } from './local-actions.ts';

/**
 * The arguments of a turn.
 *
 * `--safe-mode` and `--restricted` together leave the person's own setup out
 * of it: no CLAUDE.md, skills, plugins, hooks or settings files (checked on
 * 2.1.345: either one alone still loads some of them). `--strict-mcp-config`
 * with no config means no MCP servers, and `--tools ""` no built-in tools.
 *
 * Every turn gets Claude Code's web search and page fetching, allowed
 * without a prompt; `--restricted` leaves page fetching out unless it is
 * named. Nobody answers a prompt here (`--permission-prompts none`), so
 * anything else that would ask is refused.
 *
 * With folders to read, the turn gets Claude Code's three reading tools and
 * nothing that writes or runs. `--restricted` keeps them inside the folder
 * the turn runs in and the picked one (checked on 2.1.345: a path outside,
 * through `..` or through a link is refused), and a CLAUDE.md in the picked
 * folder is not loaded.
 * When the person lets agents change files and run commands, the turn also
 * gets `Write`, `Edit` and `Bash`, and Claude Code's question before each use
 * goes to a tool on the relay (`--permission-prompt-tool`), which shows it in
 * the chat. The `ask` rule is there because Claude Code runs commands it
 * takes for read-only without asking (checked on 2.1.345: `cat` of a file in
 * a working folder ran unasked); with it every command asks. `--restricted`
 * still refuses a file outside the shared folders before anyone is asked.
 * `WebFetch` connects from this computer, and refuses `localhost` by name but
 * not by number (checked on 2.1.345: it opened a connection to `127.0.0.1`).
 * So its question goes to the same tool whether or not the person has turned
 * changes and commands on, and the app allows a public address and refuses
 * one on this computer or its network, without a card. Without that tool
 * (no way to Flexkit) the turn can search the web but not fetch pages.
 *
 * `--bare` is deliberately not used: it ignores the person's subscription
 * sign-in.
 */
export function claudeCodeArgs({
  sessionId,
  resume,
  mcp = null,
  folders = [],
  hasFiles = false,
  model = null,
  effort = null,
}: {
  sessionId: string;
  resume: boolean;
  mcp?: McpAccess | null;
  folders?: string[];
  /** The message has attached files in the folder the turn runs in: Claude Code opens them with Read. */
  hasFiles?: boolean;
  /** The person's pick, as Claude Code names it; null for its own default. */
  model?: string | null;
  effort?: string | null;
}): string[] {
  const actionsUrl = mcp?.actionsUrl ?? null;
  const localUrl = mcp?.localUrl ?? actionsUrl;
  // Pages are fetched only when the app can check each address first.
  const webTools = localUrl === null ? ['WebSearch'] : WEB_TOOLS;
  const note = computerNote(
    folders,
    actionsUrl === null
      ? null
      : // Without the second sentence Claude Code lists a folder with `ls`, and the person is asked about a
        // command for something the reading tools do unasked.
        'You can also change files in the shared folders and run commands, with your own tools for that. To list, search or read files, always use your Read, Glob and Grep tools, which need no approval; never run a command such as ls, cat, find or grep for that.'
  );
  // Claude Code fills in the key from its environment, so it is not among the arguments.
  const server = (url: string): object => ({
    type: 'http',
    url,
    headers: { Authorization: `Bearer \${${RELAY_KEY_ENV}}` },
  });

  return [
    '-p',
    '--output-format',
    'stream-json',
    '--verbose',
    '--include-partial-messages',
    '--restricted',
    '--strict-mcp-config',
    // `--safe-mode` turns off every MCP server, this one included, so with Flexkit's
    // tools the turn relies on `--restricted` and the empty folder it runs in.
    ...(mcp === null
      ? ['--safe-mode']
      : [
          '--mcp-config',
          JSON.stringify({
            mcpServers: {
              [MCP_SERVER_NAME]: server(mcp.url),
              ...(localUrl === null ? {} : { [LOCAL_SERVER_NAME]: server(localUrl) }),
            },
          }),
        ]),
    // Flexkit's tools run without a prompt from Claude Code: reading needs none, and a change is put to the
    // person by the relay, in the chat. A web search runs without one too. Fetching a page is not on this list,
    // so Claude Code asks first, and the app answers by itself from the address (see `local-actions.ts`).
    '--allowedTools',
    ...(mcp === null ? [] : [`mcp__${MCP_SERVER_NAME}`]),
    'WebSearch',
    ...(localUrl === null
      ? ['--permission-prompts', 'none']
      : [
          '--permission-prompts',
          'host',
          '--permission-prompt-tool',
          `mcp__${LOCAL_SERVER_NAME}__${PERMISSION_TOOL}`,
          ...(actionsUrl === null ? [] : ['--settings', JSON.stringify({ permissions: { ask: ['Bash'] } })]),
        ]),
    '--tools',
    [
      // Attached files are in the folder the turn runs in, which Claude Code reads without asking.
      ...(folders.length > 0 ? READING_TOOLS : hasFiles ? ['Read'] : []),
      ...webTools,
      ...(actionsUrl === null ? [] : ACTION_TOOLS),
    ].join(','),
    ...(folders.length === 0 ? [] : ['--add-dir', ...folders]),
    ...(note === null ? [] : ['--append-system-prompt', note]),
    ...(model ? ['--model', model] : []),
    ...(model && effort ? ['--effort', effort] : []),
    ...(resume ? ['--resume', sessionId] : ['--session-id', sessionId]),
  ];
}

/** Claude Code's own tools that only read. */
const READING_TOOLS = ['Read', 'Glob', 'Grep'];
/** Claude Code's own tools that change files or run commands. Each use is put to the person first. */
const ACTION_TOOLS = ['Write', 'Edit', 'Bash'];
/** Claude Code's own tools for the web. */
const WEB_TOOLS = ['WebSearch', 'WebFetch'];

/** A search or a fetched page, for the chat's record of what went to the web. */
function webUse(name: string, input: unknown): ChatChunk[] {
  const args = isRecord(input) ? input : {};

  if (name === 'WebSearch' && typeof args.query === 'string' && args.query) {
    return [{ type: 'web', kind: 'search', text: args.query }];
  }

  return name === 'WebFetch' && typeof args.url === 'string' && args.url
    ? [{ type: 'web', kind: 'page', text: args.url }]
    : [];
}

/** What one of Claude Code's own tools is doing, in words for the chat's status line. */
function activityLabel(name: string, input: unknown, folders: string[]): string {
  const args = isRecord(input) ? input : {};
  const text = (value: unknown): string | null => (typeof value === 'string' && value ? value : null);
  const path = text(args.file_path);
  const pattern = text(args.pattern);

  if (name === 'Read' && path) {
    return `Reading ${shownPath(folders, path)}`;
  }

  if (name === 'Glob' && pattern) {
    return `Looking for files named ${pattern}`;
  }

  if (name === 'Grep' && pattern) {
    return `Searching files for "${pattern}"`;
  }

  if (name === 'WebSearch') {
    return typeof args.query === 'string' && args.query ? `Searching the web for "${args.query}"` : 'Searching the web';
  }

  if (name === 'Bash') {
    return typeof args.command === 'string' && args.command ? `Running ${args.command}` : 'Running a command';
  }

  if ((name === 'Write' || name === 'Edit') && path) {
    return `Writing ${shownPath(folders, path)}`;
  }

  if (name === 'WebFetch') {
    return typeof args.url === 'string' && args.url ? `Reading ${args.url}` : 'Reading a web page';
  }

  return name === 'Read' ? 'Reading a file' : 'Looking through files';
}

const TOOL_PREFIX = `mcp__${MCP_SERVER_NAME}__`;

/** The text of a failed tool result, whichever of its two shapes it has. */
function toolErrorText(content: unknown): string {
  if (typeof content === 'string' && content.trim()) {
    return content;
  }

  if (Array.isArray(content)) {
    const text = content
      .map((item) => (isRecord(item) && typeof item.text === 'string' ? item.text : ''))
      .join(' ')
      .trim();

    if (text) {
      return text;
    }
  }

  return 'The tool call failed.';
}

function isRecord(value: unknown): value is { [key: string]: unknown } {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function resultError(event: { [key: string]: unknown }): string {
  const errors = Array.isArray(event.errors)
    ? event.errors.filter((item): item is string => typeof item === 'string')
    : [];

  if (errors.length > 0) {
    return errors.join(' ');
  }

  return typeof event.result === 'string' && event.result.trim()
    ? event.result
    : 'Claude Code could not finish the reply.';
}

/**
 * Turns Claude Code's `stream-json` lines into chat chunks. Text and thinking
 * blocks become text and reasoning parts; everything else is skipped, and a
 * line that is not JSON is ignored rather than ending the turn.
 */
export function createClaudeCodeTranslator(sessionId: string, folders: string[] = []): TurnTranslator {
  let message = 0;
  let sessionStarted = false;
  let result: { status: 'complete' | 'failed'; error: string | null } | null = null;
  /** Open blocks of the current message, by their index in it. */
  const open = new Map<number, { id: string; kind: 'text' | 'reasoning' }>();
  /** Tool calls whose input is still arriving, by their block's index. */
  const calls = new Map<number, { id: string; name: string; json: string }>();
  /**
   * Searches and pages that have been asked for and not answered yet, by their call's id. One goes in the chat's
   * record when its answer comes, unless the app refused it: then nothing was sent.
   */
  const web = new Map<string, ChatChunk[]>();

  function closeAll(): ChatChunk[] {
    const chunks = [...open.values()].map(({ id, kind }): ChatChunk => ({ type: `${kind}-end`, id }));

    open.clear();
    calls.clear();

    return chunks;
  }

  function streamEvent(event: { [key: string]: unknown }): ChatChunk[] {
    const index = typeof event.index === 'number' ? event.index : -1;

    if (event.type === 'message_start') {
      const closed = closeAll();

      message += 1;

      return closed;
    }

    if (event.type === 'message_stop') {
      return closeAll();
    }

    if (event.type === 'content_block_start' && isRecord(event.content_block)) {
      const { content_block: started } = event;

      if (started.type === 'tool_use' && typeof started.id === 'string' && typeof started.name === 'string') {
        calls.set(index, { id: started.id, name: started.name, json: '' });

        return [];
      }

      const kind = started.type === 'text' ? 'text' : started.type === 'thinking' ? 'reasoning' : null;

      if (!kind) {
        return [];
      }

      const block = { id: `${message.toString()}-${index.toString()}`, kind } as const;

      open.set(index, block);

      return [{ type: `${kind}-start`, id: block.id }];
    }

    const call = calls.get(index);

    if (call) {
      if (
        event.type === 'content_block_delta' &&
        isRecord(event.delta) &&
        typeof event.delta.partial_json === 'string'
      ) {
        call.json += event.delta.partial_json;
      } else if (event.type === 'content_block_stop') {
        calls.delete(index);

        let input: unknown = {};

        try {
          input = call.json ? JSON.parse(call.json) : {};
        } catch {
          // The input is only shown, never run from here.
        }

        web.set(call.id, webUse(call.name, input));

        // Anything that is not one of Flexkit's tools is Claude Code's own.
        return call.name.startsWith(TOOL_PREFIX)
          ? [{ type: 'tool-call', id: call.id, name: call.name.slice(TOOL_PREFIX.length), input }]
          : [{ type: 'activity', id: call.id, label: activityLabel(call.name, input, folders) }];
      }

      return [];
    }

    const block = open.get(index);

    if (!block) {
      return [];
    }

    if (event.type === 'content_block_delta' && isRecord(event.delta)) {
      const delta = block.kind === 'text' ? event.delta.text : event.delta.thinking;

      return typeof delta === 'string' && delta ? [{ type: `${block.kind}-delta`, id: block.id, delta }] : [];
    }

    if (event.type === 'content_block_stop') {
      open.delete(index);

      return [{ type: `${block.kind}-end`, id: block.id }];
    }

    return [];
  }

  return {
    push: (line) => {
      let event: unknown;

      try {
        event = JSON.parse(line);
      } catch {
        return [];
      }

      if (!isRecord(event)) {
        return [];
      }

      if (event.type === 'system' && event.subtype === 'init') {
        sessionStarted = true;

        return [];
      }

      if (event.type === 'result') {
        result =
          event.subtype === 'success' && event.is_error !== true
            ? { status: 'complete', error: null }
            : { status: 'failed', error: resultError(event) };

        return closeAll();
      }

      // A tool's result comes back as a message from the "user".
      if (
        event.type === 'user' &&
        isRecord(event.message) &&
        Array.isArray(event.message.content) &&
        !event.parent_tool_use_id
      ) {
        return event.message.content.flatMap((item): ChatChunk[] => {
          if (!isRecord(item) || item.type !== 'tool_result' || typeof item.tool_use_id !== 'string') {
            return [];
          }

          const error = item.is_error === true ? toolErrorText(item.content) : null;
          const used = web.get(item.tool_use_id) ?? [];

          web.delete(item.tool_use_id);

          return [...(error?.includes(NOT_FETCHED) ? [] : used), { type: 'tool-result', id: item.tool_use_id, error }];
        });
      }

      // Events with a parent belong to a sub-agent's own conversation.
      if (event.type === 'stream_event' && isRecord(event.event) && !event.parent_tool_use_id) {
        return streamEvent(event.event);
      }

      return [];
    },
    end: () => {
      // A call cut short may already have gone out, so it is kept in the record.
      const unanswered = [...web.values()].flat();

      web.clear();

      return [...unanswered, ...closeAll()];
    },
    result: () => result,
    sessionId: () => (sessionStarted ? sessionId : null),
  };
}

export const claudeCodeDriver: AgentDriver = {
  actions: 'permission-prompt',
  reads: ['image', 'pdf'],
  start: (turn) => {
    // Claude Code lets the caller name a new session.
    const sessionId = turn.sessionId ?? randomUUID();
    const files = turn.files ?? [];
    const input =
      files.length === 0
        ? turn
        : {
            ...turn,
            prompt: `${filesNote(files, 'Open each one with your Read tool before you answer.')}\n\n${turn.prompt}`,
          };

    return runTurnProcess({
      input,
      args: claudeCodeArgs({
        sessionId,
        resume: input.sessionId !== null,
        mcp: input.mcp,
        folders: input.folders,
        hasFiles: files.length > 0,
        model: input.model,
        effort: input.effort,
      }),
      translator: createClaudeCodeTranslator(sessionId, input.folders),
      name: 'Claude Code',
    });
  },
};
