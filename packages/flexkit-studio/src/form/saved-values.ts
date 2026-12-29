import { equals, omit, pick } from 'ramda';
import type { Attribute } from '../core/types';
import type { FormEntityItem, FormFieldValue } from '../graphql-client/types';

/**
 * What the server is known to hold for an open form, so that a save sends only the edited fields.
 * It is the record as loaded, plus the edits of each save that succeeded: the record the form gets as
 * a prop can lag behind a save, and comparing with it would drop an edit back to the earlier value.
 */

/** A save under way: the form's values and the ones it was compared with. */
export type Submission = { values: FormEntityItem; previous: FormEntityItem };

const isEmpty = (value: unknown) => value === null || value === undefined || value === '';

function sameField(a: FormFieldValue | undefined, b: FormFieldValue | undefined): boolean {
  return (
    Boolean(a?.disabled) === Boolean(b?.disabled) &&
    ((isEmpty(a?.value) && isEmpty(b?.value)) || equals(a?.value, b?.value))
  );
}

const editedNames = ({ values, previous }: Submission) =>
  Object.keys(values).filter((name) => !sameField(values[name], previous[name]));

/**
 * The server's values after a successful save. Only the fields that save changed are taken from it:
 * `current` may hold newer values for the others, when the record was loaded again meanwhile.
 */
export function applySaved(current: FormEntityItem, submission: Submission): FormEntityItem {
  return { ...current, ...pick(editedNames(submission), submission.values) };
}

/**
 * The server's values after a save that reported an error. It may have been stored all the same (a lost
 * answer), so the fields it changed are unknown, and the next save writes them whatever they hold.
 */
export function forgetFailed(current: FormEntityItem, submission: Submission): FormEntityItem {
  return omit(editedNames(submission), current);
}

/** Whether the form was edited after these values were submitted. */
export function isEditedSince(submitted: FormEntityItem, current: FormEntityItem): boolean {
  return Object.keys(current).some(
    (name) =>
      !sameField(current[name], submitted[name]) ||
      !equals(current[name]?.relationships, submitted[name]?.relationships)
  );
}

/**
 * The record a save is compared with. Relationships and assets keep the loaded record: their fields
 * track their own connects and disconnects against it.
 */
export function getPreviousValues(
  loaded: FormEntityItem,
  saved: FormEntityItem,
  attributes: readonly Attribute[]
): FormEntityItem {
  const names = attributes
    .filter(({ scope, inputType }) => scope !== 'relationship' && inputType !== 'asset' && inputType !== 'relationship')
    .map(({ name }) => name);

  // One that `saved` lacks is left out, so that it is written.
  return { ...omit(names, loaded), ...pick(names, saved) };
}
