import type { JSX } from 'react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  CheckIcon,
  CopyIcon,
  CornerDownRightIcon,
  LaptopIcon,
  LoaderCircle,
  PencilIcon,
  WandSparklesIcon,
} from 'lucide-react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import useSWR, { useSWRConfig } from 'swr';
import {
  Button,
  Conversation,
  ConversationContent,
  ConversationScrollButton,
  PromptInput,
  PromptInputActionAddAttachments,
  PromptInputActionMenu,
  PromptInputActionMenuContent,
  PromptInputActionMenuItem,
  PromptInputActionMenuTrigger,
  PromptInputBody,
  PromptInputFooter,
  PromptInputHeader,
  PromptInputProvider,
  PromptInputSelect,
  PromptInputSelectContent,
  PromptInputSelectItem,
  PromptInputSelectTrigger,
  PromptInputSelectValue,
  PromptInputSubmit,
  PromptInputTextarea,
  PromptInputTools,
  SpeechInput,
  SidebarTrigger,
  Separator,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  usePromptInputController,
} from '../../../ui';
import { fetcher, paths, type ApiClient } from '../api';
import { GeneratedImageActionsContext, type GeneratedImageActions } from '../generated-image-part';
import { ImageModeChip } from './image-mode-chip';
import {
  getImageModeAfterSend,
  getImageModePlaceholder,
  toImageGeneration,
  toReusedImageRequest,
  type AgentImageRequest,
} from './image-mode';
import { EMPTY_STARTER_PROMPTS, starterPath, type OnboardingNavigationState } from '../../../core/config/onboarding';
import { usePromptSuggestions, type AgentProfile } from './prompt-suggestions';
import { canApplyStarter, StarterOffer, StarterPanel, StarterPrompts } from './starter-panel';
import { findPastedPluginToken } from '../plugin-token-format';
import type { Marketplace } from '../plugin-types';
import {
  ChatApprovalContext,
  MessagePart,
  MutationApprovalPart,
  RunReplayActionsContext,
  STREAM_RETRY_DELAY_MS,
  ToolErrorLine,
  TurnStatusLine,
  getLiveStatusLabel,
  getMutationApprovalIds,
  isHiddenReplayPart,
  messageHasPendingMutationApproval,
  messageHasPendingUserQuestion,
  toMutationApprovalPartData,
  useProjectApi,
  useRunStream,
  useSessionMessages,
  type ReplayMessagePart,
  type RunRecordStatus,
  type RunReplayActions,
  type TurnStatus,
} from '../replay';
import type { DecidedApprovals } from '../approval-parts';
import type {
  AgentChat,
  AgentChatAttachment,
  AgentChatDetail,
  AgentChatMessage,
  AgentChatMessageStatus,
  AgentChatPart,
  AgentChatTurn,
  AutomationTools,
} from '../types';
import {
  ATTACHMENT_ACCEPT,
  ATTACHMENT_MAX_BYTES,
  ATTACHMENTS_MAX_PER_MESSAGE,
  ComposerAttachments,
  MessageAttachments,
  getAttachmentsFromParts,
  useAttachmentUploads,
} from './attachments';
import { mergeChatDetail, sortChatMessages } from './chat-history';
import { useConfig } from '../../../core/config/config-context';
import { cn } from '../../../ui/lib/utils';
import {
  chatSendTarget,
  describeLocalReply,
  isSavedCopyCurrent,
  openableChatId,
  platformChatId,
  prefersLocalCopy,
} from '../local-agents/history';
import { ModelPicker } from '../model-picker';
import {
  getLocalAgentModels,
  hasLocalAgents,
  isLocalChatId,
  isLocalModelId,
  localAgentPaths,
  type LocalAgentsResponse,
} from '../local-agents/api';
import { useAgentBasePath } from './chat-list';
import { getComposerDraftKey, readComposerDraft, writeComposerDraft } from './composer-draft';
import { appendDictatedText } from './dictation';
import {
  getComposerAction,
  getDeliveredMidTurnMessageIds,
  getFollowUpLabel,
  getNextQueuedMessage,
  isFollowUpStatus,
  splitLiveTurn,
} from './follow-ups';
import { getMonitorEventData, MonitorChips, MonitorEventCard } from './monitor-parts';
import { getPluginConnectedData, PluginConnectContext, PluginConnectedNotice } from './plugin-connect-card';
import {
  AUTO_MODEL_KEY,
  coerceEffort,
  findModelByKey,
  formatModelSelection,
  getEffortOptions,
  getModelKey,
  parseModelSelection,
  type ModelSelection,
} from '../model-selection';

interface ToolsResponse {
  tools: AutomationTools;
}

/** Keep fetching an untitled chat after the first turn so the generated title can land. */
const TITLE_POLL_TIMEOUT_MS = 60_000;
/** While a monitor watches, a turn it starts must show up without a reload. */
const MONITOR_POLL_MS = 15_000;

function getChatDetailRefreshInterval(latestData: AgentChatDetail | undefined): number {
  if (!latestData) {
    return 0;
  }

  // A live turn, or a follow-up waiting to start the next one, keeps polling.
  if (splitLiveTurn(latestData.messages).live || getNextQueuedMessage(latestData.messages)) {
    return STREAM_RETRY_DELAY_MS;
  }

  const hasCompletedAssistant = latestData.messages.some(
    (message) => message.role === 'assistant' && message.status === 'complete'
  );

  if (!hasCompletedAssistant) {
    return (latestData.monitors?.length ?? 0) > 0 ? MONITOR_POLL_MS : 0;
  }

  const lastActivity = new Date(latestData.chat.lastMessageAt ?? latestData.chat.updatedAt).getTime();

  if (Date.now() - lastActivity < TITLE_POLL_TIMEOUT_MS) {
    return STREAM_RETRY_DELAY_MS;
  }

  return (latestData.monitors?.length ?? 0) > 0 ? MONITOR_POLL_MS : 0;
}

function createFallbackChatDetail(chatId: string, modelId: string | null, timestamp: string): AgentChatDetail {
  return {
    chat: {
      createdAt: timestamp,
      id: chatId,
      lastMessageAt: timestamp,
      modelId,
      title: null,
      updatedAt: timestamp,
    },
    messages: [],
    pendingApproval: null,
  };
}

/**
 * The model pick to keep when a chat opens under its other id, which shows the
 * page anew (see the Create Image send). Outside the component for that reason.
 */
const keptSelection: { current: { chatId: string; effort: string | null; modelKey: string } | null } = {
  current: null,
};

function getSeedBaseDetail(
  current: AgentChatDetail | undefined,
  createdChat: AgentChat | null,
  cachedDetail: AgentChatDetail | undefined,
  chatId: string,
  modelId: string | null,
  timestamp: string
): AgentChatDetail {
  if (current) {
    return current;
  }

  if (createdChat) {
    return { chat: createdChat, messages: [], pendingApproval: null };
  }

  if (cachedDetail) {
    return cachedDetail;
  }

  return createFallbackChatDetail(chatId, modelId, timestamp);
}

function appendTurnToDetail(detail: AgentChatDetail, turn: AgentChatTurn): AgentChatDetail {
  const turnIds = new Set([turn.userMessage.id, turn.assistantMessage.id]);

  // Sorted: a turn started from a queued follow-up keeps that message's
  // place, and the assistant placeholder lands right behind it.
  return {
    ...detail,
    messages: sortChatMessages([
      ...detail.messages.filter((message) => !turnIds.has(message.id)),
      turn.userMessage,
      turn.assistantMessage,
    ]),
  };
}

/** Seeds a follow-up the user sent during a turn, so it shows before the next revalidation. */
function appendMessageToDetail(detail: AgentChatDetail, message: AgentChatMessage): AgentChatDetail {
  return {
    ...detail,
    messages: sortChatMessages([...detail.messages.filter((item) => item.id !== message.id), message]),
  };
}

function resolveSeededChatDetail(
  seeds: { [chatId: string]: AgentChatDetail },
  chatId: string | undefined,
  detail: AgentChatDetail | undefined
): AgentChatDetail | undefined {
  if (!chatId) {
    return detail;
  }

  return mergeChatDetail(seeds[chatId], detail);
}

/** Maps a chat turn status onto the record statuses the stream hook understands. */
/** A composer reply answered the question of this assistant turn; a new object per answer. */
interface QuestionAnsweredSignal {
  messageId: string;
}

function getTurnRecordStatus(status: AgentChatMessageStatus): RunRecordStatus {
  if (status === 'awaiting_approval') {
    return 'awaiting_approval';
  }

  if (status === 'complete') {
    return 'success';
  }

  if (status === 'failed') {
    return 'failed';
  }

  return 'running';
}

