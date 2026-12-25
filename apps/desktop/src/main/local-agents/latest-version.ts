const LOOKUP_TIMEOUT_MS = 4_000;
const VERSION = /^\d+\.\d+\.\d+$/;

/** Where the newest version of a program is looked up: a tag of its npm package, or a Homebrew cask. */
export type LatestVersionSource = { package: string; tag: string } | { cask: string };

/**
 * Homebrew can be hours behind npm, and its installs are updated by
 * Homebrew. For one of those its own version is the one that can be had.
 */
export async function latestVersionSource(
  source: LatestVersionSource,
  path: string,
  realPath: (path: string) => Promise<string>
): Promise<LatestVersionSource> {
  const cask = /\/Caskroom\/([a-z0-9][a-z0-9@.+-]*)\//.exec(await realPath(path).catch(() => path))?.[1];

  return cask === undefined ? source : { cask };
}

/**
 * The version a source has now, or null when it cannot be told. The request
 * says nothing about the person or what they have installed.
 */
export async function fetchLatestVersion(
  source: LatestVersionSource,
  request: typeof fetch = fetch
): Promise<string | null> {
  const [url, field] =
    'cask' in source
      ? [`https://formulae.brew.sh/api/cask/${encodeURIComponent(source.cask)}.json`, 'version']
      : [`https://registry.npmjs.org/-/package/${source.package}/dist-tags`, source.tag];

  try {
    const response = await request(url, { credentials: 'omit', signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS) });
    const answer: unknown = response.ok ? await response.json() : null;
    const version =
      typeof answer === 'object' && answer !== null ? (answer as { [name: string]: unknown })[field] : null;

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
