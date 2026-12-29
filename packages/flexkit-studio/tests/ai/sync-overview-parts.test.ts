import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { SyncState } from '../../src/apps/ai/plugin-types';
import {
  directionLabel,
  externalTypeLabel,
  fixPrompt,
  isBehind,
  isSyncBusy,
  loadedLabel,
  problemLabel,
  progressLabel,
  progressShare,
  syncStatus,
} from '../../src/apps/ai/sync-overview-parts';

const sync = (over: Partial<SyncState>): SyncState => ({
  state: 'syncing',
  lastChangeAt: null,
  types: [],
  lastDay: { applied: 0, failed: 0 },
  activeRecordsThisMonth: 0,
  attention: { total: 0 },
  ...over,
});
const problem = { entity: 'product', recordId: 'p', externalType: 'Product', externalId: 'g', createdAt: 't' };

describe('syncStatus', () => {
  it('names each state, and one a newer platform may add', () => {
    assert.equal(syncStatus(sync({ state: 'first_sync' })).label, 'First sync');
    assert.equal(syncStatus(sync({})).label, 'Syncing');
    assert.equal(syncStatus(sync({ state: 'paused' })).label, 'Paused');
    assert.equal(syncStatus(sync({ state: 'something_new' })).label, 'Not running');
  });

  it('is sending until every existing record is queued', () => {
    const sending = { startedAt: 't', queued: 12 };

    assert.equal(syncStatus(sync({ sending: { ...sending, done: false } })).label, 'Sending your records');
    assert.equal(syncStatus(sync({ sending: { ...sending, done: true } })).label, 'Syncing');
    // Paused wins: nothing is sent.
    assert.equal(syncStatus(sync({ state: 'paused', sending: { ...sending, done: false } })).label, 'Paused');
  });

  it('is read often only while numbers move', () => {
    assert.equal(isSyncBusy(sync({ state: 'first_sync' })), true);
    assert.equal(isSyncBusy(sync({})), false);
    assert.equal(isSyncBusy(null), false);
    assert.equal(isSyncBusy(undefined), false);
  });
});

it('writes type names and directions for people', () => {
  assert.equal(externalTypeLabel('ProductVariant'), 'Product variant');
  assert.equal(externalTypeLabel('Product'), 'Product');
  assert.equal(directionLabel('in', 'Shopify'), 'from Shopify to Flexkit');
  assert.equal(directionLabel('both', 'Shopify'), 'both ways');
});

it('counts the first sync, with a total only when it is known', () => {
  assert.equal(progressLabel({ state: 'loading', loaded: 340, total: 1240 }), '340 of 1,240 loaded');
  assert.equal(progressLabel({ state: 'loading', loaded: 0 }), '0 loaded');
  assert.equal(progressLabel({ state: 'loading', total: 9 }), 'Loading');
  assert.equal(progressLabel({ state: 'waiting' }), 'Waiting');
  assert.equal(progressLabel({ state: 'waiting', total: 17 }), '0 of 17 loaded');
  assert.equal(progressLabel({ state: 'done', loaded: 9 }), 'Loaded');
});

it('fills the bar from the start to the end, when the share is known', () => {
  assert.equal(progressShare({ state: 'waiting', total: 17 }), 0);
  assert.equal(progressShare({ state: 'loading', loaded: 5, total: 20 }), 0.25);
  assert.equal(progressShare({ state: 'loading', loaded: 25, total: 20 }), 1);
  assert.equal(progressShare({ state: 'done' }), 1);
  assert.equal(progressShare({ state: 'waiting', total: 0 }), 0);
  assert.equal(progressShare({ state: 'waiting' }), null);
  assert.equal(progressShare({ state: 'loading', loaded: 5 }), null);
  assert.equal(progressShare({ state: 'loading', total: 20 }), null);
});

it('sums up what the first sync read', () => {
  const loaded = [
    { type: 'Product', count: 1200 },
    { type: 'ProductVariant', count: 1 },
    { type: 'Category', count: 2 },
    { type: 'Collection', count: 0 },
  ];

  assert.equal(loadedLabel(loaded), '1,200 products, 1 product variant, 2 categories');
  assert.equal(loadedLabel([]), '');
});

it('notices what started or finished since the page was read', () => {
  const lastFirstSync = { finishedAt: 't1', loaded: [] };
  const done = sync({ lastFirstSync });

  assert.equal(isBehind(null, { state: null, firstSyncFinishedAt: null }), false);
  assert.equal(isBehind(null, { state: 'first_sync', firstSyncFinishedAt: null }), true);
  assert.equal(isBehind(done, { state: 'syncing', firstSyncFinishedAt: 't1' }), false);
  assert.equal(isBehind(done, { state: 'paused', firstSyncFinishedAt: 't1' }), true);
  // One that started and ended between two looks.
  assert.equal(isBehind(done, { state: 'syncing', firstSyncFinishedAt: 't2' }), true);
  assert.equal(isBehind(sync({}), { state: 'syncing', firstSyncFinishedAt: null }), false);
  // Paused during another first sync: the overview leaves the last one out, so it never matches.
  assert.equal(isBehind(sync({ state: 'paused' }), { state: 'paused', firstSyncFinishedAt: 't1' }), false);
});

it('says what is wrong with a record, with or without the message', () => {
  assert.equal(
    problemLabel({ ...problem, kind: 'field_conflict', attributes: ['title', 'status'] }),
    'Changed on both sides: title, status'
  );
  assert.equal(
    problemLabel({ ...problem, kind: 'unmatched', attributes: ['title'] }),
    'No clear match on the other side'
  );
  assert.equal(
    problemLabel({ ...problem, kind: 'unmatched', reason: 'Several records match it.' }),
    'Several records match it.'
  );
  assert.equal(problemLabel({ ...problem, kind: 'failed_write' }), 'Could not be synced');
  assert.equal(
    problemLabel({ ...problem, kind: 'failed_write', message: 'Title is blank' }),
    'Could not be synced: Title is blank'
  );
  assert.equal(problemLabel({ ...problem, kind: 'new_kind' }), 'Needs a decision');
});

it('prepares the message about the problems', () => {
  assert.match(fixPrompt('Shopify', 'trail-gear', 1), /has 1 problem waiting/);
  assert.match(fixPrompt('Shopify', 'trail-gear', 1200), /has 1,200 problems waiting/);
});
