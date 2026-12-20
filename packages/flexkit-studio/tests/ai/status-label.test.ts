import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ReplayMessage, ReplayMessagePart } from '../../src/apps/ai/replay';
import {
  getCommittedReasoningText,
  getLiveStatusLabel,
  getReasoningStatusLabel,
  getRollingStatusError,
  isHiddenReplayPart,
  stripInlineMarkdown,
  truncateLabel,
} from '../../src/apps/ai/status-label';

function message(parts: ReplayMessagePart[]): ReplayMessage {
  return { id: 'm', parts, role: 'assistant' };
}

function dataPart(type: string, data: unknown): ReplayMessagePart {
  return { data, type } as ReplayMessagePart;
}

describe('getCommittedReasoningText', () => {
  it('is empty until a boundary is reached', () => {
    assert.equal(getCommittedReasoningText('I need to check the sch'), '');
  });

  it('commits at the last line break', () => {
    assert.equal(getCommittedReasoningText('**Planning**\n\nI need'), '**Planning**\n\n');
  });

  it('commits at a sentence end when it comes after the last line break', () => {
    assert.equal(
      getCommittedReasoningText('First line\nThe schema is ready. Then I'),
      'First line\nThe schema is ready.'
    );
  });

  it('accepts question and exclamation marks as terminators', () => {
    assert.equal(getCommittedReasoningText('Is it ready? Maybe'), 'Is it ready?');
    assert.equal(getCommittedReasoningText('Done! Next'), 'Done!');
  });

  it('ignores a terminator with no whitespace after it', () => {
    assert.equal(getCommittedReasoningText('Version 2.5 of the'), '');
  });
});

describe('getReasoningStatusLabel', () => {
  it('uses the latest committed bold heading', () => {
    assert.equal(
      getReasoningStatusLabel('**Planning the search**\n\nI need', { streaming: true }),
      'Planning the search'
    );
  });

  it('uses the first sentence of the latest committed paragraph', () => {
    assert.equal(
      getReasoningStatusLabel('**Planning**\n\nI need to check the schema. Then I will', { streaming: true }),
      'I need to check the schema'
    );
  });

  it('does not change while a sentence is still streaming', () => {
    const before = getReasoningStatusLabel('I need to check the schema. Then I', { streaming: true });
    const after = getReasoningStatusLabel('I need to check the schema. Then I will look at the', { streaming: true });

    assert.equal(before, 'I need to check the schema');
    assert.equal(after, before);
  });

  it('uses the whole text once the reasoning is done', () => {
    assert.equal(
      getReasoningStatusLabel('Looking at the trailing line', { streaming: false }),
      'Looking at the trailing line'
    );
  });

  it('strips markdown headings, lists, links, and emphasis', () => {
    assert.equal(
      getReasoningStatusLabel('# Checking *the* [docs](https://x.y)\n', { streaming: true }),
      'Checking the docs'
    );
    assert.equal(getReasoningStatusLabel('- Reading `config.json`\n', { streaming: true }), 'Reading config.json');
  });

  it('returns null for empty or placeholder reasoning', () => {
    assert.equal(getReasoningStatusLabel('', { streaming: true }), null);
    assert.equal(getReasoningStatusLabel('Reasoning.\n', { streaming: true }), null);
    assert.equal(getReasoningStatusLabel('   \n', { streaming: false }), null);
  });

  it('truncates long lines at a word boundary with an ellipsis', () => {
    const line =
      'The quick brown fox jumps over the lazy dog while the sleepy cat watches from the windowsill all afternoon\n';
    const label = getReasoningStatusLabel(line, { streaming: true });

    assert.ok(label);
    assert.ok(label.length <= 73);
    assert.ok(label.endsWith('…'));
    assert.ok(!label.slice(0, -1).endsWith(' '));
    assert.ok(
      label
        .slice(0, -1)
        .split(' ')
        .every((word) => line.includes(word))
    );
  });
});

describe('truncateLabel and stripInlineMarkdown', () => {
  it('keeps short labels as-is', () => {
    assert.equal(truncateLabel('Short'), 'Short');
  });

  it('cuts without a word boundary when the last space is too early', () => {
    assert.equal(truncateLabel(`a ${'b'.repeat(100)}`, 10), 'a bbbbbbbb…');
  });

  it('drops trailing punctuation', () => {
    assert.equal(stripInlineMarkdown('**Next step:**'), 'Next step');
  });
});