function UserBubble({
  attachments = [],
  label,
  text,
}: {
  attachments?: AgentChatAttachment[];
  /** Shown under a message sent during a turn, until it has been delivered. */
  label?: string | null;
  text: string;
}): JSX.Element {
  const { textInput } = usePromptInputController();
  const [copied, setCopied] = useState(false);
  const hasText = text.trim().length > 0;

  async function handleCopy(): Promise<void> {
    await navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }

  return (
    <div className="fk:group fk:ml-auto fk:flex fk:w-fit fk:max-w-[70%] fk:flex-col fk:items-end fk:gap-1">
      <MessageAttachments attachments={attachments} />
      {hasText ? (
        <div className="fk:whitespace-pre-wrap fk:rounded-xl fk:bg-muted fk:dark:bg-white/20 fk:px-3.5 fk:py-2 fk:text-base fk:corner-squircle">
          {text}
        </div>
      ) : null}
      {label ? (
        <span className="fk:inline-flex fk:items-center fk:gap-1 fk:text-xs fk:text-muted-foreground">
          <CornerDownRightIcon className="fk:size-3 fk:shrink-0" />
          {label}
        </span>
      ) : null}
      <div
        className={
          hasText ? 'fk:flex fk:gap-0.5 fk:opacity-0 fk:transition-opacity fk:group-hover:opacity-100' : 'fk:hidden'
        }
      >
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              aria-label="Copy prompt"
              className="fk:size-6 fk:text-muted-foreground"
              size="icon"
              variant="ghost"
              onClick={() => void handleCopy()}
            >
              {copied ? <CheckIcon className="fk:size-3.5" /> : <CopyIcon className="fk:size-3.5" />}
            </Button>
          </TooltipTrigger>
          <TooltipContent>Copy</TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              aria-label="Edit prompt"
              className="fk:size-6 fk:text-muted-foreground"
              size="icon"
              variant="ghost"
              onClick={() => textInput.setInput(text)}
            >
              <PencilIcon className="fk:size-3.5" />
            </Button>
          </TooltipTrigger>
          <TooltipContent>Edit</TooltipContent>
        </Tooltip>
      </div>
    </div>
  );
}

/** The follow-up the turn offered, if the model was confident enough to offer one. */
function getSuggestedPrompt(parts: ReadonlyArray<{ data?: unknown; type: string }>): string | null {
  const part = parts.find((candidate) => candidate.type === 'data-suggested-prompt');
  const prompt = (part?.data as { prompt?: unknown } | undefined)?.prompt;

  return typeof prompt === 'string' && prompt.trim() ? prompt : null;
}

/**
 * One subtle chip under the latest reply. Clicking fills the composer and
 * nothing more: the user edits or sends it.
 */
function SuggestedPromptChip({ prompt }: { prompt: string }): JSX.Element {
  const { textInput } = usePromptInputController();

  return (
    <div className="fk:flex fk:justify-start">
      <button
        className="fk:inline-flex fk:max-w-full fk:items-center fk:gap-1.5 fk:rounded-full fk:border fk:border-border/70 fk:bg-muted/40 fk:px-3 fk:py-1.5 fk:text-left fk:text-sm fk:text-muted-foreground fk:transition-colors fk:hover:border-border fk:hover:bg-muted fk:hover:ext-foreground fk:corner-squircle"
        title="Use as your next message"
        type="button"
        onClick={() => textInput.setInput(prompt)}
      >
        <CornerDownRightIcon className="fk:size-3 fk:shrink-0" />
        <span className="fk:truncate">{prompt}</span>
      </button>
    </div>
  );
}

/**
 * Finished turns are stored as UIMessage-shaped parts. Reuse the live replay
 * renderer for `data-*` events (approvals, turn errors, tool status, artifacts,
 * specs) so history matches the in-flight `MessagePart` tree. `tool-*` parts
 * come from ModelMessage reconstruction and are ignored by `MessagePart`.
 */
function PersistedPart({
  api,
  part,
  partIndex,
  parts,
}: {
  api: ApiClient;
  part: AgentChatPart;
  partIndex: number;
  parts: AgentChatPart[];
}): JSX.Element | null {
  // The live stream never showed a card for these calls, so history does not
  // either. Only a failed call leaves a trace.
  if (part.type.startsWith('tool-')) {
    return part.state === 'output-error' ? <ToolErrorLine message={part.errorText ?? 'The tool call failed.'} /> : null;
  }

  return (
    <MessagePart
      api={api}
      part={part as ReplayMessagePart}
      partIndex={partIndex}
      parts={parts as ReplayMessagePart[]}
    />
  );
}

function HistoryMessage({
  api,
  localNote = null,
  message,
  showSuggestion = false,
}: {
  api: ApiClient;
  /** Says which local agent wrote the reply and where it ran; null for a cloud model's reply. */
  localNote?: string | null;
  message: AgentChatMessage;
  /** Only the latest reply offers its follow-up; older ones would compete with it. */
  showSuggestion?: boolean;
}): JSX.Element | null {
  if (message.kind === 'monitor_event') {
    const monitorEvent = getMonitorEventData(message);

    return monitorEvent ? <MonitorEventCard data={monitorEvent} error={message.error} /> : null;
  }

  if (message.kind === 'plugin_connected') {
    const connected = getPluginConnectedData(message.parts);

    return connected ? (
      <PluginConnectedNotice data={connected} error={message.error} label={getFollowUpLabel(message.status)} />
    ) : null;
  }

  if (message.role === 'user') {
    return (
      <UserBubble
        attachments={getAttachmentsFromParts(message.parts)}
        label={getFollowUpLabel(message.status)}
        text={message.textContent}
      />
    );
  }

  // Reasoning stays persisted for debugging, but is never displayed in chat.
  // Rolling-status tool parts are only meaningful while the call is in flight.
  const parts = (Array.isArray(message.parts) ? message.parts : []).filter(
    (part) =>
      !isHiddenReplayPart(part as ReplayMessagePart) &&
      !(part.type.startsWith('tool-') && part.state !== 'output-error')
  );
  const hasTurnErrorPart = parts.some((part) => part.type === 'data-turn-error');
  const suggestedPrompt = showSuggestion && !message.error ? getSuggestedPrompt(parts) : null;

  if (parts.length === 0 && !message.error) {
    return null;
  }

  return (
    <div className="fk:w-full fk:min-w-0 fk:space-y-8">
      {parts.map((part, index) => (
        <PersistedPart
          api={api}
          key={part.toolCallId ?? `${message.id}-${index.toString()}`}
          part={part}
          partIndex={index}
          parts={parts}
        />
      ))}
      {message.error && !hasTurnErrorPart ? <ToolErrorLine message={message.error} /> : null}
      {localNote ? (
        <p className="fk:flex fk:items-center fk:gap-1.5 fk:text-xs fk:text-muted-foreground">
          <LaptopIcon className="fk:size-3.5 fk:shrink-0" />
          {localNote}
        </p>
      ) : null}
      {suggestedPrompt ? <SuggestedPromptChip prompt={suggestedPrompt} /> : null}
    </div>
  );
}

/**
 * Streams the in-flight assistant turn from the workflow run stream, with the
 * same approval pause/resume handling as the automation run replay.
 */
