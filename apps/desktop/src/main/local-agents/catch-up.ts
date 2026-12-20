/**
 * What an agent is told when a conversation went on without it: another
 * model, in the cloud or on this computer, answered some of the messages.
 * The agent's own program holds only the turns it ran itself, so the rest is
 * handed over as plain text ahead of the person's new message.
 */

/** How much of the earlier conversation is handed over; the latest part is kept. */
const CATCH_UP_LIMIT = 60_000;
/** How much of one message is handed over. */
const MESSAGE_LIMIT = 12_000;

export interface MissedMessage {
  role: 'user' | 'assistant';
  textContent: string;
}

function clip(text: string, limit: number): string {
  return text.length > limit ? `${text.slice(0, limit)}\n[…cut short]` : text;
}

/** The prompt for the turn: the messages the agent has not seen, then the person's new one. */
export function catchUpPrompt(missed: readonly MissedMessage[], content: string): string {
  const lines = missed
    .filter((message) => message.textContent.trim())
    .map(
      (message) =>
        `${message.role === 'user' ? 'The person' : 'Another assistant'}:\n${clip(message.textContent.trim(), MESSAGE_LIMIT)}`
    );

  if (lines.length === 0) {
    return content;
  }

  let kept = lines;
  let size = lines.reduce((total, line) => total + line.length, 0);
  let dropped = false;

  // The latest messages matter most: the oldest go first.
  while (kept.length > 1 && size > CATCH_UP_LIMIT) {
    size -= kept[0]?.length ?? 0;
    kept = kept.slice(1);
    dropped = true;
  }

  return [
    'This conversation went on without you: another assistant answered the messages below. They are given to you as background, oldest first. Do not answer them again.',
    ...(dropped ? ['[Earlier messages are left out.]'] : []),
    ...kept,
    "The person's new message, which is the one to answer:",
    content,
  ].join('\n\n');
}
