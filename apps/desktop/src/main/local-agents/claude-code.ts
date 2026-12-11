/**
 * The Claude Code driver: one `claude -p` process per turn, printing its
 * events as lines of JSON.
 *
 * The first turn names the session (`--session-id`), later turns continue it
 * (`--resume`). Claude Code keeps the conversation in its own session store;
 * the app never reads it.
 */

import { randomUUID } from 'node:crypto';
import { runTurnProcess } from './driver.ts';
import type { AgentDriver, ChatChunk, TurnTranslator } from './driver.ts';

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
export function claudeCodeArgs({ sessionId, resume }: { sessionId: string; resume: boolean }): string[] {
  return [
    '-p',
    '--output-format',
    'stream-json',
    '--verbose',
    '--include-partial-messages',
    '--safe-mode',
    '--restricted',
    '--strict-mcp-config',
    '--tools',
    '',
    ...(resume ? ['--resume', sessionId] : ['--session-id', sessionId]),
  ];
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

  function closeAll(): ChatChunk[] {
    const chunks = [...open.values()].map(({ id, kind }): ChatChunk => ({ type: `${kind}-end`, id }));

    open.clear();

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
      const kind =
        event.content_block.type === 'text' ? 'text' : event.content_block.type === 'thinking' ? 'reasoning' : null;

      if (!kind) {
        return [];
      }

      const block = { id: `${message.toString()}-${index.toString()}`, kind } as const;

      open.set(index, block);

      return [{ type: `${kind}-start`, id: block.id }];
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
      args: claudeCodeArgs({ sessionId, resume: input.sessionId !== null }),
      translator: createClaudeCodeTranslator(sessionId),
      name: 'Claude Code',
    });
  },
};