describe('getLiveStatusLabel', () => {
  it('skips step markers and uses streaming reasoning', () => {
    const label = getLiveStatusLabel(
      message([{ state: 'streaming', text: '**Reading mail**\n', type: 'reasoning' }, { type: 'step-start' }])
    );

    assert.equal(label, 'Reading mail');
  });

  it('returns null once reasoning is done or text is streaming', () => {
    assert.equal(getLiveStatusLabel(message([{ state: 'done', text: 'Done.', type: 'reasoning' }])), null);
    assert.equal(getLiveStatusLabel(message([{ state: 'streaming', text: 'Hello', type: 'text' }])), null);
    assert.equal(getLiveStatusLabel(undefined), null);
  });

  it('names a pending approval and in-flight tool calls', () => {
    assert.equal(
      getLiveStatusLabel(
        message([dataPart('data-mutation-approval', { approvalId: 'a', operationsSummary: 'x', status: 'pending' })])
      ),
      'Awaiting approval'
    );
    assert.equal(
      getLiveStatusLabel(
        message([dataPart('data-mutation-approval', { approvalId: 'a', operationsSummary: 'x', status: 'executed' })])
      ),
      null
    );
    assert.equal(
      getLiveStatusLabel(message([dataPart('data-web-search', { query: 'flexkit', status: 'loading' })])),
      'Searching the web for "flexkit"'
    );
    assert.equal(
      getLiveStatusLabel(message([dataPart('data-web-search', { query: 'flexkit', status: 'done' })])),
      null
    );
    assert.equal(
      getLiveStatusLabel(
        message([dataPart('data-plugin-call', { pluginId: 'gmail', status: 'loading', tool: 'search_threads' })])
      ),
      'Calling gmail: search threads'
    );
    assert.equal(
      getLiveStatusLabel(
        message([dataPart('data-run-command', { args: ['-la'], command: 'ls', sandboxId: 's', status: 'running' })])
      ),
      'Running ls -la'
    );
    assert.equal(
      getLiveStatusLabel(message([dataPart('data-load-skill', { skillName: 'Reports', status: 'loading' })])),
      'Loading skill "Reports"'
    );
    assert.equal(
      getLiveStatusLabel(
        message([dataPart('data-subtask', { status: 'running', subtaskId: 's', title: 'Check invoices' })])
      ),
      'Running subtask: Check invoices'
    );
    assert.equal(
      getLiveStatusLabel(
        message([dataPart('data-subtask', { status: 'done', subtaskId: 's', title: 'Check invoices' })])
      ),
      null
    );
  });
});

describe('plan labels', () => {
  const plan = dataPart('data-plan', {
    steps: [
      { status: 'completed', step: 'Fetch threads' },
      { status: 'in_progress', step: 'Classify by urgency' },
      { status: 'pending', step: 'Write brief' },
    ],
    updatedAt: 'now',
  });

  it('fills gaps with the current plan step and yields to tool labels', () => {
    assert.equal(getLiveStatusLabel(message([plan])), 'Step 2 of 3: Classify by urgency');
    assert.equal(
      getLiveStatusLabel(message([plan, { state: 'done', text: 'r', type: 'reasoning' }])),
      'Step 2 of 3: Classify by urgency'
    );
    assert.equal(
      getLiveStatusLabel(message([plan, dataPart('data-search-schema', { status: 'loading' })])),
      'Searching schema'
    );
    assert.equal(
      getLiveStatusLabel(message([plan, dataPart('data-search-schema', { status: 'done' })])),
      'Step 2 of 3: Classify by urgency'
    );
    assert.equal(isHiddenReplayPart(plan), true);
    assert.equal(getRollingStatusError(plan), null);
  });
});

