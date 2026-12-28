import type { Attribute, NumberOptions, SelectOptions } from './types';

/** Units written right after the number: 20%, 45°. Others take a space: 159 cm, 20 °C. */
const ATTACHED_UNITS = new Set(['%', '‰', '°', '′', '″']);

/** A number as people read it, with its attribute's unit (`options.unit`). Anything but a number stays as it is. */
export function withUnit<T>(value: T, unit: string | undefined): T | string {
  const mark = unit?.trim();
  const isNumber =
    typeof value === 'number' || (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value)));

  if (!mark || !isNumber) {
    return value;
  }

  return ATTACHED_UNITS.has(mark) ? `${String(value)}${mark}` : `${String(value)} ${mark}`;
}

/** The `select` attribute that holds the unit of a number's records (`options.unitAttribute`), if it can be shown. */
export function getUnitField(attribute: Attribute, attributes: Attribute[]): Attribute | undefined {
  const { unitAttribute } = (attribute.options ?? {}) as Partial<NumberOptions>;

  if (attribute.inputType !== 'number' || !unitAttribute) {
    return undefined;
  }

  return attributes.find(
    (candidate) =>
      candidate.name === unitAttribute &&
      candidate.inputType === 'select' &&
      candidate.scope === attribute.scope &&
      candidate.hidden !== true
  );
}

/** The attributes shown as part of a number, which have no field or column of their own. */
export function getPairedUnitNames(attributes: Attribute[]): Set<string> {
  return new Set(
    attributes
      .filter((attribute) => attribute.hidden !== true)
      .flatMap((attribute) => getUnitField(attribute, attributes)?.name ?? [])
  );
}

/** The units to choose from, with the record's own when the list doesn't have it (written by sync or the API). */
export function getUnitChoices(unitField: Attribute, current: string): { label: string; value: string }[] {
  const { list = [] } = (unitField.options ?? {}) as Partial<SelectOptions>;
  const choices = list.flatMap((option) => ('groupLabel' in option ? option.items : [option]));

  return current === '' || choices.some((choice) => choice.value === current)
    ? choices
    : [...choices, { label: current, value: current }];
}

/** How a unit is shown: its label in the list. */
export function getUnitLabel(unitField: Attribute, value: unknown): string | undefined {
  if (typeof value !== 'string' || value === '') {
    return undefined;
  }

  return getUnitChoices(unitField, value).find((choice) => choice.value === value)?.label;
}
