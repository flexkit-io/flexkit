import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { accountAddressProblem, findPastedPluginToken, matchesTokenPattern } from '../../src/apps/ai/plugin-token-format';

const tinybird = {
  connect: {
    helpUrl: null,
    pattern: '^p\\.[A-Za-z0-9_.-]{20,}$',
    placeholder: null,
    tokenLabel: 'Tinybird token',
    type: 'api-token' as const,
  },
  id: 'tinybird',
  name: 'Tinybird',
};
const notion = { connect: { type: 'oauth' as const }, id: 'notion', name: 'Notion' };
const token = 'p.eyJ1IjoiYWJjZGVmZ2hpamtsbW5vcCJ9';

describe('pasted plugin tokens', () => {
  it('finds a token anywhere in a message, quoted or followed by punctuation', () => {
    assert.equal(findPastedPluginToken(token, [notion, tinybird])?.plugin.id, 'tinybird');
    assert.deepEqual(findPastedPluginToken(`here is my token: "${token}".`, [tinybird])?.tokens, [token]);
  });

  it('finds every token, also glued to a label or inside brackets', () => {
    const other = 'p.eyJ1Ijoienl4d3Z1dHNycXBvbm1sayJ9';

    assert.deepEqual(findPastedPluginToken(`token=${token} and (${other})!`, [tinybird])?.tokens, [token, other]);
    assert.deepEqual(findPastedPluginToken(`https://api.tinybird.co/v0/pipes?token=${token}`, [tinybird])?.tokens, [
      token,
    ]);
  });

  it('ignores a plugin whose token pattern is empty or does not compile', () => {
    assert.equal(
      findPastedPluginToken('how many signups?', [{ ...tinybird, connect: { ...tinybird.connect, pattern: '' } }]),
      null
    );
    assert.equal(
      findPastedPluginToken('how many signups?', [{ ...tinybird, connect: { ...tinybird.connect, pattern: '([' } }]),
      null
    );
  });

  it('leaves ordinary messages alone', () => {
    assert.equal(findPastedPluginToken('p.s. how many signups this week?', [tinybird]), null);
    assert.equal(findPastedPluginToken(token, [notion]), null);
    assert.equal(
      findPastedPluginToken(token, [{ ...tinybird, connect: { ...tinybird.connect, pattern: null } }]),
      null
    );
  });

  it('never blocks on a pattern that is not a valid regular expression', () => {
    assert.equal(matchesTokenPattern('anything', '(['), true);
    assert.equal(matchesTokenPattern('anything', null), true);
  });
});

describe('account addresses', () => {
  it('accepts store addresses with or without https, folders and stray spaces', () => {
    for (const address of ['shop.example.com', 'https://shop.example.com', ' https://example.com/store/ ', 'mystore.com\n']) {
      assert.equal(accountAddressProblem(address), null, address);
    }
  });

  it('explains http and malformed addresses, and waits on an empty field', () => {
    assert.equal(accountAddressProblem('http://shop.example.com'), 'Use the https:// address of the store.');
    assert.equal(accountAddressProblem('localhost'), 'Enter an address like https://your-store.com.');
    assert.equal(accountAddressProblem('shop example.com'), 'Enter an address like https://your-store.com.');
    assert.equal(accountAddressProblem('  '), null);
  });
});
