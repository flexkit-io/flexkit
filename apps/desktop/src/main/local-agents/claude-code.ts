/**
 * The Claude Code driver: one `claude -p` process per turn, printing its
 * events as lines of JSON.
 *
 * The first turn names the session (`--session-id`), later turns continue it
 * (`--resume`). Claude Code keeps the conversation in its own session store;
 * the app never reads it.
 */

import { randomUUID } from 'node:crypto';
import { MCP_SERVER_NAME, RELAY_KEY_ENV, runTurnProcess } from './driver.ts';
import type { AgentDriver, ChatChunk, McpAccess, TurnTranslator } from './driver.ts';

/**
 * The arguments of a turn.
 *
 * `--safe-mode` and `--restricted` together leave the person's own setup out
 * of it: no CLAUDE.md, skills, plugins, hooks or settings files (checked on
 * 2.1.345: either one alone still loads some of them). `--strict-mcp-config`
 * with no config means no MCP servers, and `--tools ""` no built-in tools.
 * `--bare` is deliberately not used: it ignores the person's subscription
 * sign-in.
 */
export function claudeCodeArgs({
  sessionId,
  resume,
  mcp = null,
}: {
  sessionId: string;
  resume: boolean;
  mcp?: McpAccess | null;
}): string[] {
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
          // Claude Code fills in the key from its environment, so it is not among the arguments.
          JSON.stringify({
            mcpServers: {
              [MCP_SERVER_NAME]: {
                type: 'http',
                url: mcp.url,
                headers: { Authorization: `Bearer \${${RELAY_KEY_ENV}}` },
              },
            },
          }),
          // Flexkit's tools run without a prompt from Claude Code: reading needs none, and a change is put to the
          // person by the relay, in the chat.
          '--allowedTools',
          `mcp__${MCP_SERVER_NAME}`,
        ]),
    '--tools',
    '',
    ...(resume ? ['--resume', sessionId] : ['--session-id', sessionId]),
  ];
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
export function createClaudeCodeTranslator(sessionId: string): TurnTranslator {
  let message = 0;
  let sessionStarted = false;
  let result: { status: 'complete' | 'failed'; error: string | null } | null = null;
  /** Open blocks of the current message, by their index in it. */
  const open = new Map<number, { id: string; kind: 'text' | 'reasoning' }>();
  /** Tool calls whose input is still arriving, by their block's index. */
  const calls = new Map<number, { id: string; name: string; json: string }>();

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

        const name = call.name.startsWith(TOOL_PREFIX) ? call.name.slice(TOOL_PREFIX.length) : call.name;

        return [{ type: 'tool-call', id: call.id, name, input }];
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
        return event.message.content.flatMap((item): ChatChunk[] =>
          isRecord(item) && item.type === 'tool_result' && typeof item.tool_use_id === 'string'
            ? [
                {
                  type: 'tool-result',
                  id: item.tool_use_id,
                  error: item.is_error === true ? toolErrorText(item.content) : null,
                },
              ]
            : []
        );
      }

      // Events with a parent belong to a sub-agent's own conversation.
      if (event.type === 'stream_event' && isRecord(event.event) && !event.parent_tool_use_id) {
        return streamEvent(event.event);
      }

      return [];
    },
    end: closeAll,
    result: () => result,
    sessionId: () => (sessionStarted ? sessionId : null),
  };
}

export const claudeCodeDriver: AgentDriver = {
  start: (input) => {
    // Claude Code lets the caller name a new session.
    const sessionId = input.sessionId ?? randomUUID();

    return runTurnProcess({
      input,
      args: claudeCodeArgs({ sessionId, resume: input.sessionId !== null, mcp: input.mcp }),
      translator: createClaudeCodeTranslator(sessionId),
      name: 'Claude Code',
    });
  },
};
