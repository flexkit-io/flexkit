import assert from 'node:assert/strict';
import { test } from 'node:test';
import { splitRichOutput } from './rich-output.ts';

const root = { op: 'add', path: '/root', value: 'chart' };
const chart = {
  op: 'add',
  path: '/elements/chart',
  value: { type: 'BarChart', props: { data: [{ category: 'Shoes', products: 42 }] }, children: [] },
};
const spec = (patch: object): object => ({ type: 'data-spec', data: { type: 'patch', patch } });

test('leaves a plain reply as one text part', () => {
  assert.deepEqual(splitRichOutput('Hello.\n\n- one\n- two'), [{ type: 'text', text: 'Hello.\n\n- one\n- two' }]);
});

test('turns a spec fence into patch parts and keeps the text around it', () => {
  const text = `Shoes lead.\n\n\`\`\`spec\n${JSON.stringify(root)}\n${JSON.stringify(chart)}\n\`\`\`\n\nAnything else?`;

  assert.deepEqual(splitRichOutput(text), [
    { type: 'text', text: 'Shoes lead.' },
    spec(root),
    spec(chart),
    { type: 'text', text: 'Anything else?' },
  ]);
});

test('reads bare patch lines, and drops another fence put around them', () => {
  const bare = `Here it is:\n${JSON.stringify(root)}\n${JSON.stringify(chart)}`;
  const fenced = `Here it is:\n\`\`\`json\n${JSON.stringify(root)}\n${JSON.stringify(chart)}\n\`\`\``;
  const expected = [{ type: 'text', text: 'Here it is:' }, spec(root), spec(chart)];

  assert.deepEqual(splitRichOutput(bare), expected);
  assert.deepEqual(splitRichOutput(fenced), expected);
});

test('keeps ordinary code blocks and JSON that is not a patch', () => {
  const text = 'Run this:\n```json\n{"name":"shoes"}\n```\nand `{"op":"add"}` inline.';

  assert.deepEqual(splitRichOutput(text), [{ type: 'text', text }]);
});

test('drops what is not a patch inside a spec fence, and survives one cut short', () => {
  assert.deepEqual(splitRichOutput(`\`\`\`spec\nnot json\n${JSON.stringify(root)}\n{"op":"add","pa`), [spec(root)]);
});