function LiveTurn({
  api,
  chatId,
  detail,
  message,
  onMidTurnDelivered,
  onStatusChange,
  onTurnUpdated,
  questionAnsweredSignal,
}: {
  api: ApiClient;
  chatId: string;
  detail: AgentChatDetail;
  message: AgentChatMessage;
  /** Ids of the follow-ups the stream has shown inline so far. */
  onMidTurnDelivered: (_ids: string[]) => void;
  onStatusChange: (_status: TurnStatus) => void;
  onTurnUpdated: () => void;
  /** Set when a composer reply answered a question; applies only to the turn that asked it. */
  questionAnsweredSignal: QuestionAnsweredSignal | null;
}): JSX.Element {
  const recordStatus = getTurnRecordStatus(message.status);
  const streamApi = message.workflowRunId ? api.getAgentChatStreamUrl(chatId, message.workflowRunId) : '';
  const [resumeToken, setResumeToken] = useState(0);
  const [suppressApprovalPause, setSuppressApprovalPause] = useState(false);
  const [decidedApprovals, setDecidedApprovals] = useState<DecidedApprovals>({});
  const lastDecidedApprovalIdRef = useRef<string | null>(null);
  const { message: streamMessage, status } = useRunStream(streamApi, {
    decidedApprovals,
    recordStatus,
    resumeToken,
    suppressApprovalPause,
  });
  // Filter only the presentation copy, before session splitting, so a
  // reasoning-only message cannot leave an empty wrapper and extra spacing.
  const rawMessages = useMemo(
    () =>
      streamMessage
        ? [{ ...streamMessage, parts: streamMessage.parts.filter((part) => !isHiddenReplayPart(part)) }]
        : [],
    [streamMessage]
  );
  const sessionMessages = useSessionMessages(rawMessages);
  const onTurnUpdatedRef = useRef(onTurnUpdated);
  onTurnUpdatedRef.current = onTurnUpdated;
  const onStatusChangeRef = useRef(onStatusChange);
  onStatusChangeRef.current = onStatusChange;
  const replayActions = useMemo<RunReplayActions>(
    () => ({
      answerQuestion: async (questionId, response) => {
        const { question } = await api.answerAgentChatQuestion(chatId, questionId, response);

        // Reconnect the stream right away, as after an approval decision, so the resumed turn shows without waiting for a poll.
        setSuppressApprovalPause(true);
        setResumeToken((current) => current + 1);
        onTurnUpdatedRef.current();

        return question ?? null;
      },
      onApprovalDecided: (approvalId, decidedStatus) => {
        if (approvalId && decidedStatus && decidedStatus !== 'pending') {
          setDecidedApprovals((current) => ({ ...current, [approvalId]: decidedStatus }));
        }

        if (approvalId && lastDecidedApprovalIdRef.current === approvalId) {
          return;
        }

        if (approvalId) {
          lastDecidedApprovalIdRef.current = approvalId;
        }

        setSuppressApprovalPause(true);
        setResumeToken((current) => current + 1);
        onTurnUpdatedRef.current();
      },
    }),
    [api, chatId]
  );

  useEffect(() => {
    setResumeToken(0);
    setSuppressApprovalPause(false);
    lastDecidedApprovalIdRef.current = null;
    setDecidedApprovals({});
  }, [message.id]);

  // A composer reply answered the open question: resume the stream as the card's own answer does.
  // Only a signal for this turn, newer than the one seen at mount, counts.
  const seenQuestionSignalRef = useRef(questionAnsweredSignal);

  useEffect(() => {
    if (questionAnsweredSignal === seenQuestionSignalRef.current) {
      return;
    }

    seenQuestionSignalRef.current = questionAnsweredSignal;

    if (questionAnsweredSignal?.messageId === message.id) {
      setSuppressApprovalPause(true);
      setResumeToken((current) => current + 1);
    }
  }, [message.id, questionAnsweredSignal]);

  // Clear the post-decide suppress window once the workflow has resumed.
  useEffect(() => {
    if (suppressApprovalPause && message.status === 'streaming') {
      setSuppressApprovalPause(false);
    }
  }, [message.status, suppressApprovalPause]);

  useEffect(() => {
    if (status === 'finished' || status === 'paused') {
      onTurnUpdatedRef.current();
    }
  }, [status]);

  // A follow-up the stream renders inline must leave the waiting list at once.
  const deliveredKey = (streamMessage?.parts ?? [])
    .filter((part) => part.type === 'data-mid-turn-message')
    .map((part) => String((part as { data?: { messageId?: unknown } }).data?.messageId ?? ''))
    .join('\n');
  const onMidTurnDeliveredRef = useRef(onMidTurnDelivered);
  onMidTurnDeliveredRef.current = onMidTurnDelivered;

  useEffect(() => {
    if (deliveredKey) {
      onMidTurnDeliveredRef.current(deliveredKey.split('\n'));
    }
  }, [deliveredKey]);

  // Prefer the turn record over a stale pending stream part once execution
  // has resumed (`streaming`). Keeping the previous replay on reconnect can
  // leave a pending data-mutation-approval part in memory until rebuild.
  const isAwaitingApproval =
    !suppressApprovalPause &&
    message.status !== 'streaming' &&
    (message.status === 'awaiting_approval' ||
      status === 'paused' ||
      messageHasPendingMutationApproval(streamMessage) ||
      messageHasPendingUserQuestion(streamMessage));
  // When the stream replay has no data-mutation-approval part yet (e.g. right
  // after a reload), fall back to the pending approval from the chat detail.
  const streamApprovalIds = useMemo(() => new Set(getMutationApprovalIds(streamMessage)), [streamMessage]);
  const fallbackApproval =
    detail.pendingApproval && !streamApprovalIds.has(detail.pendingApproval.id) ? detail.pendingApproval : null;
  // Growing text shows its own progress, so the status line fades while the
  // response streams. Between steps it names the activity: the model's own
  // reasoning, a tool call ("Searching schema"), or plain "Thinking".
  const lastPart = streamMessage?.parts[streamMessage.parts.length - 1];
  const contentIsStreaming = lastPart?.type === 'text' && lastPart.state === 'streaming';
  const awaitingLabel = messageHasPendingUserQuestion(streamMessage) ? 'Waiting for your answer' : 'Awaiting approval';
  const statusLabel = isAwaitingApproval ? awaitingLabel : (getLiveStatusLabel(streamMessage) ?? 'Thinking');
  const statusVisible = isAwaitingApproval
    ? status !== 'finished' && status !== 'error'
    : status === 'streaming' && !contentIsStreaming;

  // The status line itself lives in ChatConversation so it keeps one stable
  // slot from "Sending" through the whole turn; LiveTurn only reports to it.
  useEffect(() => {
    onStatusChangeRef.current({ label: statusLabel, visible: statusVisible });
  }, [statusLabel, statusVisible]);

  const showFallbackApproval = Boolean(fallbackApproval) && isAwaitingApproval;
  const liveSuggestedPrompt =
    status === 'finished'
      ? getSuggestedPrompt(sessionMessages.flatMap((sessionMessage) => sessionMessage.parts))
      : null;

  // Render no wrapper until there is content: an empty div still collects the
  // parent's vertical spacing and would shift the status line at mount.
  if (sessionMessages.length === 0 && !showFallbackApproval) {
    return <RunReplayActionsContext.Provider value={replayActions}>{null}</RunReplayActionsContext.Provider>;
  }

  return (
    <RunReplayActionsContext.Provider value={replayActions}>
      <div className="fk:w-full fk:min-w-0 fk:space-y-8">
        {sessionMessages.map((sessionMessage) => (
          <div className="fk:space-y-8 fk:min-w-0" key={sessionMessage.id}>
            {sessionMessage.parts.map((part, index) => (
              <MessagePart api={api} key={index} part={part} partIndex={index} parts={sessionMessage.parts} />
            ))}
          </div>
        ))}
        {fallbackApproval && showFallbackApproval ? (
          <MutationApprovalPart api={api} message={toMutationApprovalPartData(fallbackApproval)} />
        ) : null}
        {liveSuggestedPrompt ? <SuggestedPromptChip prompt={liveSuggestedPrompt} /> : null}
      </div>
    </RunReplayActionsContext.Provider>
  );
}

/**
 * Keeps the composer text in sync with the stored draft of the chat it is
 * showing: every change is stored under the chat's key, and when the page
 * moves to another chat (or is first shown) that chat's draft replaces the
 * text. The outgoing chat's draft was stored on its last change, so a switch
 * only has to load. A single effect handles both so the stale text of the
 * previous chat is never written under the new chat's key.
 */
function ComposerDraftSync({ draftKey }: { draftKey: string }): null {
  const { textInput } = usePromptInputController();
  const { setInput, value } = textInput;
  const activeKeyRef = useRef<string | null>(null);

  useLayoutEffect(() => {
    if (activeKeyRef.current === draftKey) {
      writeComposerDraft(draftKey, value);

      return;
    }

    activeKeyRef.current = draftKey;
    const draft = readComposerDraft(draftKey);

    if (draft !== value) {
      setInput(draft);
    }
  }, [draftKey, setInput, value]);

  return null;
}

/** Puts a message that could not be sent back into the composer (and so into its stored draft). */
function ComposerRestore({ onRestored, text }: { onRestored: (_text: null) => void; text: string | null }): null {
  const { textInput } = usePromptInputController();
  const { setInput } = textInput;

  useEffect(() => {
    if (text !== null) {
      setInput(text);
      onRestored(null);
    }
  }, [onRestored, setInput, text]);

  return null;
}

