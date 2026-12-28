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
