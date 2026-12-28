import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Attribute } from '../src/core/types';
import { getPairedUnitNames, getUnitChoices, getUnitField, getUnitLabel, withUnit } from '../src/core/unit';

describe('number units', () => {
  it('writes the unit after the number', () => {
    assert.equal(withUnit(159, 'cm'), '159 cm');
    assert.equal(withUnit(0, 'kg'), '0 kg');
    assert.equal(withUnit(-2.5, '°C'), '-2.5 °C');
    assert.equal(withUnit(20, '%'), '20%');
    // A bigint arrives as text.
    assert.equal(withUnit('9007199254740993', 'B'), '9007199254740993 B');
  });

  it('leaves values without a number or a unit as they are', () => {
    assert.equal(withUnit(null, 'cm'), null);
    assert.equal(withUnit(undefined, 'cm'), undefined);
    assert.equal(withUnit('', 'cm'), '');
    assert.equal(withUnit('n/a', 'cm'), 'n/a');
    assert.equal(withUnit(159, undefined), 159);
    assert.equal(withUnit(159, '  '), 159);
  });
});

describe('a unit per record', () => {
  const length = {
    name: 'length',
    label: 'Length',
    dataType: 'float',
    inputType: 'number',
    scope: 'global',
    options: { unitAttribute: 'lengthUnit' },
  } as Attribute;
  const unit = {
    name: 'lengthUnit',
    label: 'Unit',
    dataType: 'string',
    inputType: 'select',
    scope: 'global',
    options: {
      list: [
        { label: 'inch', value: 'in' },
        { groupLabel: 'Metric', items: [{ label: 'cm', value: 'cm' }] },
      ],
    },
  } as unknown as Attribute;

  it('pairs a number with the select that holds its unit', () => {
    assert.equal(getUnitField(length, [length, unit]), unit);
    assert.deepEqual([...getPairedUnitNames([length, unit])], ['lengthUnit']);
  });

  it('keeps the unit a field of its own when it cannot be shown with the number', () => {
    for (const [number, holder] of [
      [length, { ...unit, inputType: 'text' }],
      [length, { ...unit, scope: 'local' }],
      [length, { ...unit, name: 'other' }],
      [{ ...length, hidden: true }, unit],
      [{ ...length, options: undefined }, unit],
    ] as [Attribute, Attribute][]) {
      assert.deepEqual([...getPairedUnitNames([number, holder])], []);
    }
  });

  it('offers the units of the list, and one it does not have when the record is in it', () => {
    assert.deepEqual(
      getUnitChoices(unit, '').map((choice) => choice.value),
      ['in', 'cm']
    );
    assert.deepEqual(
      getUnitChoices(unit, 'ft').map((choice) => choice.value),
      ['in', 'cm', 'ft']
    );
    assert.equal(getUnitLabel(unit, 'in'), 'inch');
    assert.equal(getUnitLabel(unit, 'ft'), 'ft');
    assert.equal(getUnitLabel(unit, null), undefined);
  });
});
