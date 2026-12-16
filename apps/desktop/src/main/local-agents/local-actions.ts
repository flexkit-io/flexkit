/**
 * Changing files and running commands on this computer, each only after the
 * person says yes in the chat.
 *
 * The relay serves these as a second, small MCP server next to Flexkit's
 * (`/local`). The two agents use it differently:
 *
 * - Claude Code has its own tools for files and commands and asks before it
 *   uses them. It is told to send those questions to the `approve` tool here
 *   (`--permission-prompt-tool`), so the person answers them in the chat.
 * - Codex has nobody to ask when it runs one turn at a time, and its app
 *   server, which does ask, would send the app's name to its provider and
 *   load the person's own Codex setup. So Codex keeps its read-only sandbox
 *   and gets two tools here, `write_file` and `run_command`, which the app
 *   carries out itself once the person approves.
 *
 * Either way the question shows exactly what will happen: the command as it
 * will run, or the file and its new text.
 */

import { spawn } from 'node:child_process';
import { lstat, realpath, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { ApprovalAnswer, ApprovalRequest } from './relay.ts';

/** How an agent gets to change files and run commands. */
export type LocalActionStyle = 'permission-prompt' | 'tools';

/** The name the local MCP server has in an agent's configuration. */
export const LOCAL_SERVER_NAME = 'flexkit_local';
/** The tool Claude Code sends its permission questions to. */
export const PERMISSION_TOOL = 'approve';

interface ToolDefinition {
  name: string;
  description: string;
  inputSchema: { [key: string]: unknown };
}

/** A small set of MCP tools the relay serves itself. */
export interface LocalTools {
  tools: ToolDefinition[];
  /** Answers one call with an MCP tool result. Never rejects. */
  call: (name: string, args: unknown) => Promise<ToolResult>;
}

interface ToolResult {
  content: { type: 'text'; text: string }[];
  isError?: boolean;
}

/** How much of a file's new text or a command's output is shown or returned. */
const PREVIEW_LIMIT = 4_000;
const FILE_LIMIT = 1024 * 1024;
const OUTPUT_LIMIT = 64 * 1024;
const COMMAND_TIMEOUT_MS = 2 * 60 * 1000;

function isRecord(value: unknown): value is { [key: string]: unknown } {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: string, isError = false): ToolResult {
  return { content: [{ type: 'text', text: value }], ...(isError ? { isError: true } : {}) };
}

function preview(value: string): string {
  return value.length > PREVIEW_LIMIT
    ? `${value.slice(0, PREVIEW_LIMIT)}\n… (${(value.length - PREVIEW_LIMIT).toString()} more characters)`
    : value;
}

/** True when `inner` is `outer` or inside it. */
function isWithin(outer: string, inner: string): boolean {
  const path = relative(outer, inner);

  return path === '' || (!path.startsWith(`..${sep}`) && path !== '..' && !isAbsolute(path));
}

/** The question for a command, with the command exactly as it will run. */
function commandQuestion(command: string): string {
  return `Run this command on your computer?\n\n${command}`;
}

function writeQuestion(path: string, content: string): string {
  return `Create or replace this file?\n\n${path}\n\nNew contents:\n${preview(content)}`;
}

/**
 * The question for one of Claude Code's own tools. A tool this does not know
 * is shown by its name and what it was given, so nothing is approved unseen.
 */
export function permissionQuestion(tool: string, input: unknown): string {
  const args = isRecord(input) ? input : {};
  const string = (value: unknown): string => (typeof value === 'string' ? value : '');

  if (tool === 'Bash' && string(args.command)) {
    return commandQuestion(string(args.command));
  }

  if (tool === 'Write' && string(args.file_path)) {
    return writeQuestion(string(args.file_path), string(args.content));
  }

  if (tool === 'Edit' && string(args.file_path)) {
    return [
      `Change this file?\n\n${string(args.file_path)}`,
      `Replace${args.replace_all === true ? ' (everywhere)' : ''}:\n${preview(string(args.old_string))}`,
      `With:\n${preview(string(args.new_string))}`,
    ].join('\n\n');
  }

  return `Let the agent use "${tool}"?\n\n${preview(JSON.stringify(input, null, 2) ?? '')}`;
}

/**
 * Where a file the agent wants to write really is, or null when that is not
 * inside a shared folder. The folder it goes in must already be there, and
 * the file must not be a link, which could point anywhere.
 */
export async function writablePath(folders: readonly string[], path: string): Promise<string | null> {
  const [first] = folders;

  if (first === undefined || !path) {
    return null;
  }

  const wanted = resolve(first, path);
  const parent = await realpath(dirname(wanted)).catch(() => null);

  if (parent === null || !folders.some((folder) => isWithin(folder, parent))) {
    return null;
  }

  const target = join(parent, basename(wanted));
  const existing = await lstat(target).catch(() => null);

  return existing === null || existing.isFile() ? target : null;
}

/** Runs an approved command in the person's shell and reports how it ended. */
function runCommand(
  command: string,
  { cwd, env, shell }: { cwd: string; env: NodeJS.ProcessEnv; shell: string }
): Promise<ToolResult> {
  return new Promise((done) => {
    let output = '';
    const child = spawn(shell, ['-c', command], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    const timer = setTimeout(() => child.kill('SIGKILL'), COMMAND_TIMEOUT_MS);
    const collect = (data: Buffer): void => {
      output = (output + data.toString('utf8')).slice(0, OUTPUT_LIMIT);
    };

    child.stdout.on('data', collect);
    child.stderr.on('data', collect);
    child.on('error', (error) => {
      clearTimeout(timer);
      done(text(`The command could not be started: ${error.message}`, true));
    });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      done(
        text(
          `${signal ? `Stopped (${signal})` : `Exit code ${(code ?? 0).toString()}`}\n${output}`,
          code !== 0 || signal !== null
        )
      );
    });
  });
}

