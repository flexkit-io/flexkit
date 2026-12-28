import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { withUnit } from '../src/core/unit';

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
