/**
 * The models a local agent offers, and how a chat names its choice.
 *
 * A chat's model id is `local-agent/<agent>` for the program's own default,
 * or `local-agent/<agent>/<model>:<effort>` for a model and a reasoning
 * effort the person picked. The model and effort are handed to the program
 * as it takes them (`--model` and `--effort` for Claude Code, the turn's
 * `model` and `effort` for Codex), so both are held to a plain shape here:
 * the id comes from the page.
 */

import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

/** A local chat's model id starts with this, then the agent's id. */
export const LOCAL_MODEL_PREFIX = 'local-agent/';

/** One model an agent offers. Mirrored in the Studio's `apps/ai/local-agents/api.ts`. */
export interface LocalAgentModel {
  /** What the program calls it: `opus`, `gpt-6.3-astra`. */
  id: string;
  name: string;
  /** The reasoning efforts it takes, lowest first; empty when the program has no such setting. */
  efforts: string[];
  defaultEffort: string | null;
}

export interface LocalModelChoice {
  agentId: string;
  /** Null for the program's own default. */
  model: string | null;
  effort: string | null;
}

const MODEL_ID =
  /^local-agent\/([a-z0-9][a-z0-9-]{0,39})(?:\/([A-Za-z0-9][A-Za-z0-9._-]{0,63}))?(?::([a-z0-9][a-z0-9-]{0,23}))?$/;
const MODEL_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const EFFORT_NAME = /^[a-z0-9][a-z0-9-]{0,23}$/;
/** How many models of one agent the picker lists. */
const MODEL_LIMIT = 30;
const NAME_LIMIT = 80;

/**
 * Null for anything that is not a local model id. Neither part can start
 * with a dash or hold a space, so neither can pass as another argument of
 * the program. An effort needs a model: the default takes none.
 */
export function parseLocalModelId(value: unknown): LocalModelChoice | null {
  const match = typeof value === 'string' ? MODEL_ID.exec(value) : null;

  if (!match?.[1] || (match[3] !== undefined && match[2] === undefined)) {
    return null;
  }

  return { agentId: match[1], model: match[2] ?? null, effort: match[3] ?? null };
}

function isRecord(value: unknown): value is { [key: string]: unknown } {
  return typeof value === 'object' && value !== null;
}

function cleanEfforts(values: unknown[]): string[] {
  return [...new Set(values.filter((value): value is string => typeof value === 'string' && EFFORT_NAME.test(value)))];
}

/** Claude Code's short names for its models, as the picker shows them. A version that names others in its help adds them. */
const CLAUDE_ALIASES = ['opus', 'sonnet', 'haiku'];

/**
 * The list for a Claude Code that does not answer the handshake below: its
 * own short names, the ones its help text mentions and the ones every version takes.
 * The efforts are read from the help too; a version without `--effort` has none.
 */
export function claudeModelsFromHelp(help: string): LocalAgentModel[] {
  const modelHelp = /--model <model>([\s\S]*?)(?:\n\s+-{1,2}[a-zA-Z]|$)/.exec(help)?.[1] ?? '';
  const effortHelp = /--effort <level>([\s\S]*?)(?:\n\s+-{1,2}[a-zA-Z]|$)/.exec(help)?.[1] ?? '';
  const named = [...modelHelp.matchAll(/'([a-z][a-z0-9-]{1,30})'/g)].map((match) => match[1] ?? '');
  const efforts = cleanEfforts((/\(([a-z, \n]+)\)/.exec(effortHelp)?.[1] ?? '').split(/[\s,]+/));
  const defaultEffort = efforts.includes('medium') ? 'medium' : (efforts[0] ?? null);

  return [...new Set([...named, ...CLAUDE_ALIASES])]
    .filter((alias) => MODEL_NAME.test(alias))
    .map((alias) => ({
      id: alias,
      name: `${alias.charAt(0).toUpperCase()}${alias.slice(1)}`,
      efforts,
      defaultEffort,
    }));
}

/**
 * The models in what Claude Code answers to its startup handshake: each with
 * the name Claude Code shows for it ("Opus 5.5") and the efforts it takes.
 * Its own "default" entry is left out, since the chat already offers that.
 * Only `models` is read; the answer's account details are never kept.
 */
export function claudeModelsFromHandshake(response: unknown): LocalAgentModel[] {
  const data = isRecord(response) && Array.isArray(response.models) ? response.models : [];
  const models: LocalAgentModel[] = [];

  for (const entry of data) {
    if (!isRecord(entry) || typeof entry.value !== 'string' || entry.value === 'default') {
      continue;
    }

    const { value } = entry;

    if (!MODEL_NAME.test(value) || models.some((model) => model.id === value)) {
      continue;
    }

    const efforts = cleanEfforts(Array.isArray(entry.supportedEffortLevels) ? entry.supportedEffortLevels : []);

    models.push({
      id: value,
      name: (typeof entry.displayName === 'string' && entry.displayName.trim()
        ? entry.displayName.trim()
        : value
      ).slice(0, NAME_LIMIT),
      efforts,
      defaultEffort: efforts.includes('medium') ? 'medium' : (efforts[0] ?? null),
    });
  }

  return models.slice(0, MODEL_LIMIT);
}

