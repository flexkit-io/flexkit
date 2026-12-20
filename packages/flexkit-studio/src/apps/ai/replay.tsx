import { createResumableUiStream, LegacyStreamError } from './resumable-stream';
import type { JSX } from 'react';
import type { TextUIPart, UIMessage, UIMessageChunk } from 'ai';
import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { parseJsonEventStream, readUIMessageStream, uiMessageChunkSchema } from 'ai';
import {
  BookOpenIcon,
  BotIcon,
  CheckCircle2Icon,
  CheckIcon,
  ChevronDownIcon,
  CircleSlashIcon,
  CloudUploadIcon,
  CornerDownRightIcon,
  DatabaseZapIcon,
  DownloadIcon,
  FileTextIcon,
  GlobeIcon,
  HistoryIcon,
  LibraryIcon,
  LinkIcon,
  LoaderCircle,
  MessageCircleQuestionIcon,
  MessageSquareIcon,
  SendIcon,
  ShieldCheckIcon,
  ShieldIcon,
  TriangleAlertIcon,
  XCircleIcon,
  XIcon,
} from 'lucide-react';
import { useConfig } from '../../core/config/config-context';
import { getDesktop } from '../../core/desktop';
import { Link } from 'react-router-dom';
import { Button, MessageResponse, Sources, SourcesContent, SourcesTrigger } from '../../ui';
import { decideLocalApproval } from './local-agents/api';
import type { LocalApprovalData, LocalCommandSummary, LocalWebData } from './local-agents/api';
import useSWR from 'swr';
import { createApiClient, fetcher, paths } from './api';
import { ApprovalCard } from './approval-card';
import { GeneratedImagePart } from './generated-image-part';
import {
  type DecidedApprovals,
  messageHasPendingMutationApproval,
  settlePendingMutationApprovals,
} from './approval-parts';
import { type AnswerQuestion, QuestionCard } from './question-card';
import { messageHasPendingUserQuestion } from './question-parts';

export {
  getMutationApprovalIds,
  getPendingMutationApprovalIds,
  messageHasPendingMutationApproval,
} from './approval-parts';
export { messageHasPendingUserQuestion } from './question-parts';
export type { DecidedApprovals } from './approval-parts';
import { lazy, Suspense } from 'react';
const LazyRunSpecPart = lazy(() => import('./spec-renderer').then((module) => ({ default: module.RunSpecPart })));
function RunSpecPart(props: React.ComponentProps<typeof LazyRunSpecPart>) {
  return (
    <Suspense fallback={null}>
      <LazyRunSpecPart {...props} />
    </Suspense>
  );
}
import {
  getPartData,
  getRollingStatusError,
  isHiddenReplayPart,
  isJevAutoApproved,
  isRollingStatusPartType,
} from './status-label';
import type { DataPart } from '@flexkit/agent-protocol';
import type { AutomationApproval, AutomationRun } from './types';
import { watchSchemaDeployment } from './schema-deploy-watch';
import { MessageAttachments } from './agent/attachments';
import { getKnowledgeSourcePath, groupCitationsBySource, summarizeKnowledgeSearch } from './knowledge-parts';
import { getAgentChatPath, summarizeChatSearch, uniquePastChats } from './past-chat-parts';
import { getAutomationRunPath, getRunStatusLabel, summarizeRunSearch, uniquePastRuns } from './past-run-parts';
import { MonitorEventCard } from './agent/monitor-parts';
import { PluginConnectCard } from './agent/plugin-connect-card';

export {
  getLiveStatusLabel,
  getPartData,
  getRollingStatusError,
  isHiddenReplayPart,
  isRollingStatusPartType,
} from './status-label';

export function useProjectApi(): { api: ReturnType<typeof createApiClient> | null; projectId: string | undefined } {
  const { currentProjectId } = useConfig();
  const api = useMemo(() => (currentProjectId ? createApiClient(currentProjectId) : null), [currentProjectId]);

  return { api, projectId: currentProjectId };
}

export interface ReplayMetadata {
  model?: string;
}

/**
 * Parts streamed by the platform, derived from the shared protocol schema; the
 * index signature keeps `UIMessage` happy with parts this build does not know.
 */
export interface ReplayDataParts extends DataPart {
  [key: string]: unknown;
}

interface ReplayTools {
  [key: string]: {
    input: unknown;
    output: unknown | undefined;
  };
}

export type ReplayMessage = UIMessage<ReplayMetadata, ReplayDataParts, ReplayTools>;
export type ReplayMessagePart = ReplayMessage['parts'][number];
export type RunStreamStatus = 'streaming' | 'paused' | 'finished' | 'error' | 'unavailable';
/** The persisted record status backing a stream (automation run or chat turn). */
export type RunRecordStatus = AutomationRun['status'];
type ConsumeOnceResult = 'finished' | 'incomplete' | 'unavailable';

const MAX_STREAM_ATTEMPTS = 5;
export const STREAM_RETRY_DELAY_MS = 2000;
const REPLAY_RENDER_INTERVAL_MS = 120;
const JSON_RENDER_SPEC_PART_TYPE = 'data-spec';

export interface RunReplayActions {
  /** A proposal was decided here or seen decided elsewhere; `status` lets the replay keep its card mounted. */
  onApprovalDecided: (_approvalId?: string, _status?: AutomationApproval['status']) => void;
  /** Answers a question the live chat turn waits on, then resumes the stream; absent where nothing can be answered. */
  answerQuestion?: AnswerQuestion;
}

export const RunReplayActionsContext = createContext<RunReplayActions | null>(null);
export const ChatApprovalContext = createContext(false);

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function isAbortError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }

  return error.name === 'AbortError' || error.message.toLowerCase().includes('aborted');
}

function hasRenderableParts(parts: ReplayMessagePart[]): boolean {
  return parts.some((part) => !isHiddenReplayPart(part));
}

function getMarkerIds(messages: ReplayMessage[]): Set<string> {
  const markerIds = new Set<string>();

  for (const message of messages) {
    for (const part of message.parts) {
      if (part.type === 'data-user-message' && part.id) {
        markerIds.add(part.id);
      }
    }
  }

  return markerIds;
}

function splitSessionMessages(messages: ReplayMessage[]): ReplayMessage[] {
  const markerIds = getMarkerIds(messages);
  const result: ReplayMessage[] = [];

  for (const message of messages) {
    if (message.role === 'user') {
      if (!markerIds.has(message.id)) {
        result.push(message);
      }

      continue;
    }

    if (message.role !== 'assistant') {
      result.push(message);

      continue;
    }

    let parts: ReplayMessagePart[] = [];
    let chunkIndex = 0;

    const flush = (): void => {
      if (hasRenderableParts(parts)) {
        result.push({ ...message, id: `${message.id}-${chunkIndex.toString()}`, parts });
      }

      chunkIndex++;
      parts = [];
    };

    for (const part of message.parts) {
      if (part.type === 'data-user-message') {
        const data = getPartData<ReplayDataParts['user-message']>(part);

        flush();
        result.push({
          id: part.id ?? crypto.randomUUID(),
          parts: data.parts as ReplayMessagePart[],
          role: 'user',
        });

        continue;
      }

      parts.push(part);
    }

    flush();
  }

  return result;
}

export function useSessionMessages(messages: ReplayMessage[]): ReplayMessage[] {
  return useMemo(() => splitSessionMessages(messages), [messages]);
}

export function isTerminalRunStatus(status: RunRecordStatus | null | undefined): boolean {
  return status === 'success' || status === 'failed' || status === 'cancelled' || status === 'skipped';
}

