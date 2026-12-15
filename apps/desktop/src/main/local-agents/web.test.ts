import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { LOCAL_AGENTS } from './catalog.ts';
import { createLocalAgentChats, LOCAL_MODEL_PREFIX } from './chats.ts';
import { createClaudeCodeTranslator } from './claude-code.ts';
import { createCodexTranslator } from './codex.ts';
import type { AgentDriver, ChatChunk } from './driver.ts';

test("Claude Code's web tools are reported as activity and as a record of what went to the web", () => {
  const translator = createClaudeCodeTranslator('s');
  const event = (inner: object): string => JSON.stringify({ type: 'stream_event', event: inner });
  const call = (index: number, id: string, name: string, input: object): string[] => [
    event({ type: 'content_block_start', index, content_block: { type: 'tool_use', id, name } }),
    event({
      type: 'content_block_delta',
      index,
      delta: { type: 'input_json_delta', partial_json: JSON.stringify(input) },
    }),
    event({ type: 'content_block_stop', index }),
  ];
  const chunks = [
    event({ type: 'message_start' }),
    ...call(0, 't1', 'WebSearch', { query: 'node lts' }),
    ...call(1, 't2', 'WebFetch', { url: 'https://nodejs.org/en/about', prompt: 'which is lts?' }),
    ...call(2, 't3', 'WebFetch', {}),
  ].flatMap((line) => translator.push(line));

  assert.deepEqual(chunks, [
    { type: 'activity', id: 't1', label: 'Searching the web for "node lts"' },
    { type: 'web', kind: 'search', text: 'node lts' },
    { type: 'activity', id: 't2', label: 'Reading https://nodejs.org/en/about' },
    { type: 'web', kind: 'page', text: 'https://nodejs.org/en/about' },
    { type: 'activity', id: 't3', label: 'Reading a web page' },
  ]);
});

test('Codex says what a web search was when it is done, and that is when it is recorded', () => {
  const translator = createCodexTranslator();
  const lines = [
    { type: 'item.started', item: { id: 'w1', type: 'web_search', query: '', action: { type: 'other' } } },
    {
      type: 'item.completed',
      item: { id: 'w1', type: 'web_search', query: 'node lts', action: { type: 'search', query: 'node lts' } },
    },
    { type: 'item.started', item: { id: 'w2', type: 'web_search', query: '', action: { type: 'other' } } },
    {
      type: 'item.completed',
      item: {
        id: 'w2',
        type: 'web_search',
        query: 'https://example.com/',
        action: { type: 'open_page', url: 'https://example.com/' },
      },
    },
    { type: 'item.completed', item: { id: 'w3', type: 'web_search', query: '', action: { type: 'other' } } },
  ];

  assert.deepEqual(
    lines.flatMap((line) => translator.push(JSON.stringify(line))),
    [
      { type: 'activity', id: 'w1', label: 'Using the web' },
      { type: 'web', kind: 'search', text: 'node lts' },
      { type: 'tool-result', id: 'w1', error: null },
      { type: 'activity', id: 'w2', label: 'Using the web' },
      { type: 'web', kind: 'page', text: 'https://example.com/' },
      { type: 'tool-result', id: 'w2', error: null },
      { type: 'activity', id: 'w3', label: 'Using the web' },
      { type: 'tool-result', id: 'w3', error: null },
    ]
  );
});

test('a reply keeps one record of its searches and pages, in order', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'flexkit-local-web-'));
  const emitted: ChatChunk[] = [
    { type: 'activity', id: 'a', label: 'Searching the web for "x"' },
    { type: 'web', kind: 'search', text: 'x' },
    { type: 'tool-result', id: 'a', error: null },
    { type: 'text-start', id: '1' },
    { type: 'text-delta', id: '1', delta: 'Found it.' },
    { type: 'text-end', id: '1' },
    { type: 'activity', id: 'b', label: 'Reading https://example.com' },
    { type: 'web', kind: 'page', text: `https://example.com/${'p'.repeat(5_000)}` },
    { type: 'tool-result', id: 'b', error: null },
  ];
  const driver: AgentDriver = {
    start: (input) => {
      for (const chunk of emitted) {
        input.onChunk(chunk);
      }

      return {
        done: Promise.resolve({ status: 'complete', error: null, sessionId: 's' }),
        interrupt: () => undefined,
      };
    },
  };

  try {
    const chats = createLocalAgentChats({
      dir: join(dir, 'chats'),
      workspaceDir: (projectId) => join(dir, 'workspaces', projectId),
      launch: () => Promise.resolve({ definition: LOCAL_AGENTS[0]!, path: '/bin/true', searchPath: '/usr/bin:/bin' }),
      drivers: { 'claude-code': driver },
      env: {},
    });
    const { chat, turn } = await chats.start('project1', {
      content: 'look it up',
      modelId: `${LOCAL_MODEL_PREFIX}claude-code`,
    });
    const stream = chats.stream(chat.id, turn.workflowRunId, 0);

    await stream?.text();

    const detail = await chats.detail('project1', chat.id);
    const parts = detail?.messages.at(-1)?.parts ?? [];
    const records = parts.filter((part) => part.type === 'data-local-web');

    assert.equal(records.length, 1);
    // The record sits where the reply first used the web.
    assert.equal(
      parts.findIndex((part) => part.type === 'data-local-web'),
      1
    );

    const { id, data } = records[0] as unknown as { id: string; data: { items: { kind: string; text: string }[] } };

    assert.equal(id, `local-web-${turn.workflowRunId}`);
    assert.deepEqual(
      data.items.map((item) => item.kind),
      ['search', 'page']
    );
    assert.equal(data.items[0]?.text, 'x');
    assert.equal(data.items[1]?.text.length, 2_000);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
