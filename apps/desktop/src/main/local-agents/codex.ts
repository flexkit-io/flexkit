/**
 * The Codex driver: one `codex exec --json` process per turn, printing its
 * events as lines of JSON.
 *
 * Codex names the session itself and reports it in its first event; later
 * turns continue it with `codex exec resume`. Codex keeps the conversation in
 * its own session store; the app never reads it.
 *
 * `codex exec` prints each message whole when it is finished, so a reply
 * arrives in pieces the size of a message rather than word by word.
 */

import { APPROVAL_WAIT_SECONDS, MCP_SERVER_NAME, RELAY_KEY_ENV, runTurnProcess } from './driver.ts';
import type { AgentDriver, ChatChunk, McpAccess, TurnTranslator } from './driver.ts';

/**
 * Features that give Codex something to act with or load the person's own
 * additions. All are off for now: a local agent starts with no tools (checked
 * on 0.163.0, where `--ignore-user-config` alone still connected the MCP
 * servers of the person's apps).
 */
const DISABLED_FEATURES = [
  'apps',
  'plugins',
  'remote_plugin',
  'hooks',
  'shell_tool',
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

/**
 * The arguments of a turn; the prompt is read from standard input (`-`).
 *
 * `--ignore-user-config` and `--ignore-rules` leave the person's config and
 * rules out; sign-in still comes from their own Codex home. The sandbox is
 * read-only as a second guard behind the tools being off.
 */
export function codexArgs({ sessionId, mcp = null }: { sessionId: string | null; mcp?: McpAccess | null }): string[] {
  return [
    'exec',
    ...(sessionId === null ? [] : ['resume']),
    '--json',
    '--ignore-user-config',
    '--ignore-rules',
    '--skip-git-repo-check',
    '-c',
    'sandbox_mode="read-only"',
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
                // A tool that changes things would be refused here, where Codex has nobody to ask. The relay puts
                // the change to the person in the chat instead, and the call waits for their answer.
                '-c',
                `mcp_servers.${MCP_SERVER_NAME}.default_tools_approval_mode="approve"`,
                '-c',
                `mcp_servers.${MCP_SERVER_NAME}.tool_timeout_sec=${APPROVAL_WAIT_SECONDS.toString()}`,
              ]
            : []),
        ]),
    ...DISABLED_FEATURES.flatMap((feature) => ['--disable', feature]),
    ...(sessionId === null ? [] : [sessionId]),
    '-',
  ];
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

/**
 * Turns Codex's JSON events into chat chunks. Finished messages become text
 * parts and reasoning summaries reasoning parts; everything else is skipped,
 * and a line that is not JSON is ignored rather than ending the turn.
 */
export function createCodexTranslator(): TurnTranslator {
  let sessionId: string | null = null;
  let parts = 0;
  let error: string | null = null;
  let result: { status: 'complete' | 'failed'; error: string | null } | null = null;
  /** Tool calls already reported as started. */
  const calls = new Set<string>();

  /** A call to one of Flexkit's tools, when it starts and when it ends. */
  function toolCall(item: { [key: string]: unknown }, finished: boolean): ChatChunk[] {
    if (typeof item.id !== 'string' || typeof item.tool !== 'string' || item.server !== MCP_SERVER_NAME) {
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

      if (event.type === 'thread.started' && typeof event.thread_id === 'string') {
        sessionId = event.thread_id;
      } else if (event.type === 'turn.completed') {
        result = { status: 'complete', error: null };
      } else if (event.type === 'turn.failed') {
        result = { status: 'failed', error: messageOf(event.error) ?? error ?? 'Codex could not finish the reply.' };
      } else if (event.type === 'error') {
        // Codex also reports retries this way; only a failed turn makes it the outcome.
        error = messageOf(event.message) ?? error;
      } else if (
        (event.type === 'item.started' || event.type === 'item.completed') &&
        isRecord(event.item) &&
        event.item.type === 'mcp_tool_call'
      ) {
        return toolCall(event.item, event.type === 'item.completed');
      } else if (event.type === 'item.completed' && isRecord(event.item) && typeof event.item.text === 'string') {
        const kind =
          event.item.type === 'agent_message' ? 'text' : event.item.type === 'reasoning' ? 'reasoning' : null;

        if (kind && event.item.text) {
          parts += 1;

          const id = `${kind}-${parts.toString()}`;
          const chunks: ChatChunk[] = [
            { type: `${kind}-start`, id },
            { type: `${kind}-delta`, id, delta: event.item.text },
            { type: `${kind}-end`, id },
          ];

          return chunks;
        }
      }

      return [];
    },
    end: () => [],
    result: () => result,
    sessionId: () => sessionId,
  };
}

export const codexDriver: AgentDriver = {
  start: (input) =>
    runTurnProcess({ input, args: codexArgs(input), translator: createCodexTranslator(), name: 'Codex' }),
};
