import assert from 'node:assert/strict';
import { test } from 'node:test';
import { catchUpPrompt } from './catch-up.ts';

test('with nothing missed, the prompt is the message itself', () => {
  assert.equal(catchUpPrompt([], 'hello'), 'hello');
  assert.equal(catchUpPrompt([{ role: 'assistant', textContent: '  ' }], 'hello'), 'hello');
});

test('missed messages are handed over as background, and the oldest go first when there is too much', () => {
  const prompt = catchUpPrompt(
    [
      { role: 'user', textContent: 'How many products?' },
      { role: 'assistant', textContent: 'There are 24.' },
    ],
    'And customers?'
  );

  assert.match(prompt, /^This conversation went on without you/);
  assert.match(prompt, /The person:\nHow many products\?\n\nAnother assistant:\nThere are 24\./);
  assert.equal(prompt.endsWith("The person's new message, which is the one to answer:\n\nAnd customers?"), true);

  const long = catchUpPrompt(
    [
      { role: 'user', textContent: `OLDEST ${'a'.repeat(11_000)}` },
      ...Array.from({ length: 6 }, (_, index) => ({
        role: 'assistant' as const,
        textContent: `${index.toString()} ${'b'.repeat(11_000)}`,
      })),
      { role: 'assistant', textContent: `HUGE ${'c'.repeat(50_000)}` },
    ],
    'next'
  );

  assert.equal(long.includes('OLDEST'), false);
  assert.equal(long.includes('[Earlier messages are left out.]'), true);
  assert.equal(long.includes('[…cut short]'), true);
  assert.ok(long.length < 80_000);
});
