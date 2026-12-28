import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describeSyncChange, SyncChangeView } from '../../src/apps/ai/sync-change';

const operations = [
  {
    query: [
      'Start syncing shopify acme.myshopify.com',
      'Deletes records in the other system: Product.',
      'Product → product, both ways',
      '  name ↔ title',
    ].join('\n'),
    variables: { action: 'save_mapping', connectionId: 'c1' },
  },
];

void test('a sync approval lists its effects and mapping, without repeating the title', () => {
  assert.deepEqual(describeSyncChange(operations), [
    'Deletes records in the other system: Product.',
    'Product → product, both ways',
    '  name ↔ title',
  ]);
});

void test('the effects are open on the card; only the raw change is collapsed', () => {
  const html = renderToStaticMarkup(createElement(SyncChangeView, { operations }));
  const [open = '', collapsed = ''] = html.split('<details');

  assert.match(open, /Deletes records in the other system: Product\./);
  assert.match(open, /name ↔ title/);
  assert.doesNotMatch(open, /save_mapping/);
  assert.match(collapsed, /save_mapping/);
});

void test('a change with only a title shows no empty box', () => {
  const html = renderToStaticMarkup(
    createElement(SyncChangeView, { operations: [{ query: 'Pause syncing', variables: null }] })
  );

  assert.doesNotMatch(html, /sync-change|<details/);
});
