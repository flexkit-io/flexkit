import { getDesktop } from '../../../core/desktop';
import { getResponseErrorMessage } from '../response-error';
import type { AutomationModel } from '../types';

/**
 * A coding agent on this computer, as the desktop app reports it (its
 * `LocalAgentStatus`). The app only runs programs the person installed and
 * signed in to themselves.
 */
export interface LocalAgent {
  id: string;
  name: string;
  /** Turned on in settings; only then is it offered in chats. */
  enabled: boolean;
  installed: boolean;
  version: string | null;
  signedIn: boolean;
  path: string | null;
  /** The app can run chats with it. Absent from apps that predate local chats. */
  chat?: boolean;
  /** The person picked the program's location themselves. */
  customPath: boolean;
  signInCommand: string;
  /**
   * The program's sign-in is open in the person's browser. Absent in older
   * desktop apps, which cannot start one: the person runs `signInCommand`.
   */
  signingIn?: boolean;
  /** The last sign-in started from the app ended without the person being signed in. */
  signInFailed?: boolean;
  /** Why signing in here is apart from the person's own sign-in, when it is. Absent in older desktop apps. */
  signInNote?: string;
  /** A later version than the installed one, when there is one. */
  newVersion?: string;
  /** The newest version is still being looked up. Absent in older desktop apps. */
  checkingForUpdate?: boolean;
  /** The program's own update is running. Absent in older desktop apps, which cannot start one. */
  updating?: boolean;
  /** The last update started from the app did not bring the new version, or left the program unable to start. */
  updateFailed?: boolean;
  /** The update as a command, for the person to run in a terminal. */
  updateCommand?: string;
  installUrl: string;
  /**
   * The models the person can pick for a chat besides the program's own
   * default, as the program itself lists them. Absent in older desktop apps.
   */
  models?: LocalAgentModel[];
}

/** One model of a local agent, named as its program names it. */
export interface LocalAgentModel {
  id: string;
  name: string;
  /** Reasoning efforts it takes, lowest first; empty when it has no such setting. */
  efforts: string[];
  defaultEffort: string | null;
}

export interface LocalAgentsResponse {
  agents: LocalAgent[];
}

/** Local agents exist only in a desktop app that serves their routes; everywhere else this is false. */
export function hasLocalAgents(): boolean {
  return getDesktop()?.localAgents !== undefined;
}

/** A local chat's model id is this prefix and the agent's id. */
const LOCAL_MODEL_PREFIX = 'local-agent/';

/** Local chats live in the desktop app, not on the platform; their ids say so. */
export function isLocalChatId(chatId: string): boolean {
  return chatId.startsWith('local-');
}

export function isLocalModelId(modelId: string | null | undefined): boolean {
  return modelId?.startsWith(LOCAL_MODEL_PREFIX) === true;
}

/** Where the chat API for this chat is: the desktop app for a local chat, the platform otherwise. */
/** The agent's part of a local model id: `local-agent/codex` of `local-agent/codex/gpt-6.3-astra:high`. */
export function localAgentOfModelId(modelId: string): string {
  return modelId.split(/[/:]/).slice(0, 2).join('/');
}

/** The picker entries of one agent: its own default and its models. */
export function isModelOfLocalAgent(model: AutomationModel, agentModelId: string): boolean {
  return localAgentOfModelId(model.id) === agentModelId;
}

export function agentChatsBasePath(projectId: string, local: boolean): string {
  return `/api/flexkit/${projectId}/${local ? 'local-agent' : 'agent'}/chats`;
}

/**
 * The agents the person turned on, as entries of the chat's model picker:
 * each agent with its program's own default, then each of its models, whose
 * effort is picked like a cloud model's. A chosen model's id is
 * `local-agent/<agent>/<model>:<effort>`.
 */
export function getLocalAgentModels(agents: LocalAgent[] | undefined): AutomationModel[] {
  return (agents ?? [])
    .filter((agent) => agent.enabled && agent.installed && agent.chat === true)
    .flatMap((agent) => {
      const base = `${LOCAL_MODEL_PREFIX}${agent.id}`;
      const own: AutomationModel = {
        deprecated: false,
        effort: null,
        efforts: [],
        group: agent.name,
        id: base,
        kind: 'model',
        name: `${agent.name} (this computer)`,
        shortName: `${agent.name}'s default`,
      };

      return [
        own,
        ...(agent.models ?? []).map((model): AutomationModel => {
          const gatewayModelId = `${base}/${model.id}`;

          return {
            defaultEffort: model.defaultEffort,
            deprecated: false,
            effort: null,
            efforts: model.efforts,
            gatewayModelId,
            group: own.group,
            id: model.defaultEffort ? `${gatewayModelId}:${model.defaultEffort}` : gatewayModelId,
            kind: 'model',
            name: `${agent.name} · ${model.name}`,
            shortName: model.name,
          };
        }),
      ];
    });
}

