import { z } from 'zod';

/**
 * Custom `data-*` parts streamed by the Flexkit agent platform and rendered by
 * Studio. The server validates what it writes against these schemas and the
 * UI derives its part types from them, so the two can never drift.
 */
export const errorSchema = z.object({
  message: z.string(),
});

/** A batch of one monitor's events as the chat card shows it; the model reads a text summary. */
const monitorEventSchema = z.object({
  description: z.string(),
  events: z.array(z.object({ createdAt: z.string(), id: z.string(), summary: z.string() })),
  monitorId: z.string(),
  /** Events this message carries, including any beyond the listed ones. */
  total: z.number(),
});

/** One multiple-choice question the chat agent asks with Ask User Question. */
export const userQuestionSchema = z.object({
  /** Short chip label, at most 12 characters. */
  header: z.string(),
  multiSelect: z.boolean(),
  options: z.array(z.object({ description: z.string(), label: z.string() })),
  question: z.string(),
});

/** The user's answer to one question, by position: chosen option labels plus optional own words. */
export const userQuestionAnswerSchema = z.object({
  other: z.string().optional(),
  selected: z.array(z.string()),
});

/** Where a passage sits in its knowledge source: page (PDF), slide (PowerPoint) or heading path (Word, Markdown, HTML). */
export const knowledgeLocatorSchema = z.object({
  headingPath: z.array(z.string()).optional(),
  page: z.number().int().positive().optional(),
  slide: z.number().int().positive().optional(),
});

/** One passage the Search Knowledge tool returned; the chat lists it under "Used N sources". */
export const knowledgeCitationSchema = z.object({
  excerpt: z.string(),
  locator: knowledgeLocatorSchema,
  passageId: z.string(),
  sourceId: z.string(),
  sourceTitle: z.string(),
  versionId: z.string(),
});

/** One past chat the Search Chats tool returned, with the message that matched. */
export const chatSearchResultSchema = z.object({
  chatId: z.string(),
  chatTitle: z.string(),
  /** YYYY-MM-DD of the matched message. */
  date: z.string(),
  excerpt: z.string(),
  messageId: z.string(),
});

export type ChatSearchResult = z.infer<typeof chatSearchResultSchema>;

/** One past automation run the Search Runs tool returned. */
export const runSearchResultSchema = z.object({
  automationId: z.string(),
  automationName: z.string(),
  /** YYYY-MM-DD the run started. */
  date: z.string(),
  excerpt: z.string(),
  runId: z.string(),
  /** How the run ended; Search Runs only returns finished runs. */
  status: z.enum(['success', 'failed', 'skipped', 'cancelled']),
});

export type RunSearchResult = z.infer<typeof runSearchResultSchema>;

export type KnowledgeLocator = z.infer<typeof knowledgeLocatorSchema>;

export type KnowledgeCitation = z.infer<typeof knowledgeCitationSchema>;

