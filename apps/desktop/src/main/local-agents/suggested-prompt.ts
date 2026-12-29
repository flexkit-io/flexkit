/**
 * The next message a local agent suggests. The agent is asked to end a reply
 * with one marked line when a next step is obvious; the line is taken out of
 * the reply as it streams and becomes the same part the cloud agent's
 * suggestions use, which the Studio offers in the composer. An agent that
 * leaves the line out just offers nothing.
 */

const OPEN = '<next-prompt>';
const CLOSE = '</next-prompt>';
/** How long the agent is told a suggestion may be, as for the cloud agent. */
const ASKED_CHARS = 140;
/** A longer one is dropped: cut short, it would ask for something else. */
const MAX_CHARS = 240;
/** Text held back this long without a closing mark is not a suggestion, and is shown as it was written. */
const HOLD_LIMIT = 600;

/** What both agents are told. The rules are those of the cloud agent's suggestions. */
export const SUGGESTED_PROMPT_NOTE = [
  `When your final reply makes one next step obvious, end it with a last line of exactly this form: ${OPEN}the message${CLOSE}`,
  'The chat takes that line out of the reply and offers it to the person as their next message. Never mention it, and never put it in a code block.',
  'Add it only when you offered something, recommended an action you could carry out yourself, or reported a result that plainly calls for a next step. When your reply simply answers the question, or asks the person something only they can answer, leave the line out. Never suggest generic messages such as "tell me more", or the same request again.',
  `Write it as the person speaking to you: an instruction, or "Yes, ..." when you offered something. When you offered several things, ask for all of them. One sentence, at most ${ASKED_CHARS.toString()} characters, in the language of the person's message.`,
].join('\n');

/** The part a suggestion is shown and saved as. */
export interface SuggestedPromptPart {
  type: 'data-suggested-prompt';
  data: { prompt: string };
}

/** A suggestion as one plain line, or null when there is nothing usable in it. */
function clean(text: string): string | null {
  const line = text
    .replace(/[\s\p{Cc}\p{Cf}]+/gu, ' ')
    .trim()
    .replace(/^(["'])(.*)\1$/, '$2')
    .trim();

  return line && line.length <= MAX_CHARS ? line : null;
}

/** How many characters at the end of the text could be the beginning of the opening mark. */
function partialMark(text: string): number {
  for (let size = Math.min(OPEN.length - 1, text.length); size > 0; size -= 1) {
    if (text.endsWith(OPEN.slice(0, size))) {
      return size;
    }
  }

  return 0;
}

export interface SuggestionFilter {
  /** The part of newly streamed text that can be shown now. */
  push: (id: string, delta: string) => string;
  /** The text block has ended: whatever was held back and turned out to be ordinary text. */
  end: (id: string) => string;
  /** The agent went on working, so what it suggested before that is out of date. */
  reset: () => void;
  /** The suggestion of the reply, once it has ended. */
  suggestion: () => string | null;
}

/** Takes the marked line out of a reply's text, however the text is cut up as it streams. */
export function createSuggestionFilter(): SuggestionFilter {
  /** Text of each open block that is not shown yet: it is, or may become, a marked line. */
  const held = new Map<string, string>();
  /** The last character shown of each block. A mark in code quotes is the agent writing about it. */
  const shown = new Map<string, string>();
  let suggested: string | null = null;

  function show(id: string, text: string): string {
    if (text) {
      shown.set(id, text.slice(-1));
    }

    // More of the reply after a suggestion: it was not the last line after all.
    if (text.trim()) {
      suggested = null;
    }

    return text;
  }

  return {
    push: (id, delta) => {
      let rest = (held.get(id) ?? '') + delta;
      let out = '';

      held.delete(id);

      while (rest) {
        const start = rest.indexOf(OPEN);

        if (start === -1) {
          const keep = partialMark(rest);

          out += show(id, rest.slice(0, rest.length - keep));

          if (keep > 0) {
            held.set(id, rest.slice(-keep));
          }

          break;
        }

        out += show(id, rest.slice(0, start));
        rest = rest.slice(start);

        if (shown.get(id) === '`') {
          out += show(id, OPEN);
          rest = rest.slice(OPEN.length);
          continue;
        }

        const end = rest.indexOf(CLOSE);

        if (end === -1) {
          if (rest.length > HOLD_LIMIT) {
            out += show(id, rest);
          } else {
            held.set(id, rest);
          }

          break;
        }

        suggested = clean(rest.slice(OPEN.length, end));
        rest = rest.slice(end + CLOSE.length);
      }

      return out;
    },
    end: (id) => {
      const rest = held.get(id) ?? '';

      // A marked line cut off half way is neither a suggestion nor something to show.
      const text = rest.startsWith(OPEN) ? '' : show(id, rest);

      held.delete(id);
      shown.delete(id);

      return text;
    },
    reset: () => {
      suggested = null;
    },
    suggestion: () => suggested,
  };
}
