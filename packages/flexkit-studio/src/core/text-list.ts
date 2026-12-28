/**
 * A list of short texts (tags, materials, features, email addresses) kept in one text attribute, its
 * items joined by a separator: `winter, sale`. The attribute stays ordinary text, so other clients
 * read it as before and an older Studio shows it in a text field.
 */

export const DEFAULT_LIST_SEPARATOR = ',';

/** What divides items: the separator without the space around it, unless it is only space (a line break). */
function getMark(separator: string | undefined): string {
  const given = separator || DEFAULT_LIST_SEPARATOR;

  return given.trim() || given;
}

/** Trimmed, without empty items and repeats, in the order given. */
function cleanItems(items: string[]): string[] {
  return [...new Set(items.map((item) => item.trim()).filter((item) => item !== ''))];
}

export function parseList(value: unknown, separator?: string): string[] {
  return typeof value === 'string' ? cleanItems(value.split(getMark(separator))) : [];
}

export function formatList(items: string[], separator?: string): string {
  const given = separator || DEFAULT_LIST_SEPARATOR;

  return cleanItems(items).join(/\S$/.test(given) ? `${given} ` : given);
}

/** What a list field shows: `value` is the stored text the items and the draft make together. */
export type ListState = {
  value: string;
  items: string[];
  /** The item being typed. It is part of `value`, so saving without pressing Enter keeps it. */
  draft: string;
  separator: string | undefined;
};

/** The state for a stored value. The text is kept as it is until someone edits it. */
export function listFromValue(value: string, separator?: string): ListState {
  return { value, items: parseList(value, separator), draft: '', separator };
}

function withItems({ separator }: ListState, items: string[], draft: string): ListState {
  return { value: formatList([...items, draft], separator), items: cleanItems(items), draft, separator };
}

/** Typing: a separator finishes the item before it, and what follows the last one stays a draft. */
export function typeItem(state: ListState, text: string): ListState {
  const parts = text.split(getMark(state.separator));
  const draft = parts.pop() ?? '';

  return withItems(state, [...state.items, ...parts], parts.length > 0 ? draft.trimStart() : draft);
}

/** Whether pasted text holds several items: a copied list, or lines or cells of a column. */
export function isListText(text: string, separator?: string): boolean {
  return text.includes(getMark(separator)) || /[\r\n]/.test(text.trim());
}

/** Finishes the draft (Enter, leaving the field), or adds every item of a pasted `text`. */
export function commitItems(state: ListState, text = state.draft): ListState {
  const added = text.split(/[\r\n]+/).flatMap((line) => parseList(line, state.separator));

  // Nothing to add: the stored text stays as it is.
  return added.length === 0 ? { ...state, draft: '' } : withItems(state, [...state.items, ...added], '');
}

export function removeItem(state: ListState, item: string): ListState {
  return withItems(
    state,
    state.items.filter((candidate) => candidate !== item),
    state.draft
  );
}

/**
 * How many items fit on one line of `width`, given where each one ends. When some don't, `moreWidth`
 * is kept free for saying how many. At least one: a long first item is cut short instead.
 */
export function countFitting(ends: number[], width: number, moreWidth: number): number {
  if ((ends.at(-1) ?? 0) <= width) {
    return ends.length;
  }

  return Math.max(1, ends.filter((end) => end <= width - moreWidth).length);
}