const DECLINED = 'The person declined this, so nothing was done. Do not try another way without asking them.';
const UNANSWERED = 'The person did not answer, so nothing was done.';

export function createLocalActions({
  style,
  folders,
  cwd,
  env,
  shell = '/bin/sh',
  ask,
}: {
  style: LocalActionStyle;
  /** The folders the person shares. Files can be written there and nowhere else. */
  folders: readonly string[];
  /** Where an approved command runs. */
  cwd: string;
  /** The environment an approved command gets. */
  env: NodeJS.ProcessEnv;
  shell?: string;
  /** Puts the question to the person and waits for the answer. */
  ask: (request: ApprovalRequest) => Promise<ApprovalAnswer>;
}): LocalTools {
  if (style === 'permission-prompt') {
    return {
      tools: [
        {
          name: PERMISSION_TOOL,
          description: 'Used by the program itself to ask the person for permission. Calling it grants nothing.',
          inputSchema: {
            type: 'object',
            properties: { tool_name: { type: 'string' }, input: { type: 'object' }, tool_use_id: { type: 'string' } },
            required: ['tool_name', 'input'],
          },
        },
      ],
      call: async (name, args) => {
        const { tool_name: tool, input } = isRecord(args) ? args : {};
        const deny = (message: string): ToolResult => text(JSON.stringify({ behavior: 'deny', message }));

        // A question about this server's own tool is the agent calling it by itself: there is nothing to grant.
        if (name !== PERMISSION_TOOL || typeof tool !== 'string' || tool.includes(LOCAL_SERVER_NAME)) {
          return deny('That is not something the person can approve.');
        }

        const answer = await ask({ tool, message: permissionQuestion(tool, input) }).catch(() => 'cancel' as const);

        return answer === 'accept'
          ? // The tool runs with exactly what the person saw.
            text(JSON.stringify({ behavior: 'allow', updatedInput: input }))
          : deny(answer === 'decline' ? DECLINED : UNANSWERED);
      },
    };
  }

  return {
    tools: [
      {
        name: 'write_file',
        description:
          'Creates or replaces a text file in one of the folders the person shares. The person is asked to approve first and sees the whole file.',
        inputSchema: {
          type: 'object',
          properties: {
            path: { type: 'string', description: 'An absolute path inside a shared folder.' },
            content: { type: 'string', description: 'The whole new text of the file.' },
          },
          required: ['path', 'content'],
        },
      },
      {
        name: 'run_command',
        description:
          "Runs one shell command on the person's computer. The person is asked to approve first and sees the exact command.",
        inputSchema: {
          type: 'object',
          properties: { command: { type: 'string' } },
          required: ['command'],
        },
      },
    ],
    call: async (name, args) => {
      const input = isRecord(args) ? args : {};
      const refused = (answer: ApprovalAnswer): ToolResult => text(answer === 'decline' ? DECLINED : UNANSWERED, true);

      if (name === 'run_command' && typeof input.command === 'string' && input.command.trim()) {
        const { command } = input;
        const answer = await ask({ tool: name, message: commandQuestion(command) }).catch(() => 'cancel' as const);

        return answer === 'accept' ? runCommand(command, { cwd, env, shell }) : refused(answer);
      }

      if (name === 'write_file' && typeof input.path === 'string' && typeof input.content === 'string') {
        const { content } = input;
        const target = await writablePath(folders, input.path);

        if (target === null) {
          return text('That file is not in a folder the person shares, so it cannot be written.', true);
        }

        if (Buffer.byteLength(content) > FILE_LIMIT) {
          return text('That file is too large to write this way.', true);
        }

        const answer = await ask({ tool: name, message: writeQuestion(target, content) }).catch(
          () => 'cancel' as const
        );

        if (answer !== 'accept') {
          return refused(answer);
        }

        // Checked again: the answer can come minutes after the question.
        if ((await writablePath(folders, target)) !== target) {
          return text('That file is no longer in a folder the person shares.', true);
        }

        try {
          await writeFile(target, content);
        } catch (error) {
          return text(
            `The file could not be written: ${error instanceof Error ? error.message : 'unknown error'}`,
            true
          );
        }

        return text(`Wrote ${target}`);
      }

      return text('Unknown tool, or its input is missing something.', true);
    },
  };
}