export function localAgentPaths(projectId: string): {
  agent: (_id: string) => string;
  agentPath: (_id: string) => string;
  /** Absent from desktop apps that cannot start a sign-in. */
  agentSignIn: (_id: string) => string;
  /** Absent from desktop apps that cannot start an update. */
  agentUpdate: (_id: string) => string;
  agents: (_fresh?: boolean) => string;
  /** The project's chats on this computer. Absent from desktop apps that predate the list. */
  chats: () => string;
  folders: () => string;
} {
  const base = `/api/flexkit/${projectId}/local-agent`;

  return {
    chats: () => `${base}/chats`,
    folders: () => `${base}/folders`,
    agent: (id) => `${base}/agents/${encodeURIComponent(id)}`,
    agentPath: (id) => `${base}/agents/${encodeURIComponent(id)}/path`,
    agentSignIn: (id) => `${base}/agents/${encodeURIComponent(id)}/sign-in`,
    agentUpdate: (id) => `${base}/agents/${encodeURIComponent(id)}/update`,
    agents: (fresh = false) => `${base}/agents${fresh ? '?fresh=1' : ''}`,
  };
}

async function change(url: string, method: 'POST' | 'PUT', body: unknown): Promise<LocalAgent> {
  const response = await fetch(url, {
    body: JSON.stringify(body),
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    method,
  });
  const data: unknown = await response.json().catch(() => null);

  if (!response.ok) {
    throw new Error(getResponseErrorMessage(data, 'The desktop app could not make that change.'));
  }

  return (data as { agent: LocalAgent }).agent;
}

export function setLocalAgentEnabled(projectId: string, id: string, enabled: boolean): Promise<LocalAgent> {
  return change(localAgentPaths(projectId).agent(id), 'PUT', { enabled });
}

/** A change a local agent wants to make, as the desktop app puts it in the chat (`data-local-approval`). */
export interface LocalApprovalData {
  approvalId: string;
  chatId: string;
  /** The platform's own description of the change. */
  message: string;
  status: 'pending' | 'approved' | 'declined' | 'cancelled' | 'expired';
  tool: string;
  /** For a shell command: the desktop app's own reading of it. Older desktop apps do not send it. */
  command?: LocalCommandSummary;
}

/** What a shell command a local agent wants to run will do, worked out by the desktop app from its text. */
export interface LocalCommandSummary {
  /** The command exactly as it will run. */
  text: string;
  /** The folder it runs in, when the desktop app is the one running it. */
  cwd?: string | null;
  /** One line for each program the command runs, in order. */
  steps: string[];
  /** Things worth a second look before approving, the most serious first. */
  warnings: string[];
}

/** What a local agent's reply sent to the web, as the desktop app records it (`data-local-web`). */
export interface LocalWebData {
  /** Searches and opened pages, in the order they happened. */
  items: { kind: 'search' | 'page'; text: string }[];
}

/** The person's answer to a change a local agent is waiting to make. */
export async function decideLocalApproval(
  projectId: string,
  approval: Pick<LocalApprovalData, 'approvalId' | 'chatId'>,
  decision: 'approve' | 'decline'
): Promise<void> {
  const response = await fetch(
    `/api/flexkit/${projectId}/local-agent/chats/${encodeURIComponent(approval.chatId)}/approvals/${encodeURIComponent(approval.approvalId)}`,
    {
      body: JSON.stringify({ decision }),
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      method: 'POST',
    }
  );

  if (!response.ok) {
    const data: unknown = await response.json().catch(() => null);

    throw new Error(
      response.status === 404
        ? 'The agent is no longer waiting for this answer.'
        : getResponseErrorMessage(data, 'The desktop app could not record that answer.')
    );
  }
}

/** `choose` opens the system's file dialog in the desktop app; `reset` goes back to finding the program. */
export function changeLocalAgentPath(projectId: string, id: string, action: 'choose' | 'reset'): Promise<LocalAgent> {
  return change(localAgentPaths(projectId).agentPath(id), 'POST', { action });
}

/** `start` opens the program's own sign-in in the person's browser and does not wait for them; `cancel` stops it. */
export function changeLocalAgentSignIn(projectId: string, id: string, action: 'start' | 'cancel'): Promise<LocalAgent> {
  return change(localAgentPaths(projectId).agentSignIn(id), 'POST', { action });
}

/** Runs the program's own update; the agent's `updating` and `version` say how it goes. */
export function updateLocalAgent(projectId: string, id: string): Promise<LocalAgent> {
  return change(localAgentPaths(projectId).agentUpdate(id), 'POST', {});
}

/** The folders on this computer that local agents may read in a project. */
export interface LocalAgentFoldersResponse {
  folders: string[];
  /** Agents may ask to change files and run commands. Absent from apps that predate it. */
  actions?: boolean;
  /**
   * The project's local chats stay on this computer instead of being saved
   * with the person's other chats. Absent from apps that predate it.
   */
  keepLocal?: boolean;
}

/**
 * `add` opens the system's folder dialog in the desktop app; `remove` stops
 * sharing one folder; `set-actions` turns asking to change files and run
 * commands on or off; `set-keep-local` keeps the project's local chats on
 * this computer. The answer is the project's settings afterwards.
 */
export async function changeLocalAgentFolders(
  projectId: string,
  change:
    | { action: 'add' }
    | { action: 'remove'; folder: string }
    | { action: 'set-actions' | 'set-keep-local'; enabled: boolean }
): Promise<LocalAgentFoldersResponse> {
  const response = await fetch(localAgentPaths(projectId).folders(), {
    body: JSON.stringify(change),
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    method: 'POST',
  });
  const data: unknown = await response.json().catch(() => null);

  if (!response.ok) {
    throw new Error(getResponseErrorMessage(data, 'The desktop app could not make that change.'));
  }

  return data as LocalAgentFoldersResponse;
}