function ChatComposer({
  api,
  effort,
  imageMode,
  modelKey,
  modelPending,
  models,
  onEffortChange,
  onError,
  onImageModeChange,
  onModelChange,
  onSend,
  onStop,
  placeholder,
  sending,
  streaming,
}: {
  api: ApiClient;
  effort: string | null;
  /** Create Image is on when set: the next message creates an image. */
  imageMode: AgentImageRequest | null;
  modelKey: string | null;
  modelPending: boolean;
  models: AutomationTools['models'];
  onEffortChange: (_effort: string) => void;
  onError: (_message: string | null) => void;
  onImageModeChange: (_request: AgentImageRequest | null) => void;
  onModelChange: (_modelKey: string) => void;
  onSend: (_text: string, _attachments: AgentChatAttachment[]) => Promise<void>;
  onStop: () => Promise<void>;
  placeholder: string;
  sending: boolean;
  streaming: boolean;
}): JSX.Element {
  const { attachments, textInput } = usePromptInputController();
  const uploads = useAttachmentUploads(api, onError);
  const { currentProjectId } = useConfig();
  // Token formats of plugins that connect with a pasted token, to stop one being sent as a message.
  const { data: marketplace, error: marketplaceError } = useSWR<Marketplace>(
    currentProjectId ? `/api/flexkit/${currentProjectId}/plugins` : null,
    fetcher
  );
  // `sending` only flips on the next render, so track the in-flight send
  // synchronously to reject a duplicate submit before it clears the text.
  const submittingRef = useRef(false);
  const selectableModels = models.filter((model) => !model.deprecated || getModelKey(model) === modelKey);
  const selectedModel = findModelByKey(models, modelKey);
  const effortOptions = getEffortOptions(selectedModel);
  const effectiveEffort = coerceEffort(selectedModel, effort);
  const hasDraft = textInput.value.trim().length > 0 || attachments.files.length > 0;
  // The composer stays open during a turn: with nothing typed the button
  // stops the turn, with a draft it sends it as a follow-up.
  const action = getComposerAction({ hasDraft, streaming });
  const canSubmit = hasDraft && !uploads.isUploading && !sending && !modelPending;

  return (
    <PromptInput
      accept={ATTACHMENT_ACCEPT}
      className="fk:mx-auto fk:max-w-4xl"
      maxFileSize={ATTACHMENT_MAX_BYTES}
      maxFiles={ATTACHMENTS_MAX_PER_MESSAGE}
      multiple
      onError={(error) => onError(error.message)}
      onSubmit={({ text }) => {
        const trimmed = text?.trim() ?? '';
        const sentAttachments = uploads.getUploaded(attachments.files.map((file) => file.id));

        // PromptInput clears the text and attachments whenever onSubmit returns
        // without throwing, so a blocked submit must reject to keep the draft.
        if (
          (!trimmed && sentAttachments.length === 0) ||
          uploads.isUploading ||
          sending ||
          submittingRef.current ||
          modelPending ||
          // Token formats are still loading; a failed load does not block chat.
          (!marketplace && !marketplaceError && Boolean(currentProjectId))
        ) {
          return Promise.reject(new Error('The message cannot be sent right now.'));
        }

        const pasted = findPastedPluginToken(trimmed, marketplace?.plugins ?? []);

        // A message is stored in the chat and sent to the model; a token belongs in the connect form.
        if (pasted) {
          // The rest of the message stays; the token leaves the composer so its stored draft never holds it.
          textInput.setInput(pasted.tokens.reduce((rest, token) => rest.split(token).join(''), text));
          onError(
            `That looks like a ${pasted.label}. It was removed from your message: connect ${pasted.plugin.name} from its connect card or AI → Plugins instead, where it is stored encrypted and never shown to the agent.`
          );

          return Promise.reject(new Error('The message contains a plugin token.'));
        }

        // Clear the text immediately; restore it if sending fails. Returning
        // the promise makes PromptInput clear the attachments only once the
        // send resolved, so a failed send keeps the uploaded files attached.
        submittingRef.current = true;
        textInput.clear();

        return onSend(trimmed, sentAttachments)
          .catch((error: unknown) => {
            textInput.setInput(text);
            throw error;
          })
          .finally(() => {
            submittingRef.current = false;
          });
      }}
    >
      {attachments.files.length > 0 ? (
        // The header addon carries its own padding, so it is only mounted
        // while there is an attachment strip to show.
        <PromptInputHeader>
          <ComposerAttachments uploads={uploads} />
        </PromptInputHeader>
      ) : null}
      <PromptInputBody>
        <PromptInputTextarea disabled={sending} placeholder={placeholder} />
      </PromptInputBody>
      <PromptInputFooter>
        <PromptInputTools>
          <PromptInputActionMenu>
            <PromptInputActionMenuTrigger
              aria-label="Add attachments"
              className="fk:border-0 fk:bg-border fk:corner-round"
              disabled={sending}
              tooltip="Add photos or files"
            />
            <PromptInputActionMenuContent>
              <PromptInputActionAddAttachments />
              <PromptInputActionMenuItem onSelect={() => onImageModeChange(imageMode ?? {})}>
                <WandSparklesIcon className="fk:mr-2 fk:size-4" /> Create image
              </PromptInputActionMenuItem>
            </PromptInputActionMenuContent>
          </PromptInputActionMenu>
          {imageMode ? (
            <ImageModeChip
              disabled={sending}
              request={imageMode}
              onChange={onImageModeChange}
              onClear={() => onImageModeChange(null)}
            />
          ) : null}
          {selectableModels.length > 0 ? (
            <ModelPicker
              className="fk:font-medium fk:text-muted-foreground fk:transition-colors fk:hover:bg-accent fk:hover:text-foreground fk:aria-expanded:bg-accent fk:aria-expanded:text-foreground"
              models={selectableModels}
              value={modelKey}
              onValueChange={onModelChange}
            />
          ) : null}
          {effortOptions.length > 1 && effectiveEffort ? (
            <PromptInputSelect value={effectiveEffort} onValueChange={onEffortChange}>
              <PromptInputSelectTrigger aria-label="Reasoning effort" className="fk:min-w-28">
                <PromptInputSelectValue placeholder="Effort" />
              </PromptInputSelectTrigger>
              <PromptInputSelectContent>
                {effortOptions.map((option) => (
                  <PromptInputSelectItem key={option.value} value={option.value}>
                    {option.label}
                  </PromptInputSelectItem>
                ))}
              </PromptInputSelectContent>
            </PromptInputSelect>
          ) : null}
        </PromptInputTools>
        <div className="fk:flex fk:items-center fk:gap-3">
          <SpeechInput
            disabled={sending}
            onAudioRecorded={async (audioBlob, signal) => {
              const { text } = await api.transcribeAgentAudio(audioBlob, signal);

              return text;
            }}
            onError={(error) => onError(error.message)}
            onTranscriptionChange={(transcript) => {
              onError(null);
              textInput.setInput(appendDictatedText(textInput.value, transcript));
            }}
          />
          <PromptInputSubmit
            className="fk:corner-round"
            disabled={action === 'stop' ? false : !canSubmit}
            status={action === 'stop' ? 'streaming' : undefined}
            onStop={() => void onStop()}
          />
        </div>
      </PromptInputFooter>
    </PromptInput>
  );
}

interface PendingMessage {
  attachments: AgentChatAttachment[];
  text: string;
}

/** Pages loaded before the latest one, for a single chat. */
interface ChatHistoryState {
  chatId: string | null;
  error: string | null;
  loading: boolean;
  older: AgentChatMessage[];
  page: { cursor: string | null; hasMore: boolean } | null;
}

const EMPTY_CHAT_HISTORY: ChatHistoryState = {
  chatId: null,
  error: null,
  loading: false,
  older: [],
  page: null,
};

/** Retry a queued follow-up's start no sooner than this after a failed attempt (the turn was still running). */
const QUEUED_START_RETRY_MS = 3_000;

