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

/** The id this computer has the chat under, or the id as it is when the chat is not here. */
export function openableChatId(chatId: string, localChats: AgentChat[] | undefined): string {
  if (isLocalChatId(chatId)) {
    return chatId;
  }

  const localId = `${LOCAL_CHAT_PREFIX}${chatId}`;

  return localChats?.some((chat) => chat.id === localId) ? localId : chatId;
}

function latest(chat: AgentChat): string {
  return chat.lastMessageAt ?? chat.createdAt;
}

/**
 * The chats on Flexkit and the chats on this computer as one list, the
 * latest first. A chat that is in both is listed once, as the local chat,
 * with the title it has on Flexkit (a rename lands there). While Flexkit has
 * older chats still to load, a chat that is only on this computer waits for
 * its place: it shows once the list reaches its date.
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

    if (!localChat) {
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
