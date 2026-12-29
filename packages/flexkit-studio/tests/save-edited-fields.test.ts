import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parse } from 'graphql';
import type { Schema } from '../src/core/types';
import { applySaved, forgetFailed, getPreviousValues, isEditedSince } from '../src/form/saved-values';
import { getEntityCreateMutation, getEntityUpdateMutation } from '../src/graphql-client/queries';
import type { FormEntityItem, FormFieldValue } from '../src/graphql-client/types';

const attribute = (name: string, dataType: string, scope: string, inputType = 'text') => ({
  name,
  label: name,
  dataType,
  scope,
  inputType,
});

const schema = [
  {
    name: 'Variant',
    plural: 'variants',
    attributes: [
      attribute('sku', 'string', 'global'),
      attribute('stock', 'int', 'global', 'number'),
      attribute('active', 'boolean', 'global', 'switch'),
      attribute('title', 'string', 'local'),
      attribute('subtitle', 'string', 'local'),
      {
        ...attribute('product', 'string', 'relationship', 'relationship'),
        relationship: { mode: 'single', entity: 'Product', field: 'name' },
      },
    ],
  },
  { name: 'Product', plural: 'products', attributes: [attribute('name', 'string', 'global')] },
] as unknown as Schema;

const { attributes } = schema[0];
const field = (value: unknown, extra: Partial<FormFieldValue> = {}) =>
  ({ value, disabled: false, scope: 'default', _id: '', ...extra }) as FormFieldValue;

const loaded: FormEntityItem = {
  sku: field('A-1'),
  stock: field(10),
  active: field(null),
  title: field('Board', { _id: 'v1:title' }),
  subtitle: field(null, { _id: undefined }),
  product: field({ _id: 'p1' }, { _id: 'p1' }),
};

/** The `update` argument of the mutation, without spaces. */
function written(original: FormEntityItem, data: FormEntityItem): string {
  const mutation = getEntityUpdateMutation('variants', 'v1', 'default', schema, original, data);

  parse(mutation);

  return (/update: \{([\s\S]*?)\n {4}\}\n {2}\) \{/.exec(mutation)?.[1] ?? 'NO MATCH').replace(/\s+/g, '');
}

describe('saving a record', () => {
  it('writes only the edited field', () => {
    assert.equal(written(loaded, { ...loaded, sku: field('A-2') }), 'sku:{set:"A-2"}');
    assert.equal(
      written(loaded, { ...loaded, title: field('Deck', { _id: 'v1:title' }) }),
      'title:[{update:{node:{default:{set:"Deck"}}}}]'
    );
  });

  it('writes nothing for unedited fields, also when an empty field was touched', () => {
    assert.equal(written(loaded, { ...loaded, active: field(''), subtitle: field('') }), '');
  });

  it('writes zero, false and cleared values', () => {
    assert.equal(
      written(loaded, { ...loaded, stock: field(0), active: field(false) }),
      'stock:{set:0}active:{set:false}'
    );
    assert.equal(written(loaded, { ...loaded, stock: field('') }), 'stock:{set:null}');
    assert.equal(written(loaded, { ...loaded, sku: field('') }), 'sku:{set:""}');
  });

  it('writes a scoped value that goes to or from the default', () => {
    const own = field('Board', { _id: 'v1:title' });
    const inherited = { ...own, disabled: true };

    assert.match(written({ ...loaded, title: own }, { ...loaded, title: inherited }), /set:null/);
    assert.match(written({ ...loaded, title: inherited }, { ...loaded, title: own }), /set:"Board"/);
  });

  it('tells an own empty text from the default value', () => {
    const empty = field('', { _id: 'v1:title' });
    const inherited = field('Board', { _id: 'v1:title', disabled: true });

    assert.match(written({ ...loaded, title: inherited }, { ...loaded, title: empty }), /set:""/);
    assert.match(written({ ...loaded, title: empty }, { ...loaded, title: { ...empty, disabled: true } }), /set:null/);
  });

  it('creates a scoped value that had none', () => {
    assert.match(written(loaded, { ...loaded, subtitle: field('New', { _id: undefined }) }), /^subtitle:\[\{create:/);
  });

  it('writes a value without a known original', () => {
    assert.equal(written({}, { sku: field('A-1') }), 'sku:{set:"A-1"}');
  });

  it('still writes every filled field of a new record', () => {
    const mutation = getEntityCreateMutation('variants', schema, loaded, 'v1');

    assert.match(JSON.stringify(mutation), /A-1/);
    assert.match(JSON.stringify(mutation), /stock: 10/);
  });
});

describe('saving the same form again', () => {
  const save = (saved: FormEntityItem, values: FormEntityItem) => {
    const previous = getPreviousValues(loaded, saved, attributes);

    return { update: written(previous, values), saved: applySaved(saved, { values, previous }) };
  };

  it('writes a value changed back to the one that was loaded', () => {
    const first = save(loaded, { ...loaded, stock: field(15) });
    const second = save(first.saved, { ...loaded, stock: field(10) });

    assert.equal(first.update, 'stock:{set:15}');
    assert.equal(second.update, 'stock:{set:10}');
  });

  it('does not write an earlier edit again', () => {
    const first = save(loaded, { ...loaded, stock: field(15) });

    assert.equal(save(first.saved, { ...loaded, stock: field(15), sku: field('A-2') }).update, 'sku:{set:"A-2"}');
  });

  it('keeps values loaded while the save was under way', () => {
    const values = { ...loaded, sku: field('A-2') };
    const saved = applySaved({ ...loaded, stock: field(8) }, { values, previous: loaded });

    assert.equal(saved.stock.value, 8);
    assert.equal(saved.sku.value, 'A-2');
  });

  it('writes the fields of a failed save again, whatever they hold', () => {
    const values = { ...loaded, stock: field(15) };
    const saved = forgetFailed(loaded, { values, previous: loaded });

    assert.equal(save(saved, values).update, 'stock:{set:15}');
    assert.equal(save(saved, { ...loaded, sku: field('A-2') }).update, 'sku:{set:"A-2"}stock:{set:10}');
  });

  it('notices edits made while a save runs', () => {
    assert.equal(isEditedSince(loaded, { ...loaded, stock: field(10) }), false);
    assert.equal(isEditedSince(loaded, { ...loaded, stock: field(11) }), true);
    assert.equal(
      isEditedSince(loaded, { ...loaded, product: { ...loaded.product, relationships: { disconnect: ['p1'] } } }),
      true
    );
  });

  it('compares relationships with the loaded record', () => {
    const saved = { ...loaded, product: field({ _id: 'p2' }, { _id: 'p2' }) };

    assert.equal(getPreviousValues(loaded, saved, attributes).product._id, 'p1');
  });
});
