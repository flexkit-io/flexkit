import type { SyncProblem, SyncPulse, SyncState, SyncTypeOverview, SyncTypeProgress } from './plugin-types';

/** How a sync is doing, for the dot and the label at the top of its card. */
export function syncStatus(sync: SyncState): { label: string; tone: 'active' | 'busy' | 'stopped' } {
  switch (sync.state) {
    case 'first_sync':
      return { label: 'First sync', tone: 'busy' };
    case 'syncing':
      return sync.sending && !sync.sending.done
        ? { label: 'Sending your records', tone: 'busy' }
        : { label: 'Syncing', tone: 'active' };
    case 'paused':
      return { label: 'Paused', tone: 'stopped' };
    default:
      return { label: 'Not running', tone: 'stopped' };
  }
}

/** Whether the numbers move fast enough to read them again every few seconds. */
export function isSyncBusy(sync: SyncState | null | undefined): boolean {
  return sync ? syncStatus(sync).tone === 'busy' : false;
}

/** Whether what is on the page is behind: a sync started, stopped or finished its first load meanwhile. */
export function isBehind(sync: SyncState | null, pulse: SyncPulse): boolean {
  if ((sync?.state ?? null) !== pulse.state) {
    return true;
  }

  // While one is under way, the overview leaves the last one out.
  return (
    sync?.state === 'syncing' &&
    pulse.firstSyncFinishedAt !== null &&
    pulse.firstSyncFinishedAt !== sync.lastFirstSync?.finishedAt
  );
}

/** "ProductVariant" as "Product variant". */
export function externalTypeLabel(type: string): string {
  const words = type.replace(/([a-z\d])([A-Z])/g, '$1 $2').replace(/_/g, ' ');

  return words.charAt(0).toUpperCase() + words.slice(1).toLowerCase();
}

export function directionLabel(direction: SyncTypeOverview['direction'], system: string): string {
  switch (direction) {
    case 'in':
      return `from ${system} to Flexkit`;
    case 'out':
      return `from Flexkit to ${system}`;
    default:
      return 'both ways';
  }
}

/** How much of a type is loaded, 0 to 1, for its bar. Null when it can't be told. */
export function progressShare(progress: SyncTypeProgress): number | null {
  if (progress.state === 'done') {
    return 1;
  }

  if (progress.total === undefined || (progress.state === 'loading' && progress.loaded === undefined)) {
    return null;
  }

  return progress.total === 0 ? 0 : Math.min(1, (progress.loaded ?? 0) / progress.total);
}

/** "17 products, 1 product variant", without the types that had none. */
export function loadedLabel(loaded: { type: string; count: number }[]): string {
  return loaded
    .filter(({ count }) => count > 0)
    .map(({ type, count }) => {
      const name = externalTypeLabel(type).toLowerCase();
      const plural = /[^aeiou]y$/.test(name)
        ? `${name.slice(0, -1)}ies`
        : /(?:s|x|ch|sh)$/.test(name)
          ? `${name}es`
          : `${name}s`;

      return `${count.toLocaleString('en-US')} ${count === 1 ? name : plural}`;
    })
    .join(', ');
}

export function progressLabel(progress: SyncTypeProgress): string {
  if (progress.state === 'waiting') {
    return progress.total === undefined ? 'Waiting' : `0 of ${progress.total.toLocaleString('en-US')} loaded`;
  }

  if (progress.state === 'done') {
    return 'Loaded';
  }

  // Begun before records were counted.
  if (progress.loaded === undefined) {
    return 'Loading';
  }

  const loaded = progress.loaded.toLocaleString('en-US');

  return progress.total === undefined
    ? `${loaded} loaded`
    : `${loaded} of ${progress.total.toLocaleString('en-US')} loaded`;
}

/** What is wrong, in one sentence. */
export function problemLabel(problem: SyncProblem): string {
  const attributes = (problem.attributes ?? []).join(', ');

  switch (problem.kind) {
    case 'field_conflict':
      return attributes ? `Changed on both sides: ${attributes}` : 'Changed on both sides';
    case 'unmatched':
      return problem.reason ?? 'No clear match on the other side';
    case 'failed_write':
      return problem.message ? `Could not be synced: ${problem.message}` : 'Could not be synced';
    default:
      return 'Needs a decision';
  }
}

/** Typed into a new chat, for the user to read and send. */
export const setupPrompt = (system: string, account: string): string =>
  `Set up two-way sync between this project and our ${system} account "${account}".`;

export const fixPrompt = (system: string, account: string, total: number): string =>
  `The sync with our ${system} account "${account}" has ${total === 1 ? '1 problem' : `${total.toLocaleString('en-US')} problems`} waiting for a decision. Show me what is wrong and help me fix it.`;
