import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { AgentChatMessage, AgentChatMessageStatus } from '../../src/apps/ai/types';
import {
  getComposerAction,
  getFollowUpLabel,
  getDeliveredMidTurnMessageIds,
  getNextQueuedMessage,
  getSuggestedPrompt,
  isAcceptSuggestionKey,
  splitLiveTurn,
} from '../../src/apps/ai/agent/follow-ups';

function message(id: string, role: 'assistant' | 'user', status: AgentChatMessageStatus): AgentChatMessage {
  return { createdAt: id, error: null, id, parts: [], role, status, textContent: id, workflowRunId: null };
}

describe('splitLiveTurn', () => {
  it('finds the running turn behind the follow-ups sent after it', () => {
    const user = message('u1', 'user', 'complete');
    const live = message('a1', 'assistant', 'streaming');
    const steer = message('u2', 'user', 'steering');
    const queued = message('u3', 'user', 'queued');

    assert.deepEqual(splitLiveTurn([user, live, steer, queued]), { after: [steer, queued], before: [user], live });
    assert.deepEqual(splitLiveTurn([user, live]), { after: [], before: [user], live });
  });

  it('reports no live turn once the last assistant message has settled', () => {
    const user = message('u1', 'user', 'complete');
    const done = message('a1', 'assistant', 'complete');
    const queued = message('u2', 'user', 'queued');

    assert.deepEqual(splitLiveTurn([user, done, queued]), { after: [], before: [user, done, queued], live: null });
    assert.deepEqual(splitLiveTurn([]), { after: [], before: [], live: null });
  });
});

describe('follow-up helpers', () => {
  it('labels waiting follow-ups and finds the next queued one', () => {
    assert.equal(getFollowUpLabel('steering'), 'Picked up at the next step');
    assert.equal(getFollowUpLabel('queued'), 'Sends when this turn ends');
    assert.equal(getFollowUpLabel('complete'), null);

    const first = message('u2', 'user', 'queued');
    const second = message('u3', 'user', 'queued');

    assert.equal(getNextQueuedMessage([message('u1', 'user', 'complete'), first, second]), first);
    assert.equal(getNextQueuedMessage([message('u1', 'user', 'steering')]), null);
    // A queued monitor event is started by the server, which checks the monitor's credit cap.
    assert.equal(getNextQueuedMessage([{ ...message('m1', 'user', 'queued'), kind: 'monitor_event' }, second]), second);
  });

  it('finds the follow-ups a reply shows in place', () => {
    const reply = {
      ...message('a1', 'assistant', 'complete'),
      parts: [
        { type: 'text', text: 'Hi' },
        { type: 'data-mid-turn-message', data: { messageId: 'u2', text: 'x', attachments: [] } },
      ],
    };

    assert.deepEqual([...getDeliveredMidTurnMessageIds([message('u1', 'user', 'complete'), reply])], ['u2']);
    assert.equal(getDeliveredMidTurnMessageIds([message('u1', 'user', 'complete')]).size, 0);
  });

  it('turns the stop button into a send button as soon as there is a draft', () => {
    assert.equal(getComposerAction({ hasDraft: false, streaming: true }), 'stop');
    assert.equal(getComposerAction({ hasDraft: true, streaming: true }), 'send');
    assert.equal(getComposerAction({ hasDraft: false, streaming: false }), 'send');
  });
});

describe('getSuggestedPrompt', () => {
  const reply = (id: string, prompt: unknown, status: AgentChatMessageStatus = 'complete'): AgentChatMessage => ({
    ...message(id, 'assistant', status),
    parts: [
      { type: 'text', text: 'Done.' },
      { type: 'data-suggested-prompt', data: { prompt } },
    ],
  });
  const user = message('u1', 'user', 'complete');

  it('offers what the latest reply suggests', () => {
    assert.equal(getSuggestedPrompt([user, reply('a1', ' Add the missing prices ')]), 'Add the missing prices');
    assert.equal(getSuggestedPrompt([reply('a1', 'Old'), user, reply('a2', 'New')]), 'New');
  });

  it('offers nothing from an older, failed or unfinished reply, or while a sent message waits', () => {
    assert.equal(getSuggestedPrompt([]), null);
    assert.equal(getSuggestedPrompt([reply('a1', 'Old'), user, message('a2', 'assistant', 'complete')]), null);
    assert.equal(getSuggestedPrompt([user, { ...reply('a1', 'x', 'failed'), error: 'It broke' }]), null);
    assert.equal(getSuggestedPrompt([user, reply('a1', 'x', 'streaming')]), null);
    assert.equal(getSuggestedPrompt([user, reply('a1', 'x'), message('u2', 'user', 'queued')]), null);
    assert.equal(getSuggestedPrompt([user, reply('a1', '  ')]), null);
    assert.equal(getSuggestedPrompt([user, reply('a1', 7)]), null);
  });
});

describe('isAcceptSuggestionKey', () => {
  const tab = { altKey: false, ctrlKey: false, isComposing: false, key: 'Tab', metaKey: false, shiftKey: false };

  it('is plain Tab only', () => {
    assert.equal(isAcceptSuggestionKey(tab), true);

    for (const other of [{ key: 'Enter' }, { shiftKey: true }, { ctrlKey: true }, { isComposing: true }]) {
      assert.equal(isAcceptSuggestionKey({ ...tab, ...other }), false);
    }
  });
});