function shouldPauseStreamForApproval({
  latestMessage,
  recordStatus,
  suppressApprovalPause,
}: {
  latestMessage: ReplayMessage | undefined;
  recordStatus: RunRecordStatus | null | undefined;
  suppressApprovalPause: boolean;
}): boolean {
  if (isTerminalRunStatus(recordStatus)) {
    return false;
  }

  // After a local approval decision the run/stream can still look suspended
  // until the workflow hook resumes — keep reconnecting in that case.
  if (suppressApprovalPause) {
    return false;
  }

  // The run record is authoritative once execution has resumed. A stale
  // pending data-mutation-approval part can linger in the replay until the
  // next workflow step writes an updated status.
  if (recordStatus === 'running') {
    return false;
  }

  if (recordStatus === 'awaiting_approval') {
    return true;
  }

  // Fall back to the stream part when the run record hasn't caught up yet.
  return messageHasPendingMutationApproval(latestMessage) || messageHasPendingUserQuestion(latestMessage);
}

/** A single UI parser remains alive across approval waits and reconnects. */
export function useRunStream(
  streamApi: string,
  options?: {
    decidedApprovals?: DecidedApprovals;
    recordStatus?: RunRecordStatus | null;
    resumeToken?: number;
    suppressApprovalPause?: boolean;
  }
): { message: ReplayMessage | undefined; status: RunStreamStatus } {
  const [legacy, setLegacy] = useState(false);
  const fallback = useLegacyRunStream(legacy ? streamApi : '', options);
  const [message, setMessage] = useState<ReplayMessage>();
  const [status, setStatus] = useState<RunStreamStatus>('streaming');
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const wakeRef = useRef<EventTarget | null>(null);
  if (!wakeRef.current) wakeRef.current = new EventTarget();
  const wake = wakeRef.current;
  // A local approval decision bumps resumeToken after setting
  // suppressApprovalPause; re-read the pause state now rather than after the
  // retry delay, so the run resumes as soon as the user decides.
  const resumeToken = options?.resumeToken;
  useEffect(() => {
    wake.dispatchEvent(new Event('wake'));
  }, [resumeToken, wake]);
  useEffect(() => {
    setLegacy(false);
    setMessage(undefined);
    if (!streamApi) {
      setStatus('unavailable');
      return;
    }
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let latest: ReplayMessage | undefined;
    const flush = () => {
      timer = undefined;
      if (latest && !abort.signal.aborted) setMessage({ ...latest });
    };
    const stream = createResumableUiStream({
      url: streamApi,
      signal: abort.signal,
      state: () => ({
        terminal: isTerminalRunStatus(optionsRef.current?.recordStatus),
        paused: shouldPauseStreamForApproval({
          latestMessage: latest,
          recordStatus: optionsRef.current?.recordStatus,
          suppressApprovalPause: optionsRef.current?.suppressApprovalPause ?? false,
        }),
      }),
      onState: (next) => {
        if (!abort.signal.aborted) setStatus(next);
      },
      wake,
    });
    void (async () => {
      try {
        for await (const current of readUIMessageStream<ReplayMessage>({ stream, terminateOnError: true })) {
          latest = current;
          if (!timer) timer = setTimeout(flush, REPLAY_RENDER_INTERVAL_MS);
        }
        flush();
      } catch (error) {
        if (abort.signal.aborted) return;
        if (error instanceof LegacyStreamError) setLegacy(true);
        else {
          console.error('Run stream error', error);
          setStatus('error');
        }
      }
    })();
    return () => {
      abort.abort();
      if (timer) clearTimeout(timer);
    };
  }, [streamApi, wake]);
  if (legacy) return fallback;
  return {
    message: message ? settlePendingMutationApprovals(message, options?.decidedApprovals ?? {}) : undefined,
    status,
  };
}

function useLegacyRunStream(
  streamApi: string,
  options?: {
    /** Decisions known to this client, applied to stale pending parts while the stream rebuilds. */
    decidedApprovals?: DecidedApprovals;
    recordStatus?: RunRecordStatus | null;
    resumeToken?: number;
    suppressApprovalPause?: boolean;
  }
): {
  message: ReplayMessage | undefined;
  status: RunStreamStatus;
} {
  const [message, setMessage] = useState<ReplayMessage>();
  const [status, setStatus] = useState<RunStreamStatus>('streaming');
  const recordStatus = options?.recordStatus;
  const resumeToken = options?.resumeToken ?? 0;
  const decidedApprovalsRef = useRef(options?.decidedApprovals ?? {});
  decidedApprovalsRef.current = options?.decidedApprovals ?? {};
  // Read via ref so clearing the post-decide suppress window does not abort a
  // healthy reconnect the way resetting resumeToken would.
  const suppressApprovalPauseRef = useRef(options?.suppressApprovalPause ?? false);
  suppressApprovalPauseRef.current = options?.suppressApprovalPause ?? false;
  const streamApiRef = useRef(streamApi);
  const messageRef = useRef(message);
  messageRef.current = message;

  useEffect(() => {
    const streamChanged = streamApiRef.current !== streamApi;
    streamApiRef.current = streamApi;

    if (!streamApi) {
      setMessage(undefined);
      setStatus('unavailable');

      return;
    }

    const abortController = new AbortController();
    // Approval resume and record-status updates restart this effect (they bump
    // resumeToken / recordStatus) but the stream identity is unchanged. Keep
    // the in-memory replay while consumeOnce rebuilds from startIndex=0.
    let latestMessage: ReplayMessage | undefined = streamChanged ? undefined : messageRef.current;
    // While the same stream rebuilds from startIndex=0 the partial replay has
    // fewer parts than what is on screen; keep showing the previous message
    // until the rebuild catches up so cards do not blink out and back.
    const rebuildFloor = streamChanged ? 0 : (latestMessage?.parts.length ?? 0);

    if (streamChanged) {
      setMessage(undefined);
    } else if (latestMessage && (recordStatus === 'running' || isTerminalRunStatus(recordStatus))) {
      // Pending data-mutation-approval parts are stale once the run record
      // says execution has resumed. Chat and run UIs treat those parts as
      // still awaiting approval until consumeOnce rebuilds from startIndex=0.
      const nextMessage = settlePendingMutationApprovals(latestMessage, decidedApprovalsRef.current);

      if (nextMessage !== latestMessage) {
        latestMessage = nextMessage;
        setMessage(nextMessage);
      }
    }

    setStatus('streaming');

    // The chat stream URL already carries a workflowRunId query parameter.
    const startIndexSeparator = streamApi.includes('?') ? '&' : '?';

    const consumeOnce = async (): Promise<ConsumeOnceResult> => {
      const response = await fetch(`${streamApi}${startIndexSeparator}startIndex=0`, {
        credentials: 'include',
        signal: abortController.signal,
      });

      if (response.status === 404) {
        return 'unavailable';
      }

      if (!response.ok || !response.body) {
        throw new Error(`Failed to fetch the run stream (status ${response.status.toString()})`);
      }

      let sawFinish = false;
      const parsedStream = parseJsonEventStream({ schema: uiMessageChunkSchema, stream: response.body });
      type ParsedChunk = typeof parsedStream extends ReadableStream<infer T> ? T : never;

      const chunkStream = parsedStream.pipeThrough(
        new TransformStream<ParsedChunk, UIMessageChunk>({
          transform: (result, controller) => {
            if (!result.success) {
              throw result.error;
            }

            if (result.value.type === 'finish') {
              sawFinish = true;
            }

            controller.enqueue(result.value);
          },
        })
      );

      const messageStream = readUIMessageStream<ReplayMessage>({
        onError: (error) => {
          // Unmounting aborts the fetch on purpose; only a real chunk error is worth a log.
          if (abortController.signal.aborted) {
            return;
          }

          console.error('Run stream chunk error', error);
        },
        stream: chunkStream,
      });

      // Rendering after every chunk makes long replays (thousands of chunks,
      // e.g. large streamed tool inputs) re-render the whole message tree per
      // chunk and freeze the page. Throttle to one trailing update per
      // interval, with a guaranteed final flush after the stream ends.
      let throttleTimer: number | null = null;

      let caughtUp = rebuildFloor === 0;
      const flushLatestMessage = (force = false): void => {
        if (abortController.signal.aborted || !latestMessage) {
          return;
        }

        if (!caughtUp) {
          caughtUp = force || latestMessage.parts.length >= rebuildFloor;

          if (!caughtUp) {
            return;
          }
        }

        setMessage({ ...latestMessage });
      };

      try {
        for await (const current of messageStream) {
          if (abortController.signal.aborted) {
            break;
          }

          latestMessage = current;

          if (throttleTimer === null) {
            throttleTimer = window.setTimeout(() => {
              throttleTimer = null;
              flushLatestMessage();
            }, REPLAY_RENDER_INTERVAL_MS);
          }
        }
      } finally {
        if (throttleTimer !== null) {
          window.clearTimeout(throttleTimer);
          throttleTimer = null;
        }

        flushLatestMessage(true);
      }

      return sawFinish ? 'finished' : 'incomplete';
    };

    const consume = async (): Promise<void> => {
      let attempt = 0;

      while (!abortController.signal.aborted) {
        if (attempt > 0) {
          await delay(STREAM_RETRY_DELAY_MS);
        }

        try {
          const result = await consumeOnce();

          if (abortController.signal.aborted) {
            return;
          }

          if (result === 'unavailable') {
            setStatus('unavailable');

            return;
          }

          // The stream route wraps every readable session with a finish chunk,
          // including sessions that close while the durable workflow continues.
          // Only the run record can confirm that the run itself finished.
          if (result === 'finished' && isTerminalRunStatus(recordStatus)) {
            setStatus('finished');

            return;
          }

          // The run record is authoritative once it reaches a terminal status.
          // Without this, a lingering post-decide suppress flag would reconnect
          // forever when the replay never emits a finish chunk.
          if (isTerminalRunStatus(recordStatus)) {
            setStatus('finished');

            return;
          }

          // Workflow hooks close the readable without a finish chunk while the
          // run is suspended on a mutation approval. Pause instead of treating
          // that as an error or a perpetual "Running..." state.
          if (
            shouldPauseStreamForApproval({
              latestMessage,
              recordStatus,
              suppressApprovalPause: suppressApprovalPauseRef.current,
            })
          ) {
            setStatus('paused');

            return;
          }

          // Keep reconnecting while the run is active, or right after a local
          // approval decision while the workflow is still waking up.
          const shouldKeepRetrying = recordStatus === 'running' || suppressApprovalPauseRef.current;

          if (!shouldKeepRetrying && attempt >= MAX_STREAM_ATTEMPTS - 1) {
            setStatus('error');

            return;
          }
        } catch (error) {
          if (abortController.signal.aborted || isAbortError(error)) {
            return;
          }

          console.error('Run stream error', error);

          if (isTerminalRunStatus(recordStatus)) {
            setStatus('finished');

            return;
          }

          const shouldKeepRetrying = recordStatus === 'running' || suppressApprovalPauseRef.current;

          if (!shouldKeepRetrying && attempt >= MAX_STREAM_ATTEMPTS - 1) {
            setStatus('error');

            return;
          }
        }

        attempt += 1;
      }
    };

    const loadTimeout = window.setTimeout(() => {
      void consume();
    }, 0);

    return () => {
      window.clearTimeout(loadTimeout);
      abortController.abort('Run replay unmounted');
    };
  }, [recordStatus, resumeToken, streamApi]);

  return { message, status };
}

