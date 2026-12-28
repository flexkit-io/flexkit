import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  commitItems,
  countFitting,
  formatList,
  isListText,
  listFromValue,
  parseList,
  removeItem,
  typeItem,
} from '../src/core/text-list';

describe('text list', () => {
  it('reads and writes separated text, without blanks and repeats', () => {
    assert.deepEqual(parseList(' winter,sale,, winter '), ['winter', 'sale']);
    assert.equal(formatList(['winter', ' sale ', '', 'winter']), 'winter, sale');

    for (const value of [null, undefined, '', ' , ', 5, {}]) {
      assert.deepEqual(parseList(value), []);
    }
  });

  it('takes any separator, so items can hold commas', () => {
    assert.deepEqual(parseList('Machine wash, cold\nDo not bleach', '\n'), ['Machine wash, cold', 'Do not bleach']);
    assert.equal(formatList(['Machine wash, cold', 'Do not bleach'], '\n'), 'Machine wash, cold\nDo not bleach');
    assert.equal(formatList(['a, b', 'c'], ';'), 'a, b; c');
    assert.deepEqual(parseList('a | b|c', ' | '), ['a', 'b', 'c']);
    assert.equal(formatList(['a', 'b'], ' | '), 'a | b');
    // An empty separator can't divide anything.
    assert.deepEqual(parseList('a, b', ''), ['a', 'b']);

    const lines = typeItem(listFromValue('', '\n'), 'Machine wash, cold');

    assert.deepEqual([lines.items, lines.draft], [[], 'Machine wash, cold']);
    assert.deepEqual(commitItems(lines).items, ['Machine wash, cold']);
  });

  it('keeps the stored text until someone edits it', () => {
    const state = listFromValue('winter,sale');

    assert.equal(state.value, 'winter,sale');
    // Leaving the field without typing changes nothing.
    assert.equal(commitItems(state).value, 'winter,sale');
  });

  it('has the item being typed in the value before it is finished', () => {
    const typing = typeItem(listFromValue('winter'), 'sa');

    assert.deepEqual([typing.value, typing.items, typing.draft], ['winter, sa', ['winter'], 'sa']);

    const done = commitItems(typeItem(typing, 'sale'));

    assert.deepEqual([done.value, done.items, done.draft], ['winter, sale', ['winter', 'sale'], '']);
  });

  it('finishes an item at the separator', () => {
    const state = typeItem(listFromValue(''), 'winter, s');

    assert.deepEqual([state.value, state.items, state.draft], ['winter, s', ['winter'], 's']);
  });

  it('adds every item of a pasted list or column, and none twice', () => {
    assert.deepEqual(commitItems(listFromValue('winter'), 'sale, winter\r\nnew').items, ['winter', 'sale', 'new']);
    assert.equal(commitItems(typeItem(listFromValue('winter'), 'winter')).value, 'winter');
    assert.equal(isListText('a, b'), true);
    assert.equal(isListText('a, b', ';'), false);
    assert.equal(isListText('a\nb', ';'), true);
    // One cell copied from a spreadsheet ends with a line break.
    assert.equal(isListText('a\n'), false);
  });

  it('removes an item and keeps the draft', () => {
    const state = removeItem(typeItem(listFromValue('winter, sale'), 'ne'), 'winter');

    assert.deepEqual([state.value, state.items, state.draft], ['sale, ne', ['sale'], 'ne']);
    assert.equal(removeItem(listFromValue('winter'), 'winter').value, '');
  });

  it('counts the items that fit on a line, keeping room for how many more there are', () => {
    assert.equal(countFitting([50, 100, 150], 150, 40), 3);
    assert.equal(countFitting([50, 100, 150], 149, 40), 2);
    assert.equal(countFitting([50, 100, 150], 139, 40), 1);
    assert.equal(countFitting([200, 260], 100, 40), 1);
    assert.equal(countFitting([], 100, 40), 0);
  });
});
