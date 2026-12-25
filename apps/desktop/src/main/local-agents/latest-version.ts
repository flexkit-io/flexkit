const LOOKUP_TIMEOUT_MS = 4_000;
const VERSION = /^\d+\.\d+\.\d+$/;

/** Where the newest version of a program is looked up: a tag of its npm package, whichever way it was installed. */
export interface LatestVersionSource {
  package: string;
  tag: string;
}

/**
 * The version a program's npm tag points to, or null when it cannot be told.
 * The request says nothing about the person or what they have installed.
 */
export async function fetchLatestVersion(
  source: LatestVersionSource,
  request: typeof fetch = fetch
): Promise<string | null> {
  try {
    const response = await request(`https://registry.npmjs.org/-/package/${source.package}/dist-tags`, {
      credentials: 'omit',
      signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS),
    });
    const tags: unknown = response.ok ? await response.json() : null;
    const version = typeof tags === 'object' && tags !== null ? (tags as { [tag: string]: unknown })[source.tag] : null;

    return typeof version === 'string' && VERSION.test(version) ? version : null;
  } catch {
    return null;
  }
}

/** Whether `latest` is a later release than `installed`. A preview counts as the release it leads to. */
export function isNewerVersion(latest: string, installed: string): boolean {
  const parts = (version: string): number[] => (/^\d+\.\d+\.\d+/.exec(version)?.[0] ?? '').split('.').map(Number);
  const [next, current] = [parts(latest), parts(installed)];

  if (next.length !== 3 || current.length !== 3) {
    return false;
  }

  for (let index = 0; index < 3; index += 1) {
    const difference = (next[index] ?? 0) - (current[index] ?? 0);

    if (difference !== 0) {
      return difference > 0;
    }
  }

  return false;
}
