import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { LocalAgent } from '../../src/apps/ai/local-agents/api';
import {
  chatSendTarget,
  describeLocalReply,
  isSavedCopyCurrent,
  prefersLocalCopy,
  mergeChatHistories,
  openableChatId,
  platformChatId,
} from '../../src/apps/ai/local-agents/history';
import type { AgentChat } from '../../src/apps/ai/types';

function chat(id: string, at: string, title: string | null = id, modelId = 'auto'): AgentChat {
  return { createdAt: at, id, lastMessageAt: at, modelId, title, updatedAt: at };
}

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const C = '33333333-3333-4333-8333-333333333333';

test('a chat saved to Flexkit and kept on this computer is listed once, as the local chat', () => {
  const cloud = [chat(A, '2026-12-20T10:00:00Z', 'Renamed on Flexkit'), chat(B, '2026-12-19T10:00:00Z')];
  const local = [chat(`local-${A}`, '2026-12-20T10:05:00Z', 'first line'), chat(`local-${C}`, '2026-12-19T12:00:00Z')];
  const merged = mergeChatHistories(cloud, local, false);

  assert.deepEqual(
    merged.map((entry) => [entry.id, entry.title, entry.lastMessageAt]),
    [
      [`local-${A}`, 'Renamed on Flexkit', '2026-12-20T10:05:00Z'],
      [`local-${C}`, `local-${C}`, '2026-12-19T12:00:00Z'],
      [B, B, '2026-12-19T10:00:00Z'],
    ]
  );
  assert.equal(mergeChatHistories(cloud, undefined, false), cloud);
});

test('a chat only on this computer waits for its date while Flexkit has older chats to load', () => {
  const cloud = [chat(B, '2026-12-19T10:00:00Z')];
  const local = [chat(`local-${A}`, '2026-12-20T10:00:00Z'), chat(`local-${C}`, '2026-12-01T10:00:00Z')];

  assert.deepEqual(
    mergeChatHistories(cloud, local, true).map((entry) => entry.id),
    [`local-${A}`, B]
  );
  assert.deepEqual(
    mergeChatHistories(cloud, local, false).map((entry) => entry.id),
    [`local-${A}`, B, `local-${C}`]
  );
});

test('a chat opens under the id this computer has it by', () => {
  const local = [chat(`local-${A}`, '2026-12-20T10:00:00Z')];

  assert.equal(openableChatId(A, local), `local-${A}`);
  assert.equal(openableChatId(B, local), B);
  assert.equal(openableChatId(`local-${A}`, undefined), `local-${A}`);
  assert.equal(openableChatId(A, undefined), A);
  assert.equal(platformChatId(`local-${A}`), A);
  assert.equal(platformChatId(A), A);
});

test('a reply says which local agent wrote it and where', () => {
  const codex = {
    id: 'codex',
    models: [{ defaultEffort: 'low', efforts: ['low'], id: 'gpt-6.3-astra', name: 'GPT-6.3-Astra' }],
    name: 'Codex',
  } as LocalAgent;

  assert.equal(
    describeLocalReply('local-agent/codex/gpt-6.3-astra:high', [codex], true),
    'Codex · GPT-6.3-Astra, on this computer'
  );
  assert.equal(describeLocalReply('local-agent/codex', [codex], true), 'Codex, on this computer');
  // In the hosted Studio there is no desktop app to name things.
  assert.equal(
    describeLocalReply('local-agent/claude-code/opus:low', undefined, false),
    'Claude Code · opus, on a computer'
  );
  assert.equal(describeLocalReply('openai/gpt-6.2-sol:low', [codex], true), null);
  assert.equal(describeLocalReply(null, [codex], true), null);
});

test('a chat in both places opens as the copy whose model wrote last', () => {
  const local = chat(`local-${A}`, '2026-12-20T10:00:00Z');

  // A local agent wrote last and the turn is saved.
  assert.equal(
    prefersLocalCopy(local, chat(A, '2026-12-20T10:00:00.001Z', 'x', 'local-agent/codex/gpt-6.3-astra:high')),
    true
  );
  // A cloud model continued it afterwards.
  assert.equal(prefersLocalCopy(local, chat(A, '2026-12-20T11:00:00Z', 'x', 'openai/gpt-6.2-sol:low')), false);
  // A local turn after that, not saved yet.
  assert.equal(
    prefersLocalCopy(
      chat(`local-${A}`, '2026-12-20T12:00:00Z'),
      chat(A, '2026-12-20T11:00:00Z', 'x', 'openai/gpt-6.2-sol:low')
    ),
    true
  );
  // Kept on this computer.
  assert.equal(prefersLocalCopy(local, null), true);

  const cloudNewer = chat(A, '2026-12-20T11:00:00Z', 'x', 'openai/gpt-6.2-sol:low');

  assert.equal(openableChatId(`local-${A}`, [local], cloudNewer), A);
  assert.equal(openableChatId(A, [local], cloudNewer), A);
  assert.deepEqual(
    mergeChatHistories([cloudNewer], [local], false).map((entry) => entry.id),
    [A]
  );
});

test('a message goes where the picked model runs', () => {
  assert.deepEqual(chatSendTarget(`local-${A}`, 'openai/gpt-6.2-sol:low'), { chatId: A, moves: 'to-cloud' });
  assert.deepEqual(chatSendTarget(`local-${A}`, 'auto'), { chatId: A, moves: 'to-cloud' });
  assert.deepEqual(chatSendTarget(A, 'local-agent/codex'), { chatId: `local-${A}`, moves: 'to-local' });
  assert.deepEqual(chatSendTarget(A, 'auto'), { chatId: A, moves: null });
  assert.deepEqual(chatSendTarget(`local-${A}`, 'local-agent/claude-code/opus:low'), {
    chatId: `local-${A}`,
    moves: null,
  });
  assert.deepEqual(chatSendTarget(`local-${A}`, null), { chatId: `local-${A}`, moves: null });
});

test('a cloud model can continue a local chat only once Flexkit has its latest message', () => {
  const here = {
    messages: [
      { id: 'm1', status: 'complete' },
      { id: 'm2', status: 'complete' },
    ],
  };

  assert.equal(isSavedCopyCurrent(here, { messages: [{ id: 'm1' }, { id: 'm2' }] }), true);
  assert.equal(isSavedCopyCurrent(here, { messages: [{ id: 'm1' }] }), false);
  assert.equal(isSavedCopyCurrent(here, null), false);
  assert.equal(isSavedCopyCurrent(undefined, { messages: [] }), false);
});
