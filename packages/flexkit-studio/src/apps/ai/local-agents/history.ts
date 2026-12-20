import type { AgentChat } from '../types';
import { isLocalChatId, isLocalModelId, type LocalAgent } from './api';

/**
 * One history for cloud chats and local agent chats.
 *
 * A local chat lives in the desktop app under `local-<id>` and, unless the
 * person keeps the project's chats on the computer, is also saved to Flexkit
 * under `<id>`. On the computer that has it, it opens as the local chat, so
 * the agent can go on with it; anywhere else it opens as the saved copy.
 */

const LOCAL_CHAT_PREFIX = 'local-';

/** The chat's id on Flexkit: a local chat's id without its prefix. */
export function platformChatId(chatId: string): string {
  return isLocalChatId(chatId) ? chatId.slice(LOCAL_CHAT_PREFIX.length) : chatId;
}

function latest(chat: AgentChat): string {
  return chat.lastMessageAt ?? chat.createdAt;
}

/**
 * Whether a chat that is both here and on Flexkit opens as the local chat.
 * It does while a local agent wrote its latest reply; once a cloud model has
 * continued it, the copy on Flexkit is the whole chat and opens instead.
 * Before a local turn is saved, the local copy is simply the newer one.
 */
export function prefersLocalCopy(local: AgentChat, saved: AgentChat | null | undefined): boolean {
  return !saved || isLocalModelId(saved.modelId) || latest(local) > latest(saved);
}

/**
 * The id to open a chat under: the local chat's when this computer has it
 * and it is the copy to open, the id on Flexkit otherwise. `saved` is the
 * chat as Flexkit has it, when that is known.
 */
export function openableChatId(chatId: string, localChats: AgentChat[] | undefined, saved?: AgentChat | null): string {
  const localId = `${LOCAL_CHAT_PREFIX}${platformChatId(chatId)}`;
  const local = localChats?.find((chat) => chat.id === localId);

  if (!local) {
    return chatId;
  }

  return prefersLocalCopy(local, saved) ? localId : platformChatId(chatId);
}

/**
 * The chats on Flexkit and the chats on this computer as one list, the
 * latest first. A chat that is in both is listed once, under the copy that
 * opens (see `prefersLocalCopy`), with the title it has on Flexkit (a rename
 * lands there). While Flexkit has older chats still to load, a chat that is
 * only on this computer waits for its place: it shows once the list reaches
 * its date.
 */
export function mergeChatHistories(
  cloud: AgentChat[],
  local: AgentChat[] | undefined,
  cloudHasMore: boolean
): AgentChat[] {
  if (!local || local.length === 0) {
    return cloud;
  }

  const here = new Map(local.map((chat) => [platformChatId(chat.id), chat]));
  const saved = new Set(cloud.map((chat) => chat.id));
  const oldestLoaded = cloud.length > 0 ? cloud.map(latest).reduce((a, b) => (a < b ? a : b)) : '';
  const merged = cloud.map((chat) => {
    const localChat = here.get(chat.id);

    if (!localChat || !prefersLocalCopy(localChat, chat)) {
      return chat;
    }

    return {
      ...localChat,
      lastMessageAt: latest(localChat) > latest(chat) ? localChat.lastMessageAt : chat.lastMessageAt,
      title: chat.title?.trim() ? chat.title : localChat.title,
    };
  });
  const onlyHere = local.filter(
    (chat) => !saved.has(platformChatId(chat.id)) && (!cloudHasMore || latest(chat) >= oldestLoaded)
  );

  return [...merged, ...onlyHere].sort((a, b) => latest(b).localeCompare(latest(a)));
}

/**
 * Where a message goes. A chat continues where its model runs: picking a
 * cloud model in a local chat sends the message to the copy on Flexkit, and
 * picking a local agent in a chat on Flexkit sends it to this computer.
 */
export function chatSendTarget(
  chatId: string,
  modelId: string | null
): { chatId: string; moves: 'to-cloud' | 'to-local' | null } {
  if (!modelId) {
    return { chatId, moves: null };
  }

  if (isLocalChatId(chatId) && !isLocalModelId(modelId)) {
    return { chatId: platformChatId(chatId), moves: 'to-cloud' };
  }

  if (!isLocalChatId(chatId) && isLocalModelId(modelId)) {
    return { chatId: `${LOCAL_CHAT_PREFIX}${chatId}`, moves: 'to-local' };
  }

  return { chatId, moves: null };
}

/**
 * Whether Flexkit has everything this computer has of a chat, so a cloud
 * model can continue it: the latest finished message here is saved there.
 */
export function isSavedCopyCurrent(
  local: { messages: { id: string; status: string }[] } | undefined,
  saved: { messages: { id: string }[] } | null | undefined
): boolean {
  if (!local || !saved) {
    return false;
  }

  const last = [...local.messages].reverse().find((message) => message.status !== 'streaming');

  return !last || saved.messages.some((message) => message.id === last.id);
}

/** "Claude Code" for `claude-code`: an agent this Studio has no name for. */
function agentNameFromId(agentId: string): string {
  return agentId
    .split('-')
    .filter(Boolean)
    .map((word) => `${word.charAt(0).toUpperCase()}${word.slice(1)}`)
    .join(' ');
}

/**
 * What a reply written by a local agent says about itself: "Codex ·
 * GPT-6.3-Astra, on this computer". Null for a reply a cloud model wrote.
 * `here` is whether the chat is open as the local chat.
 */
export function describeLocalReply(
  modelId: string | null | undefined,
  agents: LocalAgent[] | undefined,
  here: boolean
): string | null {
  if (!modelId || !isLocalModelId(modelId)) {
    return null;
  }

  const [, agentId = '', rest = ''] = modelId.split('/');
  const [modelName] = rest.split(':');
  const agent = agents?.find((candidate) => candidate.id === agentId.split(':')[0]);
  const agentName = agent?.name ?? agentNameFromId(agentId.split(':')[0] ?? '');
  const model = modelName ? (agent?.models?.find((candidate) => candidate.id === modelName)?.name ?? modelName) : null;

  return `${model ? `${agentName} · ${model}` : agentName}, ${here ? 'on this computer' : 'on a computer'}`;
}