function ChatConversation({
  api,
  chatId,
  projectId,
  pendingFollowUp,
  pendingMessage,
  questionAnsweredSignal,
  resolveDetail,
}: {
  api: ApiClient;
  /** Null while the first message of a new chat is being sent. */
  chatId: string | null;
  projectId: string;
  /** A message sent during the live turn, until the platform has stored it. */
  pendingFollowUp?: PendingMessage;
  pendingMessage?: PendingMessage;
  questionAnsweredSignal: QuestionAnsweredSignal | null;
  resolveDetail: (_detail: AgentChatDetail | undefined) => AgentChatDetail | undefined;
}): JSX.Element {
  // SWR only re-arms its polling timer when the refreshInterval option (or
  // the key) changes. A module-level function has a stable identity, so the
  // timer was armed exactly once — at mount, with no data yet — where the
  // interval resolves to 0 and polling stays off forever. The chat then never
  // noticed a finished turn until a tab refocus revalidated it. The inline
  // arrow changes identity on every render, re-arming the timer whenever new
  // data (e.g. an active turn) arrives.
  const { data: rawDetail, mutate } = useSWR<AgentChatDetail>(
    chatId ? paths(projectId).agentChat(chatId) : null,
    fetcher,
    {
      refreshInterval: 0,
    }
  );
  const data = resolveDetail(rawDetail);
  // Names for the local agents and their models, where this is the desktop app.
  const { data: localAgentsData } = useSWR<LocalAgentsResponse>(
    hasLocalAgents() ? localAgentPaths(projectId).agents() : null,
    fetcher
  );
  // History pages are keyed by chat so that, with this component mounted
  // across chat navigation, the first render of another chat never shows this
  // chat's pages, and a late response for another chat is dropped.
  const [historyState, setHistoryState] = useState<ChatHistoryState>(EMPTY_CHAT_HISTORY);
  const history = historyState.chatId === chatId ? historyState : EMPTY_CHAT_HISTORY;
  const activeChatRef = useRef(chatId);
  activeChatRef.current = chatId;
  // A write for the chat the state already belongs to always applies, even
  // while that chat is off screen, so a request finishing after navigation
  // never parks it as loading. Only a chat on screen may claim the state.
  const updateHistory = (forChatId: string, patch: (_current: ChatHistoryState) => Partial<ChatHistoryState>) =>
    setHistoryState((current) => {
      if (current.chatId !== forChatId && activeChatRef.current !== forChatId) return current;
      const base = current.chatId === forChatId ? current : { ...EMPTY_CHAT_HISTORY, chatId: forChatId };
      return { ...base, ...patch(base) };
    });
  // Each GET returns only the latest page, so a new turn pushes the oldest
  // visible messages out of it. Keep them so the history never shows a gap.
  const windowRef = useRef<{ chatId: string | null; messages: AgentChatMessage[] }>({ chatId: null, messages: [] });
  const windowMessages = data?.messages;
  useEffect(() => {
    const previous = windowRef.current;
    const next = windowMessages ?? [];
    windowRef.current = { chatId, messages: next };
    if (!chatId || previous.chatId !== chatId) return;
    const nextIds = new Set(next.map((message) => message.id));
    const dropped = previous.messages.filter((message) => !nextIds.has(message.id));
    if (dropped.length > 0)
      updateHistory(chatId, (current) => ({ older: sortChatMessages([...current.older, ...dropped]) }));
  }, [chatId, windowMessages]);
  const currentIds = new Set(data?.messages.map((item) => item.id) ?? []);
  const messages = [...history.older.filter((item) => !currentIds.has(item.id)), ...(data?.messages ?? [])];
  type ChatStatus = {
    chat: AgentChat;
    latestMessage: { id: string; status: AgentChatMessageStatus; workflowRunId: string | null } | null;
    latestApproval: { id: string; status: string } | null;
    /** Active monitors; a change (one ended, a new one started) refreshes the detail. */
    activeMonitorCount?: number;
  };
  const detailRef = useRef(data);
  detailRef.current = data;
  const priorStatus = useRef<string | undefined>(undefined);
  useSWR<ChatStatus>(chatId ? `${paths(projectId).agentChat(chatId)}?view=status` : null, fetcher, {
    refreshInterval: () => getChatDetailRefreshInterval(detailRef.current),
    onSuccess: (status) => {
      const signature = JSON.stringify(status);
      const previous = priorStatus.current;
      priorStatus.current = signature;
      const { current } = detailRef;
      // The status reports the latest reply; a follow-up sent during the turn is newer than it.
      const latest = current
        ? [...current.messages].reverse().find((message) => message.role === 'assistant')
        : undefined;
      if (
        (previous && previous !== signature) ||
        (latest &&
          status.latestMessage &&
          (latest.id !== status.latestMessage.id ||
            latest.status !== status.latestMessage.status ||
            latest.workflowRunId !== status.latestMessage.workflowRunId ||
            current?.chat.updatedAt !== status.chat.updatedAt))
      )
        void mutate();
    },
  });
  const loadOlder = async () => {
    const cursor = history.page?.cursor ?? data?.nextCursor;
    if (!chatId || !cursor || history.loading) return;
    const requestChatId = chatId;
    updateHistory(requestChatId, () => ({ error: null, loading: true }));
    try {
      const result = await fetcher<AgentChatDetail>(
        `${paths(projectId).agentChat(requestChatId)}?before=${encodeURIComponent(cursor)}`
      );
      updateHistory(requestChatId, (current) => ({
        loading: false,
        older: sortChatMessages([...result.messages, ...current.older]),
        page: { cursor: result.nextCursor ?? null, hasMore: result.hasMore ?? false },
      }));
    } catch {
      updateHistory(requestChatId, () => ({ error: 'Could not load earlier messages. Try again.', loading: false }));
    }
  };
  // Follow-ups sent during the turn come after the live assistant message.
  // Once the agent has received one, the reply shows it where it landed, so
  // only the ones still waiting are listed here and delivered rows are
  // dropped from the history.
  const { after: followUpMessages, before: earlierMessages, live: liveMessage } = splitLiveTurn(messages);
  // Ids the live stream already renders inline; the rows catch up on the next refresh.
  const [liveDeliveredIds, setLiveDeliveredIds] = useState<{ messageId: string; ids: string[] }>({
    ids: [],
    messageId: '',
  });
  const deliveredIds = getDeliveredMidTurnMessageIds(messages);

  for (const id of liveMessage && liveDeliveredIds.messageId === liveMessage.id ? liveDeliveredIds.ids : []) {
    deliveredIds.add(id);
  }

  const waitingFollowUps = followUpMessages.filter(
    (message) => isFollowUpStatus(message.status) && !deliveredIds.has(message.id)
  );
  const historyMessages = earlierMessages.filter((message) => !deliveredIds.has(message.id));
  // A queued follow-up starts the next turn as soon as the previous one has
  // ended, whether this tab sent it or it was found on load. A failed start
  // (the turn still wrapping up, a network blip) is retried after a pause.
  const nextQueued = !liveMessage && !pendingMessage ? getNextQueuedMessage(messages) : null;
  const nextQueuedId = nextQueued?.id ?? null;
  const [queuedStartAttempt, setQueuedStartAttempt] = useState(0);
  const queuedStartInFlightRef = useRef<string | null>(null);

  useEffect(() => {
    if (!chatId || !nextQueuedId || queuedStartInFlightRef.current === nextQueuedId) {
      return;
    }

    queuedStartInFlightRef.current = nextQueuedId;
    let cancelled = false;
    let retry: ReturnType<typeof setTimeout> | null = null;

    void api
      .startQueuedAgentChatMessage(chatId, nextQueuedId)
      .then(
        () => undefined,
        () => {
          retry = setTimeout(() => {
            if (!cancelled) {
              setQueuedStartAttempt((attempt) => attempt + 1);
            }
          }, QUEUED_START_RETRY_MS);
        }
      )
      .finally(() => {
        queuedStartInFlightRef.current = null;
        void mutate();
      });

    return () => {
      cancelled = true;

      if (retry) {
        clearTimeout(retry);
      }
    };
  }, [api, chatId, mutate, nextQueuedId, queuedStartAttempt]);
  // Reported by LiveTurn; owned here so the status line keeps one stable slot
  // from "Sending" (no turn yet) through the live turn, rolling between labels
  // instead of remounting. Keyed by turn so a new turn never shows the
  // previous turn's last state.
  const [reportedStatus, setReportedStatus] = useState<{ messageId: string; status: TurnStatus } | null>(null);
  const liveStatus = liveMessage && reportedStatus?.messageId === liveMessage.id ? reportedStatus.status : null;

  if (chatId && !data && !pendingMessage) {
    return (
      <div className="fk:flex fk:flex-1 fk:items-center fk:justify-center fk:gap-2 fk:text-sm fk:text-muted-foreground">
        <LoaderCircle className="fk:size-4 fk:animate-spin" />
        Loading chat...
      </div>
    );
  }

  const turnActive = Boolean(pendingMessage) || Boolean(liveMessage);
  const latestAssistantId = [...historyMessages].reverse().find((message) => message.role === 'assistant')?.id ?? null;
  const statusLabel = liveMessage ? (liveStatus?.label ?? 'Thinking') : 'Sending';
  const statusVisible = liveMessage ? (liveStatus?.visible ?? true) : true;

  return (
    <Conversation className="fk:h-0 fk:min-h-0 fk:flex-1">
      <ConversationContent className="fk:gap-0 fk:p-0">
        <div className="fk:mx-auto fk:w-full fk:max-w-4xl fk:space-y-5 fk:pb-6 fk:pr-4">
          {(history.page?.hasMore ?? data?.hasMore) ? (
            <Button variant="ghost" disabled={history.loading} onClick={() => void loadOlder()}>
              {history.loading ? 'Loading…' : 'Load earlier messages'}
            </Button>
          ) : null}
          {history.error ? <p role="alert">{history.error}</p> : null}
          {historyMessages.map((message) => (
            <HistoryMessage
              api={api}
              key={message.id}
              localNote={describeLocalReply(
                message.modelId,
                localAgentsData?.agents,
                chatId !== null && isLocalChatId(chatId)
              )}
              message={message}
              showSuggestion={!turnActive && message.id === latestAssistantId}
            />
          ))}
          {liveMessage && chatId && data ? (
            <LiveTurn
              api={api}
              chatId={chatId}
              detail={data}
              message={liveMessage}
              onMidTurnDelivered={(ids) => setLiveDeliveredIds({ ids, messageId: liveMessage.id })}
              onStatusChange={(status) => setReportedStatus({ messageId: liveMessage.id, status })}
              onTurnUpdated={() => void mutate()}
              questionAnsweredSignal={questionAnsweredSignal}
            />
          ) : null}
          {pendingMessage && !liveMessage ? (
            <UserBubble attachments={pendingMessage.attachments} text={pendingMessage.text} />
          ) : null}
          {turnActive ? <TurnStatusLine label={statusLabel} visible={statusVisible} /> : null}
          {waitingFollowUps.map((message) => (
            <HistoryMessage api={api} key={message.id} message={message} />
          ))}
          {pendingFollowUp && liveMessage ? (
            <UserBubble attachments={pendingFollowUp.attachments} text={pendingFollowUp.text} />
          ) : null}
        </div>
      </ConversationContent>
      <ConversationScrollButton />
    </Conversation>
  );
}

const GENERIC_GREETINGS = [
  'Where should we begin?',
  'Ready when you are',
  'What’s on the agenda today?',
  'What’s on your mind today?',
];

function getNamedGreetings(name: string): string[] {
  return [`How can I help, ${name}?`, `Good to see you, ${name}.`, `Hey, ${name}. Ready to dive in?`];
}

function pickGreeting(preferredName: string | null): string {
  const greetings = preferredName ? [...GENERIC_GREETINGS, ...getNamedGreetings(preferredName)] : GENERIC_GREETINGS;

  return greetings[Math.floor(Math.random() * greetings.length)] ?? 'How can I help?';
}

const LAST_AGENT_MODEL_STORAGE_KEY = 'flexkit-ai:lastModelId';
const LAST_AGENT_EFFORT_STORAGE_KEY = 'flexkit-ai:lastEffort';

function readLastAgentModel(): ModelSelection | null {
  if (typeof localStorage === 'undefined') {
    return null;
  }

  try {
    const stored = localStorage.getItem(LAST_AGENT_MODEL_STORAGE_KEY);

    if (!stored) {
      return null;
    }

    // The stored value is a model key, which on an older API is the composite
    // model id. Older builds also remembered whatever was last sent, which
    // predates Auto and explicit picks; the catalog lookup in `lastUsed` drops
    // any key it no longer lists, so a new chat starts on Auto in that case.
    return { effort: localStorage.getItem(LAST_AGENT_EFFORT_STORAGE_KEY), modelKey: stored };
  } catch {
    return null;
  }
}

function resolveComposerSelection(input: {
  awaitingChatModel: boolean;
  chatSelection: ModelSelection | null;
  defaultModelKey: string | null;
  lastUsed: ModelSelection | null;
  selectedEffort: string | null;
  selectedModelKey: string | null;
}): { effort: string | null; modelKey: string | null } {
  if (input.selectedModelKey) {
    return { effort: input.selectedEffort, modelKey: input.selectedModelKey };
  }

  // The chat detail request has not returned yet, so its model is unknown.
  // Falling through to the remembered model would display and send that one.
  if (input.awaitingChatModel) {
    return { effort: null, modelKey: null };
  }

  if (input.chatSelection) {
    return { effort: input.selectedEffort ?? input.chatSelection.effort, modelKey: input.chatSelection.modelKey };
  }

  if (input.lastUsed) {
    return { effort: input.selectedEffort ?? input.lastUsed.effort, modelKey: input.lastUsed.modelKey };
  }

  return { effort: input.selectedEffort, modelKey: input.defaultModelKey };
}

