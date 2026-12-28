import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { LOCAL_AGENTS } from './catalog.ts';
import { createLocalAgentChats, LOCAL_MODEL_PREFIX } from './chats.ts';
import { createClaudeCodeTranslator } from './claude-code.ts';
import type { AgentDriver, ChatChunk } from './driver.ts';
import { NOT_FETCHED } from './local-actions.ts';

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
  const answer = (id: string, refusal: string | null = null): string =>
    JSON.stringify({
      type: 'user',
      message: {
        content: [
          refusal === null
            ? { type: 'tool_result', tool_use_id: id, content: 'ok' }
            : { type: 'tool_result', tool_use_id: id, is_error: true, content: refusal },
        ],
      },
    });
  const chunks = [
    event({ type: 'message_start' }),
    ...call(0, 't1', 'WebSearch', { query: 'node lts' }),
    ...call(1, 't2', 'WebFetch', { url: 'https://nodejs.org/en/about', prompt: 'which is lts?' }),
    ...call(2, 't3', 'WebFetch', {}),
    ...call(3, 't4', 'WebFetch', { url: 'http://127.0.0.1:3005/' }),
    ...call(4, 't5', 'WebFetch', { url: 'https://gone.example/' }),
    ...call(5, 't6', 'WebFetch', { url: 'https://slow.example/' }),
    answer('t1'),
    answer('t2'),
    answer('t4', `${NOT_FETCHED} That address is on this computer or its network.`),
    answer('t5', 'Request failed with status code 404'),
  ].flatMap((line) => translator.push(line));

  // A search or page joins the record when its answer comes: one the app refused was never sent.
  assert.deepEqual(chunks, [
    { type: 'activity', id: 't1', label: 'Searching the web for "node lts"' },
    { type: 'activity', id: 't2', label: 'Reading https://nodejs.org/en/about' },
    { type: 'activity', id: 't3', label: 'Reading a web page' },
    { type: 'activity', id: 't4', label: 'Reading http://127.0.0.1:3005/' },
    { type: 'activity', id: 't5', label: 'Reading https://gone.example/' },
    { type: 'activity', id: 't6', label: 'Reading https://slow.example/' },
    { type: 'web', kind: 'search', text: 'node lts' },
    { type: 'tool-result', id: 't1', error: null },
    { type: 'web', kind: 'page', text: 'https://nodejs.org/en/about' },
    { type: 'tool-result', id: 't2', error: null },
    {
      type: 'tool-result',
      id: 't4',
      error: `${NOT_FETCHED} That address is on this computer or its network.`,
    },
    // A page that failed on the way was still asked for.
    { type: 'web', kind: 'page', text: 'https://gone.example/' },
    { type: 'tool-result', id: 't5', error: 'Request failed with status code 404' },
  ]);
  // A fetch cut short by a stop may have gone out, so it is kept.
  assert.deepEqual(translator.end(), [{ type: 'web', kind: 'page', text: 'https://slow.example/' }]);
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
      launch: () =>
        Promise.resolve({ definition: LOCAL_AGENTS[0]!, path: '/bin/true', searchPath: '/usr/bin:/bin', env: {} }),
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