describe('isHiddenReplayPart and getRollingStatusError', () => {
  const jevReason = 'Approved by Flexkit Jev policy (clear=0.990).';

  it('hides reasoning, step markers, and successful rolling-status calls', () => {
    assert.equal(isHiddenReplayPart({ state: 'done', text: 'Why', type: 'reasoning' }), true);
    assert.equal(isHiddenReplayPart({ type: 'step-start' }), true);
    assert.equal(isHiddenReplayPart(dataPart('data-search-schema', { status: 'done' })), true);
    assert.equal(
      isHiddenReplayPart(dataPart('data-plugin-call', { pluginId: 'gmail', status: 'done', tool: 't' })),
      true
    );
  });

  it('hides GraphQL and schema failures, which the agent corrects on its own', () => {
    const graphqlError = {
      error: { message: 'GraphQL request failed with status 400' },
      operationType: 'query',
      status: 'error',
    };

    assert.equal(getRollingStatusError(dataPart('data-execute-graphql', graphqlError)), null);
    assert.equal(getRollingStatusError(dataPart('data-validate-graphql', { query: 'q', status: 'error' })), null);
    assert.equal(getRollingStatusError(dataPart('data-search-schema', { query: 'q', status: 'error' })), null);
    assert.equal(isHiddenReplayPart(dataPart('data-execute-graphql', graphqlError)), true);
  });

  it('shows failed rolling-status calls with their error', () => {
    const failed = dataPart('data-run-command', { args: [], command: 'npm test', sandboxId: 's', status: 'error' });

    assert.equal(isHiddenReplayPart(failed), false);
    assert.equal(getRollingStatusError(failed), 'Command failed: npm test');
    assert.equal(
      getRollingStatusError(
        dataPart('data-web-search', { error: { message: 'Rate limited' }, query: 'q', status: 'error' })
      ),
      'Rate limited'
    );
    assert.equal(getRollingStatusError(dataPart('data-web-search', { query: 'q', status: 'done' })), null);
    assert.equal(getRollingStatusError({ state: 'done', text: 'x', type: 'text' }), null);
  });

  it('hides Jev-cleared plugin calls unless they failed, and keeps human decisions', () => {
    const base = { approvalId: 'a', operationsSummary: 'Call gmail: search_threads' };

    assert.equal(
      isHiddenReplayPart(dataPart('data-mutation-approval', { ...base, reason: jevReason, status: 'executed' })),
      true
    );
    assert.equal(
      isHiddenReplayPart(dataPart('data-mutation-approval', { ...base, reason: jevReason, status: 'error' })),
      false
    );
    assert.equal(
      isHiddenReplayPart(
        dataPart('data-mutation-approval', { ...base, decidedBy: 'member', reason: jevReason, status: 'executed' })
      ),
      false
    );
    assert.equal(isHiddenReplayPart(dataPart('data-mutation-approval', { ...base, status: 'pending' })), false);
  });

  it('keeps every other part', () => {
    assert.equal(isHiddenReplayPart({ state: 'done', text: 'Hi', type: 'text' }), false);
    assert.equal(isHiddenReplayPart(dataPart('data-run-summary', { status: 'success', summary: 'ok' })), false);
  });
});

describe('question status', () => {
  it('waits for the answer while a question is pending', () => {
    const question = { questionId: 'q', questions: [], status: 'pending' };

    assert.equal(getLiveStatusLabel(message([dataPart('data-user-question', question)])), 'Waiting for your answer');
    assert.equal(
      getLiveStatusLabel(message([dataPart('data-user-question', { ...question, status: 'answered' })])),
      null
    );
  });
});

describe('export status', () => {
  it('counts exported rows while the export runs', () => {
    const exporting = { filename: 'products.csv', format: 'csv', rowCount: 0, status: 'loading' };

    assert.equal(getLiveStatusLabel(message([dataPart('data-export-records', exporting)])), 'Exporting records');
    assert.equal(
      getLiveStatusLabel(message([dataPart('data-export-records', { ...exporting, rowCount: 12500 })])),
      'Exporting records (12,500 so far)'
    );
    assert.equal(isHiddenReplayPart(dataPart('data-export-records', { ...exporting, status: 'done' })), true);
    assert.equal(
      isHiddenReplayPart(dataPart('data-export-records', { ...exporting, error: { message: 'x' }, status: 'error' })),
      false
    );
  });
});

describe('chat history parts', () => {
  it('labels a running chat search and chat read, and hides them once done', () => {
    const search = dataPart('data-chat-search', { query: 'churn', status: 'loading' });
    const read = dataPart('data-read-chat', { chatId: 'c1', chatTitle: 'Churn report', status: 'loading' });

    assert.equal(getLiveStatusLabel(message([search])), 'Searching past chats for "churn"');
    assert.equal(getLiveStatusLabel(message([read])), 'Reading the chat "Churn report"');
    assert.equal(
      getLiveStatusLabel(message([dataPart('data-read-chat', { chatId: 'c1', status: 'loading' })])),
      'Reading a past chat'
    );
    assert.equal(isHiddenReplayPart(search), true);
    assert.equal(
      isHiddenReplayPart(dataPart('data-chat-search', { query: 'churn', results: [], status: 'done' })),
      false
    );
    assert.equal(isHiddenReplayPart(dataPart('data-read-chat', { chatId: 'c1', status: 'done' })), true);
    assert.equal(
      isHiddenReplayPart(dataPart('data-read-chat', { chatId: 'c1', status: 'error', error: { message: 'x' } })),
      true
    );
  });
});

