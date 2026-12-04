import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  GRAPHQL_WARMUP_BODY,
  GRAPHQL_WARMUP_IDLE_MS,
  GraphQLWarmup,
  getGraphQLWarmupUrl,
} from '../src/graphql-client/warmup';

function setup() {
  let now = 1_000_000;
  let sent = 0;
  const warmup = new GraphQLWarmup(
    () => {
      sent += 1;
    },
    () => now
  );

  return {
    warmup,
    advance: (ms: number) => {
      now += ms;
    },
    sent: () => sent,
  };
}

describe('GraphQLWarmup', () => {
  it('warms up on the first sign of the person', () => {
    const { warmup, sent } = setup();

    assert.equal(warmup.noteActivity(), true);
    assert.equal(sent(), 1);
  });

  it('does not warm up again while the backend is in use', () => {
    const { warmup, advance, sent } = setup();

    warmup.noteActivity();
    advance(GRAPHQL_WARMUP_IDLE_MS - 1);
    assert.equal(warmup.noteActivity(), false);

    warmup.noteTraffic();
    advance(GRAPHQL_WARMUP_IDLE_MS - 1);
    assert.equal(warmup.noteActivity(), false);
    assert.equal(sent(), 1);
  });

  it('warms up again after a pause without requests', () => {
    const { warmup, advance, sent } = setup();

    warmup.noteTraffic();
    advance(GRAPHQL_WARMUP_IDLE_MS);
    assert.equal(warmup.noteActivity(), true);
    assert.equal(warmup.noteActivity(), false);
    assert.equal(sent(), 1);
  });
});

describe('warm-up request', () => {
  it('goes to the project GraphQL route with a query any backend can run', () => {
    assert.equal(getGraphQLWarmupUrl('abcdefghij'), '/api/flexkit/abcdefghij/graphql?warmup=1');
    assert.deepEqual(JSON.parse(GRAPHQL_WARMUP_BODY), { query: 'query FlexkitWarmup { __typename }' });
  });
});
