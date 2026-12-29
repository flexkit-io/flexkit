import type { SyncProblem, SyncState, SyncTypeOverview, SyncTypeProgress } from './plugin-types';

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

export function progressLabel(progress: SyncTypeProgress): string {
  if (progress.state === 'waiting') {
    return 'Waiting';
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