const CLAUDE_LIST_TIMEOUT_MS = 15_000;
const HANDSHAKE_ID = 'flexkit-models';

/**
 * Asks the person's Claude Code which models it offers, with the handshake
 * its own SDK starts every session with. No message is sent, so nothing is
 * asked of a model and nothing counts against the person's plan. Empty when
 * Claude Code does not answer (an older version); the caller then falls back
 * to the short names in its help.
 */
export function listClaudeModels({
  path,
  env,
  cwd,
}: {
  path: string;
  env: NodeJS.ProcessEnv;
  cwd: string;
}): Promise<LocalAgentModel[]> {
  return new Promise((resolve) => {
    let settled = false;
    const child = spawn(
      path,
      [
        '-p',
        '--input-format',
        'stream-json',
        '--output-format',
        'stream-json',
        '--verbose',
        '--safe-mode',
        '--restricted',
        '--no-session-persistence',
      ],
      { cwd, env, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true }
    );
    const finish = (models: LocalAgentModel[]): void => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        child.kill();
        resolve(models);
      }
    };
    const timer = setTimeout(() => finish([]), CLAUDE_LIST_TIMEOUT_MS);

    child.on('error', () => finish([]));
    child.on('exit', () => finish([]));
    child.stdin.on('error', () => finish([]));
    createInterface({ input: child.stdout }).on('line', (line) => {
      let message: unknown;

      try {
        message = JSON.parse(line);
      } catch {
        return;
      }

      const response = isRecord(message) && message.type === 'control_response' ? message.response : null;

      if (isRecord(response) && response.request_id === HANDSHAKE_ID) {
        finish(response.subtype === 'success' ? claudeModelsFromHandshake(response.response) : []);
      }
    });
    child.stdin.write(
      `${JSON.stringify({ type: 'control_request', request_id: HANDSHAKE_ID, request: { subtype: 'initialize' } })}\n`
    );
  });
}

/** The models in what Codex's app server answers to `model/list`. */
export function codexModelsFromList(result: unknown): LocalAgentModel[] {
  const data = isRecord(result) && Array.isArray(result.data) ? result.data : [];
  const models: LocalAgentModel[] = [];

  for (const entry of data) {
    if (!isRecord(entry) || entry.hidden === true) {
      continue;
    }

    const id = typeof entry.model === 'string' ? entry.model : entry.id;

    if (typeof id !== 'string' || !MODEL_NAME.test(id)) {
      continue;
    }

    const efforts = cleanEfforts(
      (Array.isArray(entry.supportedReasoningEfforts) ? entry.supportedReasoningEfforts : []).map((option: unknown) =>
        isRecord(option) ? option.reasoningEffort : null
      )
    );
    const preferred = entry.defaultReasoningEffort;

    models.push({
      id,
      name: (typeof entry.displayName === 'string' && entry.displayName.trim() ? entry.displayName.trim() : id).slice(
        0,
        NAME_LIMIT
      ),
      efforts,
      defaultEffort: typeof preferred === 'string' && efforts.includes(preferred) ? preferred : (efforts[0] ?? null),
    });
  }

  return models.slice(0, MODEL_LIMIT);
}

const CODEX_LIST_TIMEOUT_MS = 15_000;

/**
 * Asks the person's Codex which models it offers, through its app server:
 * `initialize`, then `model/list`, and nothing else. Empty when Codex does
 * not answer; the chat then offers its default only.
 */
export function listCodexModels({
  path,
  env,
  clientInfo,
}: {
  path: string;
  env: NodeJS.ProcessEnv;
  clientInfo: { name: string; title: string; version: string };
}): Promise<LocalAgentModel[]> {
  return new Promise((resolve) => {
    let settled = false;
    const child = spawn(path, ['app-server'], { env, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    const finish = (models: LocalAgentModel[]): void => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        child.kill();
        resolve(models);
      }
    };
    const timer = setTimeout(() => finish([]), CODEX_LIST_TIMEOUT_MS);
    const write = (message: object): void => {
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
    };

    child.on('error', () => finish([]));
    child.on('exit', () => finish([]));
    child.stdin.on('error', () => finish([]));
    createInterface({ input: child.stdout }).on('line', (line) => {
      let message: unknown;

      try {
        message = JSON.parse(line);
      } catch {
        return;
      }

      if (!isRecord(message)) {
        return;
      }

      if (message.id === 1) {
        if (message.error !== undefined) {
          finish([]);

          return;
        }

        write({ method: 'initialized' });
        write({ id: 2, method: 'model/list', params: {} });
      } else if (message.id === 2) {
        finish(codexModelsFromList(message.result));
      }
    });
    write({ id: 1, method: 'initialize', params: { clientInfo } });
  });
}
