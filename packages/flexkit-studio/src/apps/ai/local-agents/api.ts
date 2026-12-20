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
  /** Why signing in here is apart from the person's own sign-in, when it is. Absent in older desktop apps. */
  signInNote?: string;
  installUrl: string;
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
export function agentChatsBasePath(projectId: string, local: boolean): string {
  return `/api/flexkit/${projectId}/${local ? 'local-agent' : 'agent'}/chats`;
}

/** The agents the person turned on, as entries of the chat's model picker. */
export function getLocalAgentModels(agents: LocalAgent[] | undefined): AutomationModel[] {
  return (agents ?? [])
    .filter((agent) => agent.enabled && agent.installed && agent.chat === true)
    .map((agent) => ({
      deprecated: false,
      effort: null,
      efforts: [],
      id: `${LOCAL_MODEL_PREFIX}${agent.id}`,
      kind: 'model',
      name: `${agent.name} (this computer)`,
    }));
}

export function localAgentPaths(projectId: string): {
  agent: (_id: string) => string;
  agentPath: (_id: string) => string;
  agents: (_fresh?: boolean) => string;
  folders: () => string;
} {
  const base = `/api/flexkit/${projectId}/local-agent`;

  return {
    folders: () => `${base}/folders`,
    agent: (id) => `${base}/agents/${encodeURIComponent(id)}`,
    agentPath: (id) => `${base}/agents/${encodeURIComponent(id)}/path`,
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

/** The folders on this computer that local agents may read in a project. */
export interface LocalAgentFoldersResponse {
  folders: string[];
  /** Agents may ask to change files and run commands. Absent from apps that predate it. */
  actions?: boolean;
}

/**
 * `add` opens the system's folder dialog in the desktop app; `remove` stops
 * sharing one folder; `set-actions` turns asking to change files and run
 * commands on or off. The answer is the project's settings afterwards.
 */
export async function changeLocalAgentFolders(
  projectId: string,
  change: { action: 'add' } | { action: 'remove'; folder: string } | { action: 'set-actions'; enabled: boolean }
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