function writeLastAgentModel(selection: ModelSelection): void {
  if (typeof localStorage === 'undefined') {
    return;
  }

  try {
    localStorage.setItem(LAST_AGENT_MODEL_STORAGE_KEY, selection.modelKey);

    if (selection.effort) {
      localStorage.setItem(LAST_AGENT_EFFORT_STORAGE_KEY, selection.effort);
    } else {
      localStorage.removeItem(LAST_AGENT_EFFORT_STORAGE_KEY);
    }
  } catch {
    // Ignore storage access errors (private mode, blocked storage, etc.)
  }
}

function EmptyConversation({
  canSend,
  hasSchema,
  onPrompt,
  projectId,
}: {
  canSend: boolean;
  /** False for a project without entities yet: the chat suggests how to design them. */
  hasSchema: boolean;
  onPrompt: (prompt: string) => Promise<boolean>;
  projectId: string;
}): JSX.Element {
  const { data, isLoading } = useSWR<AgentProfile>(paths(projectId).agentProfile(), fetcher);
  // Pick once the profile resolves so the greeting never flashes from a
  // generic salute to a personalized one.
  const greeting = useMemo(() => {
    if (isLoading) {
      return null;
    }

    return pickGreeting(data?.preferredName ?? null);
    // Keyed on the name, not the whole profile: saving a suggestion change must not pick a new greeting.
  }, [data?.preferredName, isLoading]);

  return (
    <div className="fk:flex fk:flex-col fk:items-center fk:gap-6 fk:pb-2 fk:text-center">
      <h2 className="fk:text-2xl fk:font-semibold">{greeting ?? '\u00A0'}</h2>
      <StarterPanel canSend={canSend} onPrompt={onPrompt} projectId={projectId} />
      {hasSchema ? null : <EmptySchemaPrompts canSend={canSend} onPrompt={onPrompt} projectId={projectId} />}
    </div>
  );
}

/** A project with no entities and no starter: ways to get a schema from the agent. */
function EmptySchemaPrompts({
  canSend,
  onPrompt,
  projectId,
}: {
  canSend: boolean;
  onPrompt: (prompt: string) => Promise<boolean>;
  projectId: string;
}): JSX.Element | null {
  // Shares the StarterPanel request; a project with a starter shows its progress there instead.
  const { data, error } = useSWR<{ starter: unknown }>(starterPath(projectId), fetcher, { revalidateOnFocus: false });
  const suggestions = usePromptSuggestions(projectId, 'empty-schema', EMPTY_STARTER_PROMPTS);
  const { projectSummaries } = useConfig();
  // A project created outside Studio (Dashboard, CLI) never saw the new-project flow's starter choice.
  const offerStarter =
    error === undefined && canApplyStarter(projectSummaries.find((project) => project.id === projectId)?.role);

  if ((data === undefined && error === undefined) || data?.starter) {
    return null;
  }

  if (!offerStarter && suggestions.visible.length === 0) {
    return null;
  }

  return (
    <div className="fk:mx-auto fk:flex fk:w-full fk:max-w-2xl fk:flex-col fk:items-center fk:gap-3">
      <p className="fk:text-sm fk:text-muted-foreground">This project has no schema yet. Start with:</p>
      {offerStarter ? <StarterOffer projectId={projectId} /> : null}
      {suggestions.visible.length > 0 ? (
        <>
          {offerStarter ? <p className="fk:text-sm fk:text-muted-foreground">Or ask the agent:</p> : null}
          <StarterPrompts canSend={canSend} onPrompt={onPrompt} suggestions={suggestions} />
        </>
      ) : null}
    </div>
  );
}

