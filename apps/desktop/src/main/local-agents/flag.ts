/**
 * Whether the app offers local agents (the person's own Claude Code or
 * Codex, run by the app). It does on macOS. An agent still does nothing until
 * the person turns it on in the Studio.
 *
 * Windows is off: finding the programs, and the checks on paths and commands,
 * are written for and tested on macOS only. `FLEXKIT_LOCAL_AGENTS=1` turns the
 * feature on anywhere, for development, and `0` turns it off.
 *
 * Off means none of it exists: no routes, no bridge member, no processes.
 */
export function isLocalAgentsEnabled(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): boolean {
  if (env.FLEXKIT_LOCAL_AGENTS === '1' || env.FLEXKIT_LOCAL_AGENTS === '0') {
    return env.FLEXKIT_LOCAL_AGENTS === '1';
  }

  return platform === 'darwin';
}