export const dataPartSchema = z.object({
  /** The agent needs a plugin connected (or reconnected): the chat shows a connect card. */
  'plugin-connection': z.object({ pluginId: z.string(), connectionId: z.string().optional() }),
  /** On a `plugin_connected` message: which plugin the user connected, and the account the agent will use. */
  'plugin-connected': z.object({
    accountName: z.string().optional(),
    pluginId: z.string(),
    pluginName: z.string(),
    scope: z.enum(['project', 'personal']),
  }),
  /** Lifecycle of one plugin tool call, so the UI can name the in-flight call in its status line. */
  'plugin-call': z.object({
    pluginId: z.string(),
    tool: z.string(),
    status: z.enum(['loading', 'done', 'error']),
    error: errorSchema.optional(),
  }),
  /** Written when the chat history was summarized before or during a turn. */
  'context-compaction': z.object({
    reason: z.enum(['threshold', 'context_length_error']),
    status: z.enum(['done']),
    summarizedMessageCount: z.number(),
  }),
  /** The agent's working plan; replaced in place as steps complete. */
  plan: z.object({
    explanation: z.string().optional(),
    steps: z.array(
      z.object({
        status: z.enum(['pending', 'in_progress', 'completed']),
        step: z.string(),
      })
    ),
    updatedAt: z.string(),
  }),
  /** A delegated subtask of an automation run. */
  subtask: z.object({
    error: errorSchema.optional(),
    resultPreview: z.string().optional(),
    status: z.enum(['running', 'done', 'error']),
    stepsUsed: z.number().optional(),
    subtaskId: z.string(),
    title: z.string(),
  }),
  /** json-render patch lines, extracted from the assistant text by the stream pipeline. */
  spec: z.union([
    z.object({
      type: z.literal('patch'),
      patch: z.unknown(),
    }),
    z.object({
      type: z.literal('flat'),
      spec: z.unknown(),
    }),
    z.object({
      type: z.literal('nested'),
      spec: z.unknown(),
    }),
  ]),
  'create-sandbox': z.object({
    sandboxId: z.string().optional(),
    status: z.enum(['loading', 'done', 'error']),
    error: errorSchema.optional(),
  }),
  'generating-files': z.object({
    paths: z.array(z.string()),
    status: z.enum(['generating', 'uploading', 'uploaded', 'done', 'error']),
    error: errorSchema.optional(),
  }),
  'run-artifact': z.object({
    artifactId: z.string().optional(),
    contentType: z.string().optional(),
    error: errorSchema.optional(),
    filename: z.string(),
    kind: z.enum(['html', 'pdf', 'csv', 'json']).optional(),
    sizeBytes: z.number().optional(),
    status: z.enum(['uploading', 'done', 'error']),
    /** Persistent public URL of the stored artifact. */
    url: z.string().optional(),
  }),
  /** An image the agent creates; the file is stored as a chat artifact. */
  'generated-image': z.object({
    /** Persistent artifact id, once stored. */
    artifactId: z.string().optional(),
    /** The ratio asked for; omitted when the model picked one. */
    aspectRatio: z.string().optional(),
    contentType: z.string().optional(),
    error: errorSchema.optional(),
    filename: z.string().optional(),
    /** Image model id (`creator/model`). */
    model: z.string(),
    /** Display name of the image model. */
    modelName: z.string().optional(),
    /** The prompt the image model received. */
    prompt: z.string(),
    sizeBytes: z.number().optional(),
    status: z.enum(['generating', 'done', 'error']),
    /** Persistent public URL of the stored image. */
    url: z.string().optional(),
  }),
  'run-command': z.object({
    sandboxId: z.string(),
    commandId: z.string().optional(),
    command: z.string(),
    args: z.array(z.string()),
    status: z.enum(['executing', 'running', 'waiting', 'done', 'error']),
    exitCode: z.number().optional(),
    error: errorSchema.optional(),
  }),
  'search-schema': z.object({
    query: z.string().optional(),
    status: z.enum(['loading', 'done', 'error']),
    error: errorSchema.optional(),
  }),
  'web-search': z.object({
    query: z.string(),
    status: z.enum(['loading', 'done', 'error']),
    error: errorSchema.optional(),
  }),
  /** A search over the project's knowledge sources; `results` holds the citations once it finished. */
  'knowledge-search': z.object({
    query: z.string(),
    results: z.array(knowledgeCitationSchema).optional(),
    status: z.enum(['loading', 'done', 'error']),
    error: errorSchema.optional(),
  }),
  /** The agent reading a window of one knowledge source. */
  'read-source': z.object({
    sourceId: z.string(),
    sourceTitle: z.string().optional(),
    locator: knowledgeLocatorSchema.optional(),
    status: z.enum(['loading', 'done', 'error']),
    error: errorSchema.optional(),
  }),
  /** A search over the user's own past chats; `results` holds the matched chats once it finished. */
  'chat-search': z.object({
    query: z.string(),
    results: z.array(chatSearchResultSchema).optional(),
    status: z.enum(['loading', 'done', 'error']),
    error: errorSchema.optional(),
  }),
  /** The agent reading a window of one of the user's past chats. */
  'read-chat': z.object({
    chatId: z.string(),
    chatTitle: z.string().optional(),
    status: z.enum(['loading', 'done', 'error']),
    error: errorSchema.optional(),
  }),
  /** A search over past automation runs; `results` holds the matched runs once it finished. */
  'run-search': z.object({
    query: z.string(),
    results: z.array(runSearchResultSchema).optional(),
    status: z.enum(['loading', 'done', 'error']),
    error: errorSchema.optional(),
  }),
  /** The agent reading the transcript of one past automation run. */
  'read-run': z.object({
    runId: z.string(),
    automationId: z.string().optional(),
    automationName: z.string().optional(),
    status: z.enum(['loading', 'done', 'error']),
    error: errorSchema.optional(),
  }),
  'tool-delivery': z.object({
    channelId: z.string(),
    channelName: z.string(),
    provider: z.enum(['slack', 'teams']),
    status: z.enum(['loading', 'done', 'error']),
    error: errorSchema.optional(),
  }),
  'validate-graphql': z.object({
    status: z.enum(['loading', 'valid', 'invalid', 'error']),
    errorCount: z.number().optional(),
    error: errorSchema.optional(),
  }),
  'execute-graphql': z.object({
    operationType: z.enum(['query', 'mutation']).optional(),
    status: z.enum(['loading', 'done', 'error']),
    error: errorSchema.optional(),
  }),
  /** A data export the server pages through; the file arrives as a `run-artifact` part. */
  'export-records': z.object({
    error: errorSchema.optional(),
    filename: z.string(),
    format: z.enum(['csv', 'json']),
    /** Rows written so far, then in total. */
    rowCount: z.number(),
    status: z.enum(['loading', 'done', 'error']),
  }),
  /** Emitted for proposals; the UI fetches the full proposal from the approvals API by id. */
  'mutation-approval': z.object({
    approvalId: z.string(),
    affectedCount: z.number().nullable().optional(),
    decidedBy: z.string().optional(),
    operationsSummary: z.string(),
    reason: z.string().optional(),
    status: z.enum(['pending', 'approved', 'rejected', 'expired', 'cancelled', 'executed', 'error']),
    error: errorSchema.optional(),
  }),
  'bulk-graphql-action': z.object({
    changedItems: z.number().optional(),
    failedItems: z.number().optional(),
    jobId: z.string().optional(),
    operationName: z.string(),
    processedItems: z.number().optional(),
    status: z.enum(['loading', 'running', 'done', 'error']),
    totalItems: z.number().optional(),
    error: errorSchema.optional(),
  }),
  'update-memory': z.object({
    status: z.enum(['loading', 'done', 'error']),
    error: errorSchema.optional(),
  }),
  'load-skill': z.object({
    /** True for skills attached to the automation, injected at run start rather than loaded on demand. */
    attached: z.boolean().optional(),
    skillName: z.string().optional(),
    status: z.enum(['loading', 'done', 'error']),
    error: errorSchema.optional(),
  }),
  /** Marker written by the run workflow for the trigger event so a run replays as a conversation. */
  'user-message': z.object({
    parts: z.array(z.unknown()),
  }),
  /** Final report written by the run workflow when the agent finishes. */
  'run-summary': z.object({
    status: z.enum(['success', 'skipped', 'failed']),
    summary: z.string(),
  }),
  /** A chat turn that ended with an error. */
  'turn-error': z.object({
    message: z.string(),
  }),
  /** One follow-up instruction to a finished chat reply, offered in the composer, where the user takes it over or ignores it. */
  'suggested-prompt': z.object({
    prompt: z.string(),
  }),
  /**
   * A message the user sent while the turn was running, at the point in the
   * reply where the agent received it. The UI shows it there, in place of the
   * stored user message it refers to. `monitorEvent` is set when a monitor,
   * not the user, sent it.
   */
  'mid-turn-message': z.object({
    attachments: z.array(
      z.object({
        filename: z.string(),
        mediaType: z.string(),
        sizeBytes: z.number(),
        url: z.string(),
        sha256: z.string().optional(),
        knowledgeSourceId: z.string().nullable().optional(),
      })
    ),
    messageId: z.string(),
    monitorEvent: monitorEventSchema.optional(),
    text: z.string(),
  }),
  /**
   * Questions the chat agent asked; the turn waits until the user answers.
   * `answers` follow `questions` by position. `message` is set instead when
   * the user answered by typing in the composer.
   */
  'user-question': z.object({
    answers: z.array(userQuestionAnswerSchema).optional(),
    message: z.string().optional(),
    questionId: z.string(),
    questions: z.array(userQuestionSchema),
    status: z.enum(['pending', 'answered', 'dismissed', 'expired', 'cancelled']),
  }),
  /** Events a chat monitor delivered, on the `monitor_event` message that carries them. */
  'monitor-event': monitorEventSchema,
});

export type DataPart = z.infer<typeof dataPartSchema>;
export type DataPartType = keyof DataPart;

export const DATA_PART_TYPES = Object.keys(dataPartSchema.shape) as DataPartType[];

export function isDataPartType(type: string): type is DataPartType {
  return (DATA_PART_TYPES as string[]).includes(type);
}

/** The `type` of a UI message part carrying this data part. */
export type DataPartMessageType = `data-${DataPartType}`;
