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

import { APPROVAL_WAIT_SECONDS, computerNote, MCP_SERVER_NAME, RELAY_KEY_ENV, runTurnProcess } from './driver.ts';
import type { AgentDriver, ChatChunk, McpAccess, TurnTranslator } from './driver.ts';
import { LOCAL_SERVER_NAME } from './local-actions.ts';

/**
 * Features that give Codex something to act with or load the person's own
 * additions. All are off for now: a local agent starts with no tools (checked
 * on 0.163.0, where `--ignore-user-config` alone still connected the MCP
 * servers of the person's apps).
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

/**
 * The arguments of a turn; the prompt is read from standard input (`-`).
 *
 * `--ignore-user-config` and `--ignore-rules` leave the person's config and
 * rules out; sign-in still comes from their own Codex home. The sandbox is
 * read-only as a second guard behind the tools being off.
 *
 * Every turn has Codex's own web search on (`web_search="live"`), which
 * also opens pages. It runs at Codex's provider, not on this computer, and
 * needs no approval. Commands still have no network.
 *
 * When the person lets agents change files and run commands, Codex gets a
 * second MCP server on the relay with `write_file` and `run_command`. Its own
 * sandbox stays as it is: the app carries those out after the person
 * approves, see `local-actions.ts`.
 *
 * With folders to read, Codex gets its shell, which is how it reads files,
 * under a permission profile instead of the read-only sandbox: that sandbox
 * blocks writing but lets commands read the whole disk. The profile lets
 * commands read the picked folders, the empty folder the turn runs in, and
 * what a command needs of the system. Checked on 0.163.0: the home folder
 * and a link out of a picked folder are refused, writing and the network
 * stay blocked, and system and temporary files stay readable.
 * `project_doc_max_bytes=0` keeps an AGENTS.md from being taken as
 * instructions, and Codex is told about the folders in its developer
 * instructions.
 */
export function codexArgs({
  sessionId,
  mcp = null,
  folders = [],
}: {
  sessionId: string | null;
  mcp?: McpAccess | null;
  folders?: string[];
}): string[] {
  const note = computerNote(
    folders,
    mcp?.actionsUrl
      ? `Your own shell cannot change anything. To run a command that changes something, use the ${LOCAL_SERVER_NAME} tool run_command; to create or replace a file in a shared folder, use the ${LOCAL_SERVER_NAME} tool write_file.`
      : null
  );

  return [
    'exec',
    ...(sessionId === null ? [] : ['resume']),
    '--json',
    '--ignore-user-config',
    '--ignore-rules',
    '--skip-git-repo-check',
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
                // A tool that changes things would be refused here, where Codex has nobody to ask. The relay puts
                // the change to the person in the chat instead, and the call waits for their answer.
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
                // As with a change to records: the relay asks the person, so Codex must not refuse for want of one.
                '-c',
                `mcp_servers.${LOCAL_SERVER_NAME}.default_tools_approval_mode="approve"`,
                '-c',
                `mcp_servers.${LOCAL_SERVER_NAME}.tool_timeout_sec=${APPROVAL_WAIT_SECONDS.toString()}`,
              ]
            : []),
        ]),
    ...(note === null ? [] : ['-c', `developer_instructions=${JSON.stringify(note)}`]),
    ...DISABLED_FEATURES.filter((feature) => folders.length === 0 || feature !== SHELL_FEATURE).flatMap((feature) => [
      '--disable',
      feature,
    ]),
    ...(sessionId === null ? [] : [sessionId]),
    '-',
  ];
}

/** The name of the permission profile a turn with folders runs under. */
const READ_PROFILE = 'flexkit_read';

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
    if (typeof item.id !== 'string' || typeof item.tool !== 'string') {
      return [];
    }

    // A file or a command the app handles after the person approves: the question in the chat says what it is.
    if (item.server === LOCAL_SERVER_NAME) {
      const chunks: ChatChunk[] = [];
      const args = isRecord(item.arguments) ? item.arguments : {};
      const detail = item.tool === 'run_command' ? args.command : args.path;

      if (!calls.has(item.id)) {
        calls.add(item.id);
        chunks.push({
          type: 'activity',
          id: item.id,
          label:
            `${item.tool === 'run_command' ? 'Running' : 'Writing'} ${typeof detail === 'string' ? detail : ''}`.trim(),
        });
      }

      if (finished) {
        chunks.push({ type: 'tool-result', id: item.id, error: null });
      }

      return chunks;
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

  /** A command Codex ran itself, when it starts and when it ends. */
  function command(item: { [key: string]: unknown }, finished: boolean): ChatChunk[] {
    if (typeof item.id !== 'string' || typeof item.command !== 'string') {
      return [];
    }

    const chunks: ChatChunk[] = [];

    if (!calls.has(item.id)) {
      calls.add(item.id);
      chunks.push({ type: 'activity', id: item.id, label: `Running ${shownCommand(item.command)}` });
    }

    if (finished) {
      // How a command ended is for Codex to read, not a failure of the turn.
      chunks.push({ type: 'tool-result', id: item.id, error: null });
    }

    return chunks;
  }

  /**
   * A web search or an opened page. Codex says what it was only when it is
   * done, so the record of it is made then.
   */
  function webSearch(item: { [key: string]: unknown }, finished: boolean): ChatChunk[] {
    if (typeof item.id !== 'string') {
      return [];
    }

    const chunks: ChatChunk[] = [];

    if (!calls.has(item.id)) {
      calls.add(item.id);
      chunks.push({ type: 'activity', id: item.id, label: 'Using the web' });
    }

    if (finished) {
      const action = isRecord(item.action) ? item.action : {};
      const text = (value: unknown): string | null => (typeof value === 'string' && value ? value : null);
      const url = text(action.url);
      const query = text(action.query) ?? text(item.query);

      if (url) {
        chunks.push({ type: 'web', kind: 'page', text: url });
      } else if (query) {
        chunks.push({ type: 'web', kind: 'search', text: query });
      }

      chunks.push({ type: 'tool-result', id: item.id, error: null });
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
      } else if (
        (event.type === 'item.started' || event.type === 'item.completed') &&
        isRecord(event.item) &&
        event.item.type === 'command_execution'
      ) {
        return command(event.item, event.type === 'item.completed');
      } else if (
        (event.type === 'item.started' || event.type === 'item.completed') &&
        isRecord(event.item) &&
        event.item.type === 'web_search'
      ) {
        return webSearch(event.item, event.type === 'item.completed');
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
  actions: 'tools',
  start: (input) =>
    runTurnProcess({
      input,
      args: codexArgs(input),
      translator: createCodexTranslator(),
      name: 'Codex',
    }),
};