export function AgentChatPage(): JSX.Element {
  const { api, projectId } = useProjectApi();
  const { currentProject, projectSummaries } = useConfig();
  const { chatId } = useParams<{ chatId: string }>();
  const navigate = useNavigate();
  const location = useLocation();
  const agentBase = useAgentBasePath();
  const { mutate: globalMutate } = useSWRConfig();
  const { data: toolsData } = useSWR<ToolsResponse>(projectId ? paths(projectId).tools() : null, fetcher);
  const { data: rawChatDetail } = useSWR<AgentChatDetail>(
    projectId && chatId ? paths(projectId).agentChat(chatId) : null,
    fetcher
  );
  const seededDetailRef = useRef<{ [chatId: string]: AgentChatDetail }>({});

  function resolveDetail(detail: AgentChatDetail | undefined): AgentChatDetail | undefined {
    return resolveSeededChatDetail(seededDetailRef.current, chatId, detail);
  }

  const chatDetail = resolveDetail(rawChatDetail);
  const { data: localAgentsData } = useSWR<LocalAgentsResponse>(
    projectId && hasLocalAgents() ? localAgentPaths(projectId).agents() : null,
    fetcher
  );
  // A chat can be on this computer and on Flexkit at once. Which copy opens depends on who wrote last (see
  // `prefersLocalCopy`), whichever id the address names: a link from the hosted Studio, or a search result,
  // names the copy on Flexkit.
  const localView = chatId !== undefined && isLocalChatId(chatId);
  const { data: localChatsData } = useSWR<{ chats: AgentChat[] }>(
    projectId && chatId && hasLocalAgents() ? localAgentPaths(projectId).chats() : null,
    fetcher
  );
  // The copy on Flexkit of the local chat that is open; a chat kept on this computer has none.
  const { data: savedCopy } = useSWR<AgentChatDetail>(
    projectId && chatId && localView ? paths(projectId).agentChat(platformChatId(chatId)) : null,
    fetcher,
    { shouldRetryOnError: false }
  );
  const savedChat = localView ? savedCopy?.chat : chatDetail?.chat;
  // In a chat on Flexkit, wait for the chat itself before deciding: without it every local copy would win.
  let viewId: string | null = null;

  if (chatId && localView && chatDetail) {
    // The open local chat is the freshest word on itself; the list may lag a turn behind.
    viewId = prefersLocalCopy(chatDetail.chat, savedChat ?? null) ? chatId : platformChatId(chatId);
  } else if (chatId && !localView && savedChat) {
    viewId = openableChatId(chatId, localChatsData?.chats, savedChat);
  }

  useEffect(() => {
    if (chatId && viewId && viewId !== chatId) {
      navigate(`${agentBase}/chats/${viewId}`, { replace: true });
    }
  }, [agentBase, chatId, viewId, navigate]);

  // Every chat offers the platform's models and, in the desktop app, the local agents: a chat continues
  // where the picked model runs. A cloud model continues a local chat's copy on Flexkit, which is checked
  // when the message is sent.
  const models = useMemo(
    () => [...(toolsData?.tools.models ?? []), ...getLocalAgentModels(localAgentsData?.agents)],
    [localAgentsData, toolsData]
  );
  const [selectedModelKey, setSelectedModelKey] = useState<string | null>(null);
  // Create Image stays on for the chat it was turned on in until the user turns it off.
  const [imageMode, setImageMode] = useState<AgentImageRequest | null>(null);
  const imageModeChatIdRef = useRef(chatId);
  /** The chat this page just started: moving into it from the new-chat screen keeps the mode. */
  const startedChatIdRef = useRef<string | null>(null);

  useEffect(() => {
    const previous = imageModeChatIdRef.current;
    const isStartedChat = previous === undefined && chatId !== undefined && chatId === startedChatIdRef.current;

    if (previous !== chatId && !isStartedChat) {
      setImageMode(null);
    }

    imageModeChatIdRef.current = chatId;
  }, [chatId]);
  const [selectedEffort, setSelectedEffort] = useState<string | null>(null);
  // The chat's model id when Auto was last picked, so the selector only leaves
  // Auto once the chat reports a model the routed turn chose.
  const autoPickedOnModelIdRef = useRef<string | null>(null);
  const [rememberedModel, setRememberedModel] = useState<ModelSelection | null>(readLastAgentModel);
  const [sending, setSending] = useState(false);
  const sendingRef = useRef(false);
  const [pendingMessage, setPendingMessage] = useState<(PendingMessage & { chatId: string | undefined }) | null>(null);
  const visiblePendingMessage = pendingMessage && pendingMessage.chatId === chatId ? pendingMessage : undefined;
  const [pendingFollowUp, setPendingFollowUp] = useState<(PendingMessage & { chatId: string }) | null>(null);
  const [questionAnsweredSignal, setQuestionAnsweredSignal] = useState<QuestionAnsweredSignal | null>(null);
  const visiblePendingFollowUp = pendingFollowUp && pendingFollowUp.chatId === chatId ? pendingFollowUp : undefined;
  const [sendError, setSendError] = useState<string | null>(null);
  const chatModelId = chatDetail?.chat.modelId ?? null;
  const awaitingChatModel = Boolean(chatId) && chatDetail === undefined;
  // A stored id the catalog no longer lists is kept as-is so the chat keeps sending it.
  const chatSelection = useMemo(
    () =>
      parseModelSelection(chatModelId, models) ??
      // A local agent that is not on this computer (or the hosted Studio, which has none) is no pick at all:
      // the chat goes on with the usual model.
      (chatModelId && !isLocalModelId(chatModelId) ? { effort: null, modelKey: chatModelId } : null),
    [chatModelId, models]
  );
  // The API lists Auto first, so a new chat starts on Auto.
  const defaultModelKey = useMemo(() => {
    const model = models.find((item) => !item.deprecated);

    return model ? getModelKey(model) : null;
  }, [models]);
  const lastUsed = useMemo(() => {
    const model = findModelByKey(models, rememberedModel?.modelKey ?? null);

    return rememberedModel && model && !model.deprecated ? rememberedModel : null;
  }, [models, rememberedModel]);
  const { effort, modelKey } = resolveComposerSelection({
    awaitingChatModel,
    chatSelection,
    defaultModelKey,
    lastUsed,
    selectedEffort,
    selectedModelKey,
  });
  const modelId = modelKey ? formatModelSelection({ effort, modelKey }, models) : null;
  const modelPending = awaitingChatModel && !selectedModelKey;

  useEffect(() => {
    // Kept for as long as this chat is open: the page may be shown anew more than once while it loads.
    const kept = keptSelection.current?.chatId === chatId ? keptSelection.current : null;

    keptSelection.current = kept;
    autoPickedOnModelIdRef.current = null;
    setSelectedModelKey(kept?.modelKey ?? null);
    setSelectedEffort(kept?.effort ?? null);
    setSendError(null);
  }, [chatId]);

  // Auto resolves to a concrete model on the next routed turn and the chat
  // keeps it; once the chat reports that choice, the selector shows it
  // instead of staying on Auto. The chat's model at the time Auto was picked
  // is not that choice: an existing chat already reports its stored model, and
  // snapping back to it would make Auto impossible to pick for later turns.
  useEffect(() => {
    if (
      selectedModelKey === AUTO_MODEL_KEY &&
      chatModelId &&
      chatModelId !== AUTO_MODEL_KEY &&
      chatModelId !== autoPickedOnModelIdRef.current
    ) {
      setSelectedModelKey(null);
      setSelectedEffort(null);
    }
  }, [chatModelId, selectedModelKey]);

  function rememberModel(next: ModelSelection): void {
    setRememberedModel(next);
    writeLastAgentModel(next);
  }

  function handleModelChange(nextModelKey: string): void {
    keptSelection.current = null;
    autoPickedOnModelIdRef.current = nextModelKey === AUTO_MODEL_KEY ? chatModelId : null;
    setSelectedModelKey(nextModelKey);
    // The new model's default effort applies until the user picks one.
    setSelectedEffort(null);
    rememberModel({ effort: null, modelKey: nextModelKey });
  }

  function handleEffortChange(nextEffort: string): void {
    setSelectedEffort(nextEffort);

    if (modelKey) {
      rememberModel({ effort: nextEffort, modelKey });
    }
  }

  // A new project whose owner described the business opens with that
  // description as the first message. Clear the navigation state first, so
  // going back to this page or reloading it never sends it again.
  const onboardingPrompt = (location.state as OnboardingNavigationState | null)?.onboardingPrompt;
  const handledPromptKeyRef = useRef<string | null>(null);
  // A first message that failed to send goes back into the composer, so it is not lost.
  const [promptToRestore, setPromptToRestore] = useState<string | null>(null);

  useEffect(() => {
    if (
      !onboardingPrompt ||
      handledPromptKeyRef.current === location.key ||
      chatId ||
      !projectId ||
      !api ||
      // Wait for the model catalog, so the first turn uses the remembered or default model.
      !toolsData ||
      modelPending ||
      sendingRef.current
    ) {
      return;
    }

    handledPromptKeyRef.current = location.key;
    navigate(location.pathname, { replace: true, state: null });
    void handleSend(onboardingPrompt, []).catch((error: unknown) => {
      setPromptToRestore(onboardingPrompt);
      setSendError(error instanceof Error ? error.message : 'Failed to send the message.');
    });
    // handleSend is redeclared every render; the guards above make this run once per navigation.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, chatId, location.key, modelPending, onboardingPrompt, projectId, toolsData]);

  // A prompt another app prepared (e.g. "Ask the agent" on a Schema mismatch)
  // is typed into the composer, not sent: the user reads it and decides.
  const composerPrompt = (location.state as OnboardingNavigationState | null)?.composerPrompt;

  useEffect(() => {
    if (!composerPrompt || chatId) {
      return;
    }

    navigate(location.pathname, { replace: true, state: null });
    setPromptToRestore(composerPrompt);
  }, [chatId, composerPrompt, location.pathname, navigate]);

  if (!projectId || !api) {
    return (
      <div className="fk:flex fk:h-full fk:items-center fk:justify-center fk:text-sm fk:text-muted-foreground">
        Select a project to chat with the agent.
      </div>
    );
  }

  const chatApi = api;
  const chatProjectId = projectId;
  const projectName =
    currentProject?.title ?? projectSummaries.find((project) => project.id === projectId)?.name ?? 'your project';
  // A new chat greets in the middle of the page, ChatGPT-style; the first
  // send (a pending message) moves the composer down to its usual place.
  const isNewChat = !chatId && !visiblePendingMessage;
  const turnInProgress = Boolean(chatDetail && splitLiveTurn(chatDetail.messages).live);

  async function sendFollowUp(
    targetChatId: string,
    text: string,
    attachments: AgentChatAttachment[],
    imageGeneration?: AgentImageRequest
  ): Promise<void> {
    setPendingFollowUp({ attachments, chatId: targetChatId, text });

    try {
      const result = await chatApi.sendAgentChatFollowUp(targetChatId, {
        attachments,
        content: text,
        imageGeneration,
        modelId,
      });

      // The message answered the question the turn waited on: resume the live stream so the
      // card shows the reply, and refresh the turn status (no longer awaiting).
      if ('question' in result) {
        setQuestionAnsweredSignal({ messageId: result.question.chatMessageId });
        await globalMutate(paths(chatProjectId).agentChat(targetChatId));

        return;
      }

      await showSentMessage(targetChatId, result);
    } finally {
      setPendingFollowUp(null);
    }
  }

  /** Puts a message the platform stored (a started turn, or a follow-up waiting for one) into the chat at once. */
  async function showSentMessage(
    targetChatId: string,
    result: { followUp: { message: AgentChatMessage } } | { turn: AgentChatTurn }
  ): Promise<void> {
    await globalMutate<AgentChatDetail>(
      paths(chatProjectId).agentChat(targetChatId),
      (current) => {
        const base = getSeedBaseDetail(
          mergeChatDetail(seededDetailRef.current[targetChatId], current),
          null,
          rawChatDetail,
          targetChatId,
          modelId,
          'turn' in result ? result.turn.userMessage.createdAt : result.followUp.message.createdAt
        );
        const next =
          'turn' in result
            ? appendTurnToDetail(base, result.turn)
            : appendMessageToDetail(base, result.followUp.message);
        seededDetailRef.current[targetChatId] = next;

        return next;
      },
      { revalidate: false }
    );
  }

  // A plugin connected from a connect card: the agent continues in a new turn that can use it.
  const pluginConnect = {
    onConnected: async (pluginId: string): Promise<void> => {
      if (!chatId) {
        return;
      }

      const targetChatId = chatId;

      try {
        await showSentMessage(targetChatId, await chatApi.announcePluginConnected(targetChatId, pluginId));
      } catch (error) {
        setSendError(error instanceof Error ? error.message : 'The agent could not continue after the connection.');
      }
    },
  };

  /**
   * Sends a message. `imageRequest` overrides the composer's Create Image mode
   * for this one message (an image card's "Try with"); null sends a plain message.
   */
  async function handleSend(
    text: string,
    attachments: AgentChatAttachment[],
    options: { imageRequest?: AgentImageRequest | null } = {}
  ): Promise<void> {
    const fromComposer = options.imageRequest === undefined;
    const imageGeneration = toImageGeneration(fromComposer ? imageMode : options.imageRequest);
    const afterSend = (): void => {
      if (fromComposer && imageMode) {
        setImageMode(getImageModeAfterSend(imageMode));
      }
    };

    // Reject rather than resolve so the composer does not treat a duplicate
    // submit as a successful send and clear the attachments of the in-flight one.
    if (sendingRef.current) {
      throw new Error('A message is already being sent.');
    }

    // Create Image starts a turn of its own; it cannot steer or wait behind the running one.
    if (imageGeneration && chatDetail && (turnInProgress || getNextQueuedMessage(chatDetail.messages))) {
      const message = 'Create image starts a new turn. Wait for the agent to finish, or stop it, and send again.';

      setSendError(message);
      throw new Error(message);
    }

    if (modelPending) {
      throw new Error('This chat is still loading.');
    }

    sendingRef.current = true;
    setSending(true);
    setSendError(null);

    // During a turn the message is a follow-up: stored at once, then either
    // steering the running turn or starting the next one. A queued follow-up
    // that has not started yet goes first, so the new message cannot jump
    // the queue or race the auto-start.
    const queuedBeforeThis = chatDetail ? getNextQueuedMessage(chatDetail.messages) : null;

    if (chatId && (turnInProgress || queuedBeforeThis)) {
      try {
        if (!turnInProgress && queuedBeforeThis) {
          // The auto-start may have won the race; either way a turn is now running.
          await chatApi.startQueuedAgentChatMessage(chatId, queuedBeforeThis.id).catch(() => undefined);
        }

        await sendFollowUp(chatId, text, attachments, imageGeneration);
        afterSend();
      } catch (error) {
        setSendError(error instanceof Error ? error.message : 'Failed to send the message.');
        throw error;
      } finally {
        sendingRef.current = false;
        setSending(false);
      }

      return;
    }

    setPendingMessage({ attachments, chatId, text });

    // Only explicit picks in the selector are remembered (see handleModelChange);
    // what a chat happened to run on, including a routed Auto choice, is not.
    try {
      // A new chat is created and its first message sent by one request: the
      // second round trip (and its auth) used to cost about half a second.
      // The chat continues where the picked model runs: on Flexkit or on this computer.
      // Images are made by Flexkit's image models, so a cloud model takes a Create Image message. The local
      // agent stays picked for the message after it.
      const imageByCloud = imageGeneration !== undefined && isLocalModelId(modelId);
      const sendModelId = imageByCloud
        ? formatModelSelection({ effort: null, modelKey: AUTO_MODEL_KEY }, models)
        : modelId;
      const target = chatId ? chatSendTarget(chatId, sendModelId) : null;

      if (target?.moves === 'to-cloud') {
        const saved = await fetcher<AgentChatDetail>(paths(chatProjectId).agentChat(target.chatId)).catch(() => null);

        if (!isSavedCopyCurrent(chatDetail, saved)) {
          throw new Error(
            'A cloud model continues the copy of this chat on Flexkit, and that copy is not up to date. If you just sent a message, try again in a moment. If this project keeps local chats on this computer, pick a local agent.'
          );
        }
      }

      const started = target
        ? {
            chat: null,
            turn: await chatApi.sendAgentChatMessage(target.chatId, {
              attachments,
              content: text,
              imageGeneration,
              modelId: sendModelId,
              // A local agent is handed what was said so far, and the app keeps it with the chat.
              ...(target.moves === 'to-local'
                ? { history: chatDetail?.messages ?? [], title: chatDetail?.chat.title ?? null }
                : {}),
            }),
          }
        : await chatApi.startAgentChat({ attachments, content: text, imageGeneration, modelId: sendModelId });
      afterSend();
      const { chat, turn } = started;

      if (chat) {
        startedChatIdRef.current = chat.id;
      }
      const targetChatId = target?.chatId ?? chat!.id;

      // Before the seed below: it can already open the chat under its other id.
      if (imageByCloud && targetChatId !== chatId && modelKey) {
        // The chat opens under another id, which would reset the picker: the local agent stays picked.
        keptSelection.current = { chatId: targetChatId, effort, modelKey };
      }

      // Seed the confirmed turn without waiting for another network round trip.
      // Keep a local overlay so an in-flight GET that started before POST cannot
      // replace this seed with a snapshot that omits the new messages.
      await globalMutate<AgentChatDetail>(
        paths(chatProjectId).agentChat(targetChatId),
        (current) => {
          const next = appendTurnToDetail(
            getSeedBaseDetail(
              mergeChatDetail(seededDetailRef.current[targetChatId], current),
              chat,
              rawChatDetail,
              targetChatId,
              sendModelId,
              turn.userMessage.createdAt
            ),
            turn
          );
          // A chat that moved is opened under its other id: it says at once who writes now, so the page
          // does not go back to the copy it came from.
          const seeded = target?.moves
            ? {
                ...next,
                chat: {
                  ...next.chat,
                  id: targetChatId,
                  lastMessageAt: turn.userMessage.createdAt,
                  modelId: sendModelId,
                },
              }
            : next;

          seededDetailRef.current[targetChatId] = seeded;

          return seeded;
        },
        { revalidate: false }
      );
      // Navigate before clearing the pending message so the conversation is
      // never left without a chat or a pending turn between the two updates.
      if (chat) {
        navigate(`${agentBase}/chats/${chat.id}`);
      } else if (target?.moves) {
        // The list of chats on this computer has a new or newer entry.
        void globalMutate(localAgentPaths(chatProjectId).chats());
        navigate(`${agentBase}/chats/${targetChatId}`, { replace: true });
      }

      setPendingMessage(null);
    } catch (error) {
      setPendingMessage(null);
      setSendError(error instanceof Error ? error.message : 'Failed to send the message.');
      throw error;
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  }

  async function handleStop(): Promise<void> {
    if (!chatId) {
      return;
    }

    try {
      await chatApi.stopAgentChat(chatId);
    } catch (error) {
      setSendError(error instanceof Error ? error.message : 'Failed to stop the turn.');
    } finally {
      await globalMutate(paths(chatProjectId).agentChat(chatId));
    }
  }

  const imageActions: GeneratedImageActions = {
    onEdit: ({ artifactId, model }) => {
      setImageMode((current) => ({
        ...current,
        ...toReusedImageRequest({ model, sourceArtifactId: artifactId }),
      }));
      setSendError(null);
      document.querySelector<HTMLTextAreaElement>('textarea[name="message"]')?.focus();
    },
    onRetry: ({ aspectRatio, model, modelName }) => {
      // Like the composer: one send at a time.
      if (sendingRef.current || modelPending) {
        return;
      }

      void handleSend(`Create this image again with ${modelName}.`, [], {
        imageRequest: toReusedImageRequest({ aspectRatio, model }),
      }).catch((error: unknown) =>
        setSendError(error instanceof Error ? error.message : 'Failed to send the message.')
      );
    },
  };

  return (
    <GeneratedImageActionsContext.Provider value={imageActions}>
      <PromptInputProvider>
        <ComposerDraftSync draftKey={getComposerDraftKey(chatProjectId, chatId)} />
        <ComposerRestore onRestored={setPromptToRestore} text={promptToRestore} />
        <div className="fk:flex fk:h-full fk:min-h-0 fk:flex-col fk:gap-2">
          <div className="fk:mb-2 fk:flex fk:shrink-0 fk:items-start fk:gap-2">
            <Tooltip>
              <TooltipTrigger asChild>
                <SidebarTrigger className="fk:-ml-1 fk:h-4 fk:w-4" />
              </TooltipTrigger>
              <TooltipContent>Toggle Sidebar</TooltipContent>
            </Tooltip>
            <Separator orientation="vertical" className="fk:mt-1 fk:h-4" />
            <div className="fk:flex fk:flex-1 fk:items-center fk:gap-2">
              <h1 className="fk:truncate fk:text-lg fk:font-semibold fk:leading-none fk:tracking-tight">
                {chatId ? (chatDetail?.chat.title?.trim() ?? 'Chat') : 'Agent'}
              </h1>
            </div>
          </div>
          <div className="fk:flex fk:min-h-0 fk:flex-1 fk:gap-4">
            <div
              className={cn(
                'fk:flex fk:min-h-0 fk:min-w-0 fk:flex-1 fk:flex-col fk:gap-3',
                isNewChat && 'fk:justify-center fk:pb-[12vh]'
              )}
            >
              {!isNewChat ? (
                // One element type for the pending and the loaded chat, so the
                // status line survives the navigation after the chat is created.
                <ChatApprovalContext.Provider value>
                  <PluginConnectContext.Provider value={pluginConnect}>
                    <ChatConversation
                      api={chatApi}
                      chatId={chatId ?? null}
                      pendingFollowUp={visiblePendingFollowUp}
                      pendingMessage={visiblePendingMessage}
                      projectId={projectId}
                      questionAnsweredSignal={questionAnsweredSignal}
                      resolveDetail={resolveDetail}
                    />
                  </PluginConnectContext.Provider>
                </ChatApprovalContext.Provider>
              ) : (
                <EmptyConversation
                  canSend={!sending && !modelPending}
                  hasSchema={
                    currentProject ? currentProject.schema.some((entity) => !entity.name.startsWith('_')) : true
                  }
                  onPrompt={(prompt) =>
                    handleSend(prompt, []).then(
                      () => true,
                      (error: unknown) => {
                        setSendError(error instanceof Error ? error.message : 'Failed to send the message.');

                        return false;
                      }
                    )
                  }
                  projectId={chatProjectId}
                />
              )}
              <div className="fk:shrink-0 fk:pb-3">
                {chatId ? (
                  <MonitorChips
                    api={chatApi}
                    chatId={chatId}
                    projectId={projectId}
                    sending={sending || modelPending}
                    onTurnIntoAutomation={(monitor) => {
                      // Like the composer: one send at a time.
                      if (sendingRef.current || modelPending) {
                        return;
                      }

                      void handleSend(`Turn the monitor “${monitor.description}” into an automation.`, []).catch(
                        (error: unknown) =>
                          setSendError(error instanceof Error ? error.message : 'Failed to send the message.')
                      );
                    }}
                  />
                ) : null}
                {sendError ? (
                  <p className="fk:mx-auto fk:mb-2 fk:max-w-4xl fk:text-xs fk:text-destructive">{sendError}</p>
                ) : null}
                <ChatComposer
                  api={chatApi}
                  effort={effort}
                  imageMode={imageMode}
                  modelKey={modelKey}
                  modelPending={modelPending}
                  models={models}
                  sending={sending}
                  streaming={turnInProgress}
                  onEffortChange={handleEffortChange}
                  onError={setSendError}
                  onImageModeChange={setImageMode}
                  onModelChange={handleModelChange}
                  onSend={handleSend}
                  onStop={handleStop}
                  placeholder={
                    turnInProgress
                      ? 'Add context or steer the agent...'
                      : imageMode
                        ? isLocalModelId(modelId)
                          ? 'Describe the image. A cloud model on Flexkit creates it...'
                          : getImageModePlaceholder(imageMode)
                        : `Ask Flexkit anything about ${projectName}...`
                  }
                />
              </div>
            </div>
          </div>
        </div>
      </PromptInputProvider>
    </GeneratedImageActionsContext.Provider>
  );
}