describe('knowledge parts', () => {
  it('reports the search and the read as status labels while they run', () => {
    const search = dataPart('data-knowledge-search', { query: 'return window', status: 'loading' });
    const read = dataPart('data-read-source', { sourceId: 's1', sourceTitle: 'Return policy', status: 'loading' });
    const untitledRead = dataPart('data-read-source', { sourceId: 's1', status: 'loading' });

    assert.equal(getLiveStatusLabel(message([search])), 'Searching knowledge for "return window"');
    assert.equal(getLiveStatusLabel(message([read])), 'Reading "Return policy"');
    assert.equal(getLiveStatusLabel(message([untitledRead])), 'Reading a document');
  });

  it('shows the search as a card only once it finished, and never shows a read', () => {
    const loadingSearch = dataPart('data-knowledge-search', { query: 'x', status: 'loading' });
    const search = dataPart('data-knowledge-search', { query: 'x', results: [], status: 'done' });
    const read = dataPart('data-read-source', { sourceId: 's1', status: 'done' });
    const failedRead = dataPart('data-read-source', {
      error: { message: 'The source does not exist.' },
      sourceId: 's1',
      status: 'error',
    });

    assert.equal(isHiddenReplayPart(loadingSearch), true);
    assert.equal(isHiddenReplayPart(search), false);
    assert.equal(isHiddenReplayPart(read), true);
    // A bad source id is the agent's own misstep: it searches again, the user sees nothing.
    assert.equal(isHiddenReplayPart(failedRead), true);
    assert.equal(getRollingStatusError(failedRead), null);
  });
});

describe('run history parts', () => {
  it('labels a running run search and run read, and hides them once done', () => {
    const search = dataPart('data-run-search', { query: 'leads', status: 'loading' });
    const read = dataPart('data-read-run', { automationName: 'Lead follow-up', runId: 'r1', status: 'loading' });

    assert.equal(getLiveStatusLabel(message([search])), 'Searching past runs for "leads"');
    assert.equal(getLiveStatusLabel(message([read])), 'Reading a run of "Lead follow-up"');
    assert.equal(
      getLiveStatusLabel(message([dataPart('data-read-run', { runId: 'r1', status: 'loading' })])),
      'Reading a past run'
    );
    assert.equal(
      getLiveStatusLabel(message([dataPart('data-run-search', { query: '', status: 'loading' })])),
      'Looking at the latest runs'
    );
    assert.equal(isHiddenReplayPart(search), true);
    assert.equal(
      isHiddenReplayPart(dataPart('data-run-search', { query: 'leads', results: [], status: 'done' })),
      false
    );
    assert.equal(isHiddenReplayPart(dataPart('data-read-run', { runId: 'r1', status: 'done' })), true);
    assert.equal(
      isHiddenReplayPart(dataPart('data-read-run', { runId: 'r1', status: 'error', error: { message: 'x' } })),
      true
    );
  });
});

describe('image status', () => {
  it('names the image model while an image is being created, and nothing once it is done', () => {
    const generating = dataPart('data-generated-image', {
      model: 'bytedance/seedream-5.5',
      modelName: 'Seedream',
      prompt: 'A red bike',
      status: 'generating',
    });
    const done = dataPart('data-generated-image', {
      model: 'bytedance/seedream-5.5',
      prompt: 'A red bike',
      status: 'done',
      url: 'https://p.api/artifacts/a/bike.png',
    });

    assert.equal(getLiveStatusLabel(message([generating])), 'Creating image with Seedream');
    assert.equal(getLiveStatusLabel(message([done])), null);
    assert.equal(isHiddenReplayPart(generating), false);
  });
});

describe('a local agent working on the computer', () => {
  const reading = dataPart('data-local-activity', { label: 'Reading categories.csv', status: 'loading' });

  it('shows what the desktop app says it is doing while it runs', () => {
    assert.equal(getLiveStatusLabel(message([reading])), 'Reading categories.csv');
    assert.equal(isHiddenReplayPart(reading), true);
  });

  it('shows nothing once it is done, or when it failed', () => {
    const done = dataPart('data-local-activity', { label: 'Reading categories.csv', status: 'done' });
    const failed = dataPart('data-local-activity', {
      error: { message: 'outside the folder' },
      label: 'Reading /etc/hosts',
      status: 'error',
    });

    assert.equal(getLiveStatusLabel(message([done])), null);
    assert.equal(getRollingStatusError(failed), null);
    assert.equal(isHiddenReplayPart(failed), true);
  });
});