export function toMutationApprovalPartData(approval: AutomationApproval): ReplayDataParts['mutation-approval'] {
  return {
    affectedCount: approval.affectedCount,
    approvalId: approval.id,
    decidedBy: approval.decidedBy ?? undefined,
    operationsSummary: approval.operationsSummary,
    reason: approval.reason ?? undefined,
    status: approval.status,
  };
}

/**
 * Models sometimes wrap json-render patch lines in a Markdown code fence
 * despite instructions. The patch lines are consumed by the spec pipeline,
 * leaving stray fence-only text parts behind; those are never meaningful.
 */
export function isCodeFenceOnlyText(text: string): boolean {
  const trimmed = text.trim();

  if (!trimmed) {
    return false;
  }

  return trimmed.split('\n').every((line) => /^`{3,}[\w-]*$/.test(line.trim()));
}

/**
 * A message the user sent while the agent was working, shown inside the
 * reply at the point the agent received it.
 */
function MidTurnMessagePart({
  attachments,
  text,
}: {
  attachments: ReplayDataParts['mid-turn-message']['attachments'];
  text: string;
}): JSX.Element {
  return (
    <div className="fk:ml-auto fk:flex fk:w-fit fk:max-w-[70%] fk:flex-col fk:items-end fk:gap-1">
      <MessageAttachments attachments={attachments} />
      {text.trim() ? (
        <div className="fk:whitespace-pre-wrap fk:rounded-xl fk:bg-muted fk:dark:bg-white/20 fk:px-3.5 fk:py-2 fk:text-base fk:corner-squircle">
          {text}
        </div>
      ) : null}
      <span className="fk:inline-flex fk:items-center fk:gap-1 fk:text-xs fk:text-muted-foreground">
        <CornerDownRightIcon className="fk:size-3 fk:shrink-0" />
        Added while the agent was working
      </span>
    </div>
  );
}

export function MessagePart({
  api,
  part,
  partIndex,
  parts,
}: {
  api: ReturnType<typeof createApiClient>;
  part: ReplayMessagePart;
  partIndex: number;
  parts: ReplayMessagePart[];
}): JSX.Element | null {
  // Reasoning, step markers, in-flight tool calls, and Jev-cleared plugin
  // calls only feed the transient status line; nothing to show here.
  if (isHiddenReplayPart(part)) {
    return null;
  }

  // A rolling-status call that is not hidden has failed.
  if (isRollingStatusPartType(part.type)) {
    const error = getRollingStatusError(part);

    return error ? <ToolErrorLine message={error} /> : null;
  }

  if (part.type === 'text') {
    const isStrayFence =
      isCodeFenceOnlyText(part.text) && parts.some((otherPart) => otherPart.type === JSON_RENDER_SPEC_PART_TYPE);

    return isStrayFence ? null : <TextPart part={part} />;
  }

  if (part.type === 'data-chat-search') {
    return <ChatSearchPart message={getPartData<ReplayDataParts['chat-search']>(part)} />;
  }

  if (part.type === 'data-run-search') {
    return <RunSearchPart message={getPartData<ReplayDataParts['run-search']>(part)} />;
  }

  if (part.type === 'data-knowledge-search') {
    return <KnowledgeSearchPart message={getPartData<ReplayDataParts['knowledge-search']>(part)} />;
  }

  if (part.type === 'data-generating-files') {
    return <GenerateFilesPart message={getPartData<ReplayDataParts['generating-files']>(part)} />;
  }

  if (part.type === 'data-run-artifact') {
    return <RunArtifactPart api={api} message={getPartData<ReplayDataParts['run-artifact']>(part)} />;
  }

  if (part.type === 'data-generated-image') {
    return <GeneratedImagePart message={getPartData<ReplayDataParts['generated-image']>(part)} />;
  }

  if (part.type === 'data-tool-delivery') {
    return <ToolDeliveryPart message={getPartData<ReplayDataParts['tool-delivery']>(part)} />;
  }

  if (part.type === 'data-run-summary') {
    return <RunSummaryPart message={getPartData<ReplayDataParts['run-summary']>(part)} />;
  }

  if (part.type === 'data-subtask') {
    const data = getPartData<ReplayDataParts['subtask']>(part);
    const message =
      data.status === 'running'
        ? `Running "${data.title}"`
        : data.status === 'done'
          ? `Completed "${data.title}"${typeof data.stepsUsed === 'number' ? ` in ${data.stepsUsed.toString()} steps` : ''}`
          : `"${data.title}" failed: ${data.error?.message ?? 'unknown error'}`;

    return (
      <ToolMessage>
        <ToolHeader>
          <BotIcon className="fk:size-3.5" />
          Subtask
        </ToolHeader>
        <div className="fk:relative fk:min-h-5 fk:pl-6">
          <span className="fk:absolute fk:left-0 fk:top-0">
            <StatusIcon isError={data.status === 'error'} loading={data.status === 'running'} />
          </span>
          <span className="fk:text-xs">{message}</span>
          {data.resultPreview ? (
            <p className="fk:mt-1 fk:text-xs fk:text-muted-foreground">{data.resultPreview}</p>
          ) : null}
        </div>
      </ToolMessage>
    );
  }

  if (part.type === 'data-mid-turn-message') {
    const data = getPartData<ReplayDataParts['mid-turn-message']>(part);

    // A monitor, not the user, sent it while the agent was working.
    if (data.monitorEvent) {
      return <MonitorEventCard data={data.monitorEvent} />;
    }

    return <MidTurnMessagePart attachments={data.attachments} text={data.text} />;
  }

  if (part.type === 'data-context-compaction') {
    const data = getPartData<ReplayDataParts['context-compaction']>(part);

    return (
      <p className="fk:text-xs fk:text-muted-foreground">
        Earlier messages ({data.summarizedMessageCount.toString()}) were summarized to keep this conversation within the
        model&apos;s context. Details may need to be re-fetched.
      </p>
    );
  }

  if (part.type === 'data-plugin-connection') {
    const data = getPartData<ReplayDataParts['plugin-connection']>(part);

    return <PluginConnectCard connectionId={data.connectionId} pluginId={data.pluginId} />;
  }

  // Rendered by the chat page under the latest reply, where the composer is in reach.
  if (part.type === 'data-suggested-prompt') {
    return null;
  }

  if (part.type === 'data-turn-error') {
    const data = getPartData<ReplayDataParts['turn-error']>(part);

    return (
      <ToolMessage className="fk:border-red-700/40">
        <ToolHeader>
          <XCircleIcon className="fk:size-3.5 fk:text-red-700" />
          <span>Turn failed</span>
        </ToolHeader>
        <p className="fk:whitespace-pre-wrap fk:text-xs">{data.message}</p>
      </ToolMessage>
    );
  }

  if (part.type === 'data-mutation-approval') {
    const approval = getPartData<ReplayDataParts['mutation-approval']>(part);

    return isJevAutoApproved(approval) ? (
      <AutoApprovedCallPart message={approval} />
    ) : (
      <MutationApprovalPart api={api} message={approval} />
    );
  }

  if (part.type === LOCAL_APPROVAL_PART_TYPE) {
    return <LocalApprovalPart data={getPartData<LocalApprovalData>(part)} />;
  }

  if (part.type === LOCAL_WEB_PART_TYPE) {
    return <LocalWebPart data={getPartData<LocalWebData>(part)} />;
  }

  if (part.type === 'data-user-question') {
    return <UserQuestionPart data={getPartData<ReplayDataParts['user-question']>(part)} />;
  }

  if (part.type === 'data-bulk-graphql-action') {
    return <BulkGraphqlActionPart message={getPartData<ReplayDataParts['bulk-graphql-action']>(part)} />;
  }

  if (part.type === JSON_RENDER_SPEC_PART_TYPE) {
    const nextSpecPart = parts.slice(partIndex + 1).find((nextPart) => nextPart.type === JSON_RENDER_SPEC_PART_TYPE);

    if (nextSpecPart) {
      return null;
    }

    return <RunSpecPart parts={parts} />;
  }

  if (part.type.startsWith('data-')) {
    return <UnknownDataPart part={part} />;
  }

  return null;
}

function TextPart({ part }: { part: TextUIPart }): JSX.Element {
  return (
    <MessageResponse
      className="fk:min-w-0 fk:max-w-full fk:overflow-x-auto fk:text-base fk:leading-relaxed fk:text-foreground"
      isAnimating={part.state === 'streaming'}
    >
      {part.text}
    </MessageResponse>
  );
}

/** Compact inline error row for a failed tool call or turn. */
export function ToolErrorLine({ message }: { message: string }): JSX.Element {
  return (
    <div className="fk:flex fk:items-start fk:gap-2 fk:rounded-xl fk:border fk:border-red-700/40 fk:bg-destructive/5 fk:px-3.5 fk:py-3 fk:text-sm fk:corner-squircle">
      <XCircleIcon className="fk:mt-0.5 fk:size-3.5 fk:shrink-0 fk:text-red-700" />
      <span className="fk:whitespace-pre-wrap fk:text-xs">{message}</span>
    </div>
  );
}

/** Period of the `fk:shimmer-duration-1000` utility, used to keep the phase across label swaps. */
const SHIMMER_PERIOD_MS = 1000;

/**
 * Single-line shimmering status indicator that swaps its text with a rolling
 * transition: the previous label exits through the top while the new one
 * enters from the bottom of an overflow-hidden line.
 */
export function RollingStatusText({ text }: { text: string }): JSX.Element {
  // The shimmer utility restarts its animation whenever the keyed label span
  // remounts. A negative delay anchored to one origin resumes it in phase.
  const phaseOriginRef = useRef<number>(typeof performance === 'undefined' ? 0 : performance.now());
  const getPhaseDelayMs = (): number => {
    const now = typeof performance === 'undefined' ? 0 : performance.now();

    return -((now - phaseOriginRef.current) % SHIMMER_PERIOD_MS);
  };
  const [transition, setTransition] = useState<{
    current: string;
    currentDelayMs: number;
    key: number;
    previous: string | null;
    previousDelayMs: number;
  }>({
    current: text,
    currentDelayMs: 0,
    key: 0,
    previous: null,
    previousDelayMs: 0,
  });

  useEffect(() => {
    setTransition((state) => {
      if (state.current === text) {
        return state;
      }

      return {
        current: text,
        currentDelayMs: getPhaseDelayMs(),
        key: state.key + 1,
        previous: state.current,
        previousDelayMs: state.currentDelayMs,
      };
    });
  }, [text]);

  // The shimmer utility (background-clip: text) sets `animation` itself, so
  // the roll transforms live on wrapper spans to avoid overriding it.
  return (
    <span className="fk:relative fk:block fk:h-5 fk:min-w-0 fk:flex-1 fk:overflow-hidden">
      {transition.previous ? (
        <span
          aria-hidden
          className="fk:absolute fk:inset-x-0 fk:top-0 fk:block fk:animate-roll-up-out"
          key={`previous-${transition.key.toString()}`}
        >
          <span
            className="fk:block fk:truncate fk:shimmer fk:shimmer-duration-1000"
            style={{ animationDelay: `${transition.previousDelayMs.toString()}ms` }}
          >
            {transition.previous}
          </span>
        </span>
      ) : null}
      <span
        className={transition.previous ? 'fk:block fk:animate-roll-up-in' : 'fk:block'}
        key={`current-${transition.key.toString()}`}
        role="status"
      >
        <span
          className="fk:block fk:truncate fk:shimmer fk:shimmer-duration-1000"
          style={{ animationDelay: `${transition.currentDelayMs.toString()}ms` }}
        >
          {transition.current}
        </span>
      </span>
    </span>
  );
}

const STATUS_LABEL_MIN_DWELL_MS = 1000;

/**
 * Holds each displayed label for at least `minDwellMs` so a burst of label
 * changes (e.g. a reasoning heading followed by its first sentence) still
 * reads as distinct rolls. The latest pending label wins once the window
 * elapses; A → B → A inside the window collapses to no change.
 */
export function useStableStatusLabel(label: string, options?: { minDwellMs?: number }): string {
  const minDwellMs = options?.minDwellMs ?? STATUS_LABEL_MIN_DWELL_MS;
  const [displayed, setDisplayed] = useState(label);
  const shownAtRef = useRef(Date.now());
  const pendingRef = useRef(label);
  pendingRef.current = label;

  useEffect(() => {
    if (label === displayed) {
      return;
    }

    const wait = Math.max(0, minDwellMs - (Date.now() - shownAtRef.current));
    const timeoutId = window.setTimeout(() => {
      shownAtRef.current = Date.now();
      setDisplayed(pendingRef.current);
    }, wait);

    return () => {
      window.clearTimeout(timeoutId);
    };
  }, [displayed, label, minDwellMs]);

  return displayed;
}

export interface TurnStatus {
  label: string;
  visible: boolean;
}

/**
 * The one transient status slot of an in-flight turn or run. It keeps its
 * height for the whole turn and only fades while response text streams, so
 * the conversation never shifts when the label appears or disappears.
 * Parents unmount it once the turn reached a terminal state.
 */
export function TurnStatusLine({ label, visible }: TurnStatus): JSX.Element {
  const stableLabel = useStableStatusLabel(label);

  return (
    <div
      aria-hidden={!visible}
      className={`fk:flex fk:h-9 fk:items-center fk:text-sm fk:text-muted-foreground fk:transition-[opacity,visibility] fk:duration-200 ${
        visible ? 'fk:visible fk:opacity-100' : 'fk:invisible fk:opacity-0'
      }`}
    >
      <RollingStatusText text={stableLabel} />
    </div>
  );
}

export function ToolMessage({
  children,
  className = '',
}: {
  children: React.ReactNode;
  className?: string;
}): JSX.Element {
  return (
    <div
      className={`fk:min-w-0 fk:max-w-full fk:overflow-x-auto fk:rounded-xl fk:border fk:border-border fk:bg-background fk:px-3.5 fk:py-3 fk:text-sm ${className} fk:corner-squircle`}
    >
      {children}
    </div>
  );
}

export function ToolHeader({ children }: { children: React.ReactNode }): JSX.Element {
  return <div className="fk:flex fk:items-center fk:gap-2 fk:font-medium fk:text-muted-foreground">{children}</div>;
}

function StatusIcon({ isError, loading }: { isError?: boolean; loading?: boolean }): JSX.Element {
  if (loading) {
    return <LoaderCircle className="fk:size-4 fk:animate-spin" />;
  }

  if (isError) {
    return <XIcon className="fk:size-4 fk:text-red-700" />;
  }

  return <CheckIcon className="fk:size-4" />;
}

export function StatusToolPart({
  error,
  icon,
  loading,
  message,
  title,
}: {
  error?: string;
  icon: React.ReactNode;
  loading: boolean;
  message: string;
  title: string;
}): JSX.Element {
  return (
    <ToolMessage>
      <ToolHeader>
        {icon}
        {title}
      </ToolHeader>
      <div className="fk:relative fk:min-h-5 fk:pl-6">
        <span className="fk:absolute fk:left-0 fk:top-0">
          <StatusIcon isError={Boolean(error)} loading={loading} />
        </span>
        <span className="fk:text-xs">{message}</span>
      </div>
    </ToolMessage>
  );
}

function GenerateFilesPart({ message }: { message: ReplayDataParts['generating-files'] }): JSX.Element {
  const lastInProgress = ['error', 'uploading', 'generating'].includes(message.status);
  const generated = lastInProgress ? message.paths.slice(0, message.paths.length - 1) : message.paths;
  const generating = lastInProgress ? (message.paths[message.paths.length - 1] ?? '') : null;

  return (
    <ToolMessage>
      <ToolHeader>
        <CloudUploadIcon className="fk:size-3.5" />
        <span>{message.status === 'done' ? 'Uploaded files' : 'Generating files'}</span>
      </ToolHeader>
      <div className="fk:space-y-1 fk:text-sm">
        {generated.map((path, index) => (
          <div className="fk:flex fk:items-center fk:gap-2" key={`${path}-${index.toString()}`}>
            <CheckIcon className="fk:size-4" />
            <span className="fk:whitespace-pre-wrap">{path}</span>
          </div>
        ))}
        {typeof generating === 'string' ? (
          <div className="fk:flex fk:items-center fk:gap-2">
            <StatusIcon isError={message.status === 'error'} loading={message.status !== 'error'} />
            <span>{message.status === 'error' ? (message.error?.message ?? generating) : generating}</span>
          </div>
        ) : null}
      </div>
    </ToolMessage>
  );
}

export function RunArtifactPart({
  api,
  message,
}: {
  api: ReturnType<typeof createApiClient>;
  message: ReplayDataParts['run-artifact'];
}): JSX.Element {
  const isDone = message.status === 'done' && message.artifactId;
  // The desktop app opens new windows only for web URLs (in the system browser), and its
  // Studio API answers the Studio window alone, so it previews through the permanent link.
  const previewUrl = isDone ? (getDesktop() && message.url) || api.getArtifactUrl(message.artifactId ?? '') : '';
  const downloadUrl = isDone ? api.getArtifactUrl(message.artifactId ?? '', { download: true }) : '';
  const bytes = formatBytes(message.sizeBytes);

  return (
    <ToolMessage>
      <ToolHeader>
        <FileTextIcon className="fk:size-3.5" />
        {message.kind === 'csv' || message.kind === 'json'
          ? 'Exported file'
          : message.status === 'done'
            ? 'Published artifact'
            : 'Publishing artifact'}
      </ToolHeader>
      <div className="fk:relative fk:min-h-5 fk:pl-6">
        <span className="fk:absolute fk:left-0 fk:top-0">
          <StatusIcon isError={message.status === 'error'} loading={message.status === 'uploading'} />
        </span>
        <div className="fk:min-w-0 fk:space-y-2">
          <div className="fk:min-w-0">
            <div className="fk:truncate fk:font-medium">{message.filename}</div>
            <div className="fk:text-xs fk:text-muted-foreground">
              {message.status === 'uploading' && 'Uploading to artifacts'}
              {message.status === 'done' && [getArtifactLabel(message), bytes].filter(Boolean).join(' · ')}
              {message.status === 'error' && (message.error?.message ?? 'Failed to publish artifact')}
            </div>
          </div>
          {isDone ? (
            <div className="fk:flex fk:flex-wrap fk:gap-2">
              {/* Browsers download a CSV instead of showing it, so only Download makes sense. */}
              {message.kind === 'csv' ? null : (
                <Button asChild size="sm" variant="outline">
                  <a href={previewUrl} rel="noreferrer" target="_blank">
                    Preview
                  </a>
                </Button>
              )}
              <Button asChild size="sm" variant="outline">
                <a href={downloadUrl}>
                  <DownloadIcon className="fk:size-3" />
                  Download
                </a>
              </Button>
              {message.url ? (
                <Button asChild size="sm" variant="outline">
                  <a href={message.url} rel="noreferrer" target="_blank">
                    <LinkIcon className="fk:size-3" />
                    Permanent link
                  </a>
                </Button>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>
    </ToolMessage>
  );
}

function ToolDeliveryPart({ message }: { message: ReplayDataParts['tool-delivery'] }): JSX.Element {
  const providerLabel = message.provider === 'slack' ? 'Slack' : 'Microsoft Teams';
  const icon =
    message.provider === 'slack' ? <MessageSquareIcon className="fk:size-3.5" /> : <SendIcon className="fk:size-3.5" />;

  return (
    <StatusToolPart
      error={message.error?.message}
      icon={icon}
      loading={message.status === 'loading'}
      message={
        message.status === 'error'
          ? (message.error?.message ?? `Failed to send result to ${message.channelName}`)
          : `${message.status === 'done' ? 'Sent' : 'Sending'} result to ${message.channelName}`
      }
      title={`${providerLabel} Delivery`}
    />
  );
}

/**
 * A finished Search Knowledge call: the documents and passages the agent got
 * back, each linking to its page in the Knowledge app. While the search runs
 * only the status line mentions it (see `isHiddenReplayPart`).
 */
function KnowledgeSearchPart({ message }: { message: ReplayDataParts['knowledge-search'] }): JSX.Element {
  const { currentProjectId } = useConfig();
  // The replay re-renders on a timer while a turn streams; group once per result set.
  const sources = useMemo(() => groupCitationsBySource(message.results), [message.results]);

  if (message.status === 'error') {
    return (
      <StatusToolPart
        error={message.error?.message ?? 'The knowledge search failed'}
        icon={<LibraryIcon className="fk:size-3.5" />}
        loading={false}
        message={message.error?.message ?? 'The knowledge search failed'}
        title="Knowledge search"
      />
    );
  }

  return (
    <ToolMessage>
      <ToolHeader>
        <LibraryIcon className="fk:size-3.5" />
        <span>Knowledge search</span>
      </ToolHeader>
      <p className="fk:mt-1 fk:text-xs fk:text-muted-foreground">{summarizeKnowledgeSearch(message.query, sources)}</p>
      {sources.length > 0 ? (
        <Sources className="fk:mb-0 fk:mt-2">
          <SourcesTrigger count={sources.length}>
            <p className="fk:font-medium">
              {sources.length === 1
                ? 'Show the cited passages'
                : `Show passages from ${String(sources.length)} documents`}
            </p>
            <ChevronDownIcon className="fk:size-4" />
          </SourcesTrigger>
          <SourcesContent className="fk:w-full">
            {sources.map((source) => (
              <div className="fk:flex fk:flex-col fk:gap-1.5" key={source.sourceId}>
                {currentProjectId ? (
                  <Link
                    className="fk:flex fk:w-fit fk:items-center fk:gap-2 fk:font-medium fk:text-foreground fk:underline-offset-2 fk:hover:underline"
                    to={getKnowledgeSourcePath(currentProjectId, source.sourceId)}
                  >
                    <BookOpenIcon className="fk:size-4" />
                    <span>{source.sourceTitle}</span>
                  </Link>
                ) : (
                  <span className="fk:flex fk:items-center fk:gap-2 fk:font-medium fk:text-foreground">
                    <BookOpenIcon className="fk:size-4" />
                    <span>{source.sourceTitle}</span>
                  </span>
                )}
                <ul className="fk:flex fk:flex-col fk:gap-1.5 fk:pl-6">
                  {source.passages.map((passage) => (
                    <li className="fk:text-xs fk:text-muted-foreground" key={passage.passageId}>
                      {passage.locator ? (
                        <span className="fk:mr-1 fk:font-medium fk:text-foreground/80">{passage.locator}:</span>
                      ) : null}
                      <span className="fk:italic">“{passage.excerpt}”</span>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </SourcesContent>
        </Sources>
      ) : null}
    </ToolMessage>
  );
}

/**
 * A finished Search Chats call: the user's past chats the agent found, each
 * linking to the chat. While the search runs only the status line mentions it
 * (see `isHiddenReplayPart`).
 */
function ChatSearchPart({ message }: { message: ReplayDataParts['chat-search'] }): JSX.Element {
  const { currentProjectId } = useConfig();
  const chats = useMemo(() => uniquePastChats(message.results), [message.results]);

  if (message.status === 'error') {
    return (
      <StatusToolPart
        error={message.error?.message ?? 'The search of past chats failed'}
        icon={<HistoryIcon className="fk:size-3.5" />}
        loading={false}
        message={message.error?.message ?? 'The search of past chats failed'}
        title="Past chats"
      />
    );
  }

  return (
    <ToolMessage>
      <ToolHeader>
        <HistoryIcon className="fk:size-3.5" />
        <span>Past chats</span>
      </ToolHeader>
      <p className="fk:mt-1 fk:text-xs fk:text-muted-foreground">{summarizeChatSearch(message.query, chats)}</p>
      {chats.length > 0 ? (
        <Sources className="fk:mb-0 fk:mt-2">
          <SourcesTrigger count={chats.length}>
            <p className="fk:font-medium">
              {chats.length === 1 ? 'Show the chat' : `Show ${String(chats.length)} chats`}
            </p>
            <ChevronDownIcon className="fk:size-4" />
          </SourcesTrigger>
          <SourcesContent className="fk:w-full">
            {chats.map((chat) => (
              <div className="fk:flex fk:flex-col fk:gap-1" key={chat.chatId}>
                {currentProjectId ? (
                  <Link
                    className="fk:flex fk:w-fit fk:items-center fk:gap-2 fk:font-medium fk:text-foreground fk:underline-offset-2 fk:hover:underline"
                    to={getAgentChatPath(currentProjectId, chat.chatId)}
                  >
                    <MessageSquareIcon className="fk:size-4" />
                    <span>{chat.chatTitle}</span>
                  </Link>
                ) : (
                  <span className="fk:flex fk:items-center fk:gap-2 fk:font-medium fk:text-foreground">
                    <MessageSquareIcon className="fk:size-4" />
                    <span>{chat.chatTitle}</span>
                  </span>
                )}
                <p className="fk:pl-6 fk:text-xs fk:text-muted-foreground">
                  <span className="fk:mr-1 fk:font-medium fk:text-foreground/80">{chat.date}:</span>
                  <span className="fk:italic">“{chat.excerpt}”</span>
                </p>
              </div>
            ))}
          </SourcesContent>
        </Sources>
      ) : null}
    </ToolMessage>
  );
}

function RunSearchPart({ message }: { message: ReplayDataParts['run-search'] }): JSX.Element {
  const { currentProjectId } = useConfig();
  const runs = useMemo(() => uniquePastRuns(message.results), [message.results]);

  if (message.status === 'error') {
    return (
      <StatusToolPart
        error={message.error?.message ?? 'The search of past runs failed'}
        icon={<HistoryIcon className="fk:size-3.5" />}
        loading={false}
        message={message.error?.message ?? 'The search of past runs failed'}
        title="Past runs"
      />
    );
  }

  return (
    <ToolMessage>
      <ToolHeader>
        <HistoryIcon className="fk:size-3.5" />
        <span>Past runs</span>
      </ToolHeader>
      <p className="fk:mt-1 fk:text-xs fk:text-muted-foreground">{summarizeRunSearch(message.query, runs)}</p>
      {runs.length > 0 ? (
        <Sources className="fk:mb-0 fk:mt-2">
          <SourcesTrigger count={runs.length}>
            <p className="fk:font-medium">{runs.length === 1 ? 'Show the run' : `Show ${String(runs.length)} runs`}</p>
            <ChevronDownIcon className="fk:size-4" />
          </SourcesTrigger>
          <SourcesContent className="fk:w-full">
            {runs.map((run) => (
              <div className="fk:flex fk:flex-col fk:gap-1" key={run.runId}>
                {currentProjectId ? (
                  <Link
                    className="fk:flex fk:w-fit fk:items-center fk:gap-2 fk:font-medium fk:text-foreground fk:underline-offset-2 fk:hover:underline"
                    to={getAutomationRunPath(currentProjectId, run.automationId, run.runId)}
                  >
                    <BotIcon className="fk:size-4" />
                    <span>{run.automationName}</span>
                  </Link>
                ) : (
                  <span className="fk:flex fk:items-center fk:gap-2 fk:font-medium fk:text-foreground">
                    <BotIcon className="fk:size-4" />
                    <span>{run.automationName}</span>
                  </span>
                )}
                <p className="fk:pl-6 fk:text-xs fk:text-muted-foreground">
                  <span className="fk:mr-1 fk:font-medium fk:text-foreground/80">
                    {run.date} · {getRunStatusLabel(run.status)}
                    {run.excerpt ? ':' : null}
                  </span>
                  {run.excerpt ? <span className="fk:italic">“{run.excerpt}”</span> : null}
                </p>
              </div>
            ))}
          </SourcesContent>
        </Sources>
      ) : null}
    </ToolMessage>
  );
}

function RunSummaryPart({ message }: { message: ReplayDataParts['run-summary'] }): JSX.Element {
  const icon =
    message.status === 'success' ? (
      <CheckCircle2Icon className="fk:size-3.5 fk:text-green-700" />
    ) : message.status === 'skipped' ? (
      <CircleSlashIcon className="fk:size-3.5" />
    ) : (
      <XCircleIcon className="fk:size-3.5 fk:text-red-700" />
    );
  const title =
    message.status === 'success' ? 'Run completed' : message.status === 'skipped' ? 'Run skipped' : 'Run failed';

  return (
    <ToolMessage className={message.status === 'failed' ? 'fk:border-red-700/40' : 'fk:border-green-700/40'}>
      <ToolHeader>
        {icon}
        <span>{title}</span>
      </ToolHeader>
      {message.status === 'failed' ? <p className="fk:whitespace-pre-wrap fk:text-xs">{message.summary}</p> : null}
    </ToolMessage>
  );
}

interface ApprovalResponse {
  approval: AutomationApproval;
}

export function MutationApprovalPart({
  api,
  message,
}: {
  api: ReturnType<typeof createApiClient>;
  message: ReplayDataParts['mutation-approval'];
}): JSX.Element {
  const { projectId } = useProjectApi();
  const replayActions = useContext(RunReplayActionsContext);
  const isChat = useContext(ChatApprovalContext);
  const previousApprovalStatusRef = useRef<AutomationApproval['status'] | undefined>(undefined);
  // Poll while the stream still says pending so a decision from the Approvals
  // inbox / another tab updates this card. RunReplay refreshes the run record
  // on the same interval but does not touch this approval fetch.
  const { data, error, isValidating, mutate } = useSWR<ApprovalResponse>(
    projectId ? paths(projectId).approval(message.approvalId) : null,
    fetcher,
    {
      refreshInterval: (latestData) => {
        if (message.status !== 'pending') {
          return 0;
        }

        if (latestData?.approval?.status && latestData.approval.status !== 'pending') {
          return 0;
        }

        return STREAM_RETRY_DELAY_MS;
      },
    }
  );
  const approvalStatus = data?.approval?.status;
  const isPending = (approvalStatus ?? message.status) === 'pending';
  const approvedSchemaChange = data?.approval?.kind === 'schema' && data.approval.status === 'approved';

  // A schema change approved here or elsewhere deploys in the background:
  // watch it so the navbar and Desk pick up the new entities without a reload.
  useEffect(() => {
    if (!approvedSchemaChange || !projectId) {
      return;
    }

    watchSchemaDeployment({
      approvalId: message.approvalId,
      approvalUrl: paths(projectId).approval(message.approvalId),
      projectId,
    });
  }, [approvedSchemaChange, message.approvalId, projectId]);

  // The stream part changes when the proposal is decided or executed; refresh
  // the full approval (preview, result, error) from the API when that happens.
  useEffect(() => {
    void mutate();
  }, [message.status, mutate]);

  // When polling discovers an external decide while the replay part is still
  // pending, reconnect the stream the same way a local decide does. Only a
  // pending -> decided transition observed while mounted counts: a card that
  // mounts with an already-decided approval (e.g. right after a reconnect
  // remounted it) must not trigger another reconnect, or it would loop.
  useEffect(() => {
    const previousStatus = previousApprovalStatusRef.current;
    previousApprovalStatusRef.current = approvalStatus;

    if (message.status !== 'pending' || !approvalStatus || approvalStatus === 'pending') {
      return;
    }

    if (previousStatus !== 'pending') {
      return;
    }

    replayActions?.onApprovalDecided(data?.approval?.id ?? message.approvalId, approvalStatus);
  }, [approvalStatus, data?.approval?.id, message.approvalId, message.status, replayActions]);

  function handleDecided(nextApproval: AutomationApproval): void {
    // Keep the external-decide effect from bumping resumeToken again after a
    // local decide already reconnected the stream.
    if (nextApproval.status !== 'pending') {
      previousApprovalStatusRef.current = nextApproval.status;
    }

    void mutate();
    // Revalidate the run record and reconnect the workflow stream so the page
    // reflects resumed execution instead of a stale awaiting_approval/error state.
    replayActions?.onApprovalDecided(nextApproval.id, nextApproval.status);
  }

  let body: JSX.Element;

  if (data?.approval) {
    body = (
      <ApprovalCard
        api={api}
        approval={data.approval}
        chat={isChat}
        key={data.approval.status}
        onDecided={handleDecided}
      />
    );
  } else if (error && !isValidating) {
    const detail = error instanceof Error && error.message ? error.message : 'Request failed';

    body = (
      <div className="fk:space-y-2">
        <p className="fk:text-xs fk:text-destructive">
          Failed to load proposal {message.operationsSummary}: {detail}
        </p>
        <Button size="sm" variant="outline" onClick={() => void mutate()}>
          Retry
        </Button>
      </div>
    );
  } else {
    body = (
      <div className="fk:flex fk:items-center fk:gap-2 fk:text-xs fk:text-muted-foreground">
        <LoaderCircle className="fk:size-3.5 fk:animate-spin" />
        <span>Loading proposal {message.operationsSummary}...</span>
      </div>
    );
  }

  return (
    <ToolMessage>
      <ToolHeader>
        {isChat ? <ShieldIcon className="fk:size-3.5" /> : <DatabaseZapIcon className="fk:size-3.5" />}
        {isChat ? 'Approval request' : 'Mutation approval'}
        {isPending ? <LoaderCircle className="fk:ml-1 fk:size-3.5 fk:animate-spin" /> : null}
      </ToolHeader>
      <div className="fk:mt-2">{body}</div>
      {message.status === 'error' && message.error ? (
        <p className="fk:mt-2 fk:text-xs fk:text-destructive">{message.error.message}</p>
      ) : null}
    </ToolMessage>
  );
}

const LOCAL_APPROVAL_PART_TYPE = 'data-local-approval';

const LOCAL_APPROVAL_OUTCOMES: { [status in Exclude<LocalApprovalData['status'], 'pending'>]: string } = {
  approved: 'Approved',
  cancelled: 'Not answered before the reply ended, so nothing was changed',
  declined: 'Declined, so nothing was changed',
  expired: 'Not answered in time, so nothing was changed',
};

/**
 * A change a local agent (the person's own coding agent, run by the desktop
 * app) wants to make. The agent waits while the person decides; the text is
 * the platform's own description of the change, not the agent's.
 */
function LocalApprovalPart({ data }: { data: LocalApprovalData }): JSX.Element {
  const { projectId } = useProjectApi();
  const [sending, setSending] = useState<'approve' | 'decline' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const isPending = data.status === 'pending';
  const command = readLocalCommand(data.command);

  function decide(decision: 'approve' | 'decline'): void {
    if (!projectId || sending) {
      return;
    }

    setSending(decision);
    setError(null);
    // The card changes when the stream replaces this part with the decided one.
    decideLocalApproval(projectId, data, decision).catch((reason: unknown) => {
      setSending(null);
      setError(reason instanceof Error ? reason.message : 'The answer could not be recorded.');
    });
  }

  return (
    <ToolMessage>
      <ToolHeader>
        <ShieldIcon className="fk:size-3.5" />
        Approval request
        {isPending ? <LoaderCircle className="fk:ml-1 fk:size-3.5 fk:animate-spin" /> : null}
      </ToolHeader>
      {command ? (
        <LocalCommandDetails command={command} />
      ) : (
        <p className="fk:mt-2 fk:whitespace-pre-wrap fk:text-xs">{data.message}</p>
      )}
      {data.status === 'pending' ? (
        <div className="fk:mt-3 fk:flex fk:gap-2">
          <Button disabled={sending !== null} onClick={() => decide('approve')} size="sm">
            Approve
          </Button>
          <Button disabled={sending !== null} onClick={() => decide('decline')} size="sm" variant="outline">
            Decline
          </Button>
        </div>
      ) : (
        <p className="fk:mt-2 fk:text-xs fk:text-muted-foreground">{LOCAL_APPROVAL_OUTCOMES[data.status]}.</p>
      )}
      {error ? <p className="fk:mt-2 fk:text-xs fk:text-destructive">{error}</p> : null}
    </ToolMessage>
  );
}

/** The command summary of an approval, when it has the shape this Studio shows. */
function readLocalCommand(value: unknown): LocalCommandSummary | null {
  if (typeof value !== 'object' || value === null) {
    return null;
  }

  const { cwd, steps, text, warnings } = value as { [key: string]: unknown };
  const lines = (list: unknown): string[] =>
    Array.isArray(list) ? list.filter((line): line is string => typeof line === 'string') : [];

  return typeof text === 'string' && text
    ? { cwd: typeof cwd === 'string' ? cwd : null, steps: lines(steps), text, warnings: lines(warnings) }
    : null;
}

/**
 * A shell command a local agent wants to run: what each step does, what is
 * worth a second look, and the command itself. The wording is the desktop
 * app's reading of the command, not the agent's account of it.
 */
function LocalCommandDetails({ command }: { command: LocalCommandSummary }): JSX.Element {
  return (
    <div className="fk:mt-2 fk:space-y-3 fk:text-xs">
      <p>Run this command on your computer?</p>
      {command.steps.length > 0 ? (
        <div>
          <p className="fk:font-medium">What it does</p>
          <ol className="fk:mt-1 fk:list-decimal fk:space-y-0.5 fk:pl-5">
            {command.steps.map((step, index) => (
              <li className="fk:break-words" key={index}>
                {step}
              </li>
            ))}
          </ol>
        </div>
      ) : null}
      {command.warnings.length > 0 ? (
        <div className="fk:rounded-md fk:border fk:border-destructive/40 fk:bg-destructive/5 fk:p-2">
          <p className="fk:flex fk:items-center fk:gap-1.5 fk:font-medium fk:text-destructive">
            <TriangleAlertIcon className="fk:size-3.5" />
            Check before you approve
          </p>
          <ul className="fk:mt-1 fk:list-disc fk:space-y-0.5 fk:pl-5">
            {command.warnings.map((warning, index) => (
              <li className="fk:break-words" key={index}>
                {warning}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <div>
        <p className="fk:font-medium">The command</p>
        <pre className="fk:mt-1 fk:max-h-60 fk:overflow-auto fk:rounded-md fk:bg-muted fk:p-2 fk:font-mono fk:whitespace-pre-wrap fk:break-all">
          {command.text}
        </pre>
      </div>
      <p className="fk:text-muted-foreground">
        {command.cwd ? (
          <>
            It runs in <span className="fk:break-all">{command.cwd}</span>, as you, with your access to files and the
            network.
          </>
        ) : (
          'It runs as you, with your access to files and the network.'
        )}
      </p>
    </div>
  );
}

const LOCAL_WEB_PART_TYPE = 'data-local-web';

/**
 * What a local agent's reply sent to the web: its searches and the pages it
 * opened. A local agent uses the web without asking, so this stays in the
 * chat as the record. The addresses are text, not links: they came from the
 * agent.
 */
function LocalWebPart({ data }: { data: LocalWebData }): JSX.Element | null {
  const items = Array.isArray(data.items) ? data.items : [];

  if (items.length === 0) {
    return null;
  }

  return (
    <ToolMessage>
      <details>
        <summary className="fk:flex fk:cursor-pointer fk:items-center fk:gap-1.5 fk:text-xs fk:font-medium">
          <GlobeIcon className="fk:size-3.5" />
          Web activity ({items.length.toString()})
        </summary>
        <ul className="fk:mt-2 fk:space-y-1 fk:text-xs">
          {items.map((item, index) => (
            <li className="fk:flex fk:gap-2" key={index}>
              <span className="fk:shrink-0 fk:text-muted-foreground">
                {item.kind === 'search' ? 'Searched' : 'Opened'}
              </span>
              <span className="fk:min-w-0 fk:break-all">{item.text}</span>
            </li>
          ))}
        </ul>
      </details>
    </ToolMessage>
  );
}

function UserQuestionPart({ data }: { data: ReplayDataParts['user-question'] }): JSX.Element {
  const replayActions = useContext(RunReplayActionsContext);
  const plural = data.questions.length > 1;

  return (
    <ToolMessage>
      <ToolHeader>
        <MessageCircleQuestionIcon className="fk:size-3.5" />
        {data.status === 'pending'
          ? plural
            ? 'The agent has questions'
            : 'The agent has a question'
          : plural
            ? 'Questions'
            : 'Question'}
      </ToolHeader>
      <div className="fk:mt-3">
        {/* Keyed by status so a settled stream part replaces the card's local state. */}
        <QuestionCard answer={replayActions?.answerQuestion} data={data} key={data.status} />
      </div>
    </ToolMessage>
  );
}

/** Only reached for a Jev-cleared call that failed; successful ones are hidden. */
function AutoApprovedCallPart({ message }: { message: ReplayDataParts['mutation-approval'] }): JSX.Element {
  const summary = message.operationsSummary.replace(/^Call /, '');

  return (
    <StatusToolPart
      error={message.status === 'error' ? (message.error?.message ?? 'The call failed.') : undefined}
      icon={<ShieldCheckIcon className="fk:size-3.5" />}
      loading={false}
      message={
        message.status === 'error'
          ? `${summary}: ${message.error?.message ?? 'The call failed.'}`
          : `${summary} · Auto-approved by Jev`
      }
      title="Plugin call"
    />
  );
}

function BulkGraphqlActionPart({ message }: { message: ReplayDataParts['bulk-graphql-action'] }): JSX.Element {
  const progress = [
    typeof message.processedItems === 'number' ? `${message.processedItems.toString()} processed` : '',
    typeof message.changedItems === 'number' ? `${message.changedItems.toString()} changed` : '',
    typeof message.failedItems === 'number' ? `${message.failedItems.toString()} failed` : '',
    typeof message.totalItems === 'number' ? `${message.totalItems.toString()} total` : '',
  ].filter(Boolean);

  return (
    <StatusToolPart
      error={message.error?.message}
      icon={<DatabaseZapIcon className="fk:size-3.5" />}
      loading={message.status === 'loading' || message.status === 'running'}
      message={
        message.status === 'error'
          ? (message.error?.message ?? `Failed bulk ${message.operationName}`)
          : `${message.status === 'done' ? 'Completed' : 'Running'} ${message.operationName}${
              progress.length > 0 ? ` (${progress.join(', ')})` : ''
            }`
      }
      title="Bulk GraphQL action"
    />
  );
}

function UnknownDataPart({ part }: { part: ReplayMessagePart }): JSX.Element {
  return (
    <ToolMessage className="fk:bg-muted/30">
      <ToolHeader>
        <CheckCircle2Icon className="fk:size-3.5" />
        {part.type.replace(/^data-/, '').replaceAll('-', ' ')}
      </ToolHeader>
      <p className="fk:text-xs fk:text-muted-foreground">
        This run emitted a structured event that is not yet rendered by Studio.
      </p>
    </ToolMessage>
  );
}

function formatBytes(sizeBytes?: number): string {
  if (typeof sizeBytes !== 'number') {
    return '';
  }

  if (sizeBytes < 1024) {
    return `${sizeBytes.toString()} B`;
  }

  const kilobytes = sizeBytes / 1024;

  if (kilobytes < 1024) {
    return `${kilobytes.toFixed(1)} KB`;
  }

  return `${(kilobytes / 1024).toFixed(1)} MB`;
}

function getArtifactLabel(message: ReplayDataParts['run-artifact']): string {
  if (message.kind === 'pdf') {
    return 'PDF artifact';
  }

  if (message.kind === 'html') {
    return 'HTML artifact';
  }

  if (message.kind === 'csv') {
    return 'CSV file';
  }

  if (message.kind === 'json') {
    return 'JSON file';
  }

  return 'Artifact';
}
