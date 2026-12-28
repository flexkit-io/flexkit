/**
 * Charts, tables and diagrams in a reply. An agent writes one as json-render
 * patch lines (one JSON Patch operation per line, usually inside a ```spec
 * fence), which the Studio turns into `data-spec` parts while the reply
 * streams. A saved reply is split the same way here, so reopening the chat
 * shows the component instead of the lines. The platform does this for the
 * cloud agent's replies; the two must agree with json-render's stream reader.
 */

/** One json-render patch, as the Studio's history reader expects it. */
export interface SpecPart {
  type: 'data-spec';
  data: { type: 'patch'; patch: { [key: string]: unknown } };
}

const SPEC_FENCE_OPEN = '```spec';
const FENCE_CLOSE = '```';
const CODE_FENCE_LINE = /^\s*`{3,}[\w-]*\s*$/;

/** A line that is a patch: a JSON object with an `op` and a `path`. */
function parsePatchLine(line: string): { [key: string]: unknown } | null {
  const trimmed = line.trim();

  if (!trimmed.startsWith('{')) {
    return null;
  }

  try {
    const patch: unknown = JSON.parse(trimmed);

    if (typeof patch !== 'object' || patch === null || Array.isArray(patch)) {
      return null;
    }

    const { op, path } = patch as { [key: string]: unknown };

    return op && path !== undefined ? (patch as { [key: string]: unknown }) : null;
  } catch {
    return null;
  }
}

/** Whether the next line with anything on it, at or after `index`, is a patch. */
function nextContentLineIsPatch(lines: string[], index: number): boolean {
  const next = lines.slice(index).find((line) => line.trim());

  return next !== undefined && parsePatchLine(next) !== null;
}

/** A reply's text as text and `data-spec` parts, in the order they were written. */
export function splitRichOutput(text: string): ({ type: 'text'; text: string } | SpecPart)[] {
  const parts: ({ type: 'text'; text: string } | SpecPart)[] = [];
  const lines = text.split('\n');
  let textLines: string[] = [];
  let inSpecFence = false;
  let previousWasPatch = false;

  const flushText = (): void => {
    const joined = textLines.join('\n');

    if (joined.trim()) {
      parts.push({ type: 'text', text: joined.trim() });
    }

    textLines = [];
  };

  lines.forEach((line, index) => {
    const trimmed = line.trim();

    if (inSpecFence) {
      const patch = parsePatchLine(line);

      if (trimmed === FENCE_CLOSE) {
        inSpecFence = false;
      } else if (patch) {
        parts.push({ type: 'data-spec', data: { type: 'patch', patch } });
      }

      return;
    }

    if (trimmed.startsWith(SPEC_FENCE_OPEN)) {
      flushText();
      inSpecFence = true;
      previousWasPatch = false;

      return;
    }

    const patch = parsePatchLine(line);

    if (patch) {
      flushText();
      parts.push({ type: 'data-spec', data: { type: 'patch', patch } });
      previousWasPatch = true;

      return;
    }

    // Any other fence an agent put around bare patch lines would be left behind as an empty code block.
    if (CODE_FENCE_LINE.test(line) && (previousWasPatch || nextContentLineIsPatch(lines, index + 1))) {
      return;
    }

    if (trimmed) {
      previousWasPatch = false;
    }

    textLines.push(line);
  });

  flushText();

  return parts;
}
