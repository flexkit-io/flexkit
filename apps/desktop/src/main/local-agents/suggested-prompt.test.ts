import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { LOCAL_AGENTS } from './catalog.ts';
import { createLocalAgentChats } from './chats.ts';
import { claudeCodeArgs } from './claude-code.ts';
import { codexArgs } from './codex.ts';
import type { AgentDriver } from './driver.ts';
import { createSuggestionFilter, SUGGESTED_PROMPT_NOTE } from './suggested-prompt.ts';

/** Streams a text in pieces of a size and returns what the page is shown and what is suggested. */
function stream(text: string, size: number): { shown: string; suggestion: string | null } {
  const filter = createSuggestionFilter();
  let shown = '';

  for (let at = 0; at < text.length; at += size) {
    shown += filter.push('t', text.slice(at, at + size));
    assert.ok(!shown.endsWith('<next'), 'the beginning of a mark is never shown');
  }

  shown += filter.end('t');

  return { shown, suggestion: filter.suggestion() };
}

test('the marked line leaves the reply and becomes the suggestion, however the text is cut up', () => {
  const text = 'Two products have no price.\n\n<next-prompt>Yes, add the missing prices</next-prompt>\n';

  for (let size = 1; size <= text.length; size += 1) {
    const { shown, suggestion } = stream(text, size);

    assert.equal(shown.trim(), 'Two products have no price.', size.toString());
    assert.equal(suggestion, 'Yes, add the missing prices', size.toString());
  }
});

test('ordinary text passes through unchanged, also when it looks like the start of a mark', () => {
  for (const text of [
    'a < b and <next> is a tag <next-',
    'I write `<next-prompt>like this</next-prompt>` at the end.',
    `<next-prompt>${'x'.repeat(700)}`,
  ]) {
    for (const size of [1, 7, text.length]) {
      assert.deepEqual(stream(text, size), { shown: text, suggestion: null });
    }
  }
});

test('a suggestion that is cut off, empty or too long is dropped, and is not shown either', () => {
  for (const text of [
    'Done.<next-prompt>Add the mis',
    'Done.<next-prompt> </next-prompt>',
    `Done.<next-prompt>${'x'.repeat(300)}</next-prompt>`,
  ]) {
    assert.deepEqual(stream(text, 5), { shown: 'Done.', suggestion: null });
  }
});

test('a suggestion is one plain line, and only counts at the end of the reply', () => {
  assert.equal(stream('<next-prompt>\n"Add the\u200b\nprices"\n</next-prompt>', 4).suggestion, 'Add the prices');
  assert.equal(stream('<next-prompt>Add prices</next-prompt>\nOne more thing.', 4).suggestion, null);

  const filter = createSuggestionFilter();

  filter.push('a', '<next-prompt>Add prices</next-prompt>');
  filter.end('a');
  filter.reset();
  assert.equal(filter.suggestion(), null);
});

test('both agents are told how to suggest, with and without folders', () => {
  for (const folders of [[], ['/Users/someone/data']]) {
    const claude = claudeCodeArgs({ sessionId: 's', resume: true, folders });
    const codex = codexArgs({ folders }).find((arg) => arg.startsWith('developer_instructions=')) ?? '=""';

    assert.ok(claude[claude.indexOf('--append-system-prompt') + 1]?.endsWith(SUGGESTED_PROMPT_NOTE));
    assert.ok((JSON.parse(codex.slice(codex.indexOf('=') + 1)) as string).endsWith(SUGGESTED_PROMPT_NOTE));
  }
});

test('a chat streams and saves the suggestion as its own part, and a stopped reply suggests nothing', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'flexkit-suggested-'));
  let status: 'complete' | 'interrupted' = 'complete';
  const driver: AgentDriver = {
    start: ({ onChunk }) => {
      onChunk({ type: 'text-start', id: 'a' });
      onChunk({ type: 'text-delta', id: 'a', delta: 'Two have no price.\n\n<next-' });
      onChunk({ type: 'text-delta', id: 'a', delta: 'prompt>Add the prices</next-prompt>' });
      onChunk({ type: 'text-end', id: 'a' });

      return { done: Promise.resolve({ status, error: null, sessionId: 's' }), interrupt: () => undefined };
    },
  };
  const chats = createLocalAgentChats({
    dir: join(dir, 'chats'),
    workspaceDir: (projectId) => join(dir, 'workspaces', projectId),
    launch: () => Promise.resolve({ definition: LOCAL_AGENTS[0]!, path: '/bin/true', searchPath: '/usr/bin', env: {} }),
    drivers: { 'claude-code': driver },
    env: { PATH: '/usr/bin' },
  });

  try {
    const { chat, turn } = await chats.start('project1', { content: 'hi', modelId: 'local-agent/claude-code' });
    const streamed = (await chats.stream(chat.id, turn.workflowRunId, 0)?.text()) ?? '';
    const text = { type: 'text', text: 'Two have no price.' };
    const suggested = { type: 'data-suggested-prompt', data: { prompt: 'Add the prices' } };

    assert.ok(streamed.includes(JSON.stringify(suggested)));
    assert.ok(!streamed.includes('next-prompt'));

    const reply = (await chats.detail('project1', chat.id))?.messages.at(-1);

    assert.deepEqual(reply?.parts, [text, suggested]);
    assert.equal(reply?.textContent, 'Two have no price.');
    assert.deepEqual((await chats.turn('project1', chat.id, reply?.id ?? ''))?.assistantMessage.parts, [
      text,
      suggested,
    ]);

    status = 'interrupted';

    const next = await chats.send('project1', chat.id, { content: 'again' });

    await chats.stream(chat.id, next?.workflowRunId ?? '', 0)?.text();
    assert.deepEqual((await chats.detail('project1', chat.id))?.messages.at(-1)?.parts, [text]);
  } finally {
    chats.shutdown();
    await rm(dir, { recursive: true, force: true });
  }
});
