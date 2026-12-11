/**
 * Local agents (the person's own Claude Code or Codex, run by the app) are
 * unreleased: off unless the app is started with `FLEXKIT_LOCAL_AGENTS=1`.
 * Off means none of it exists: no routes, no bridge member, no processes.
 */
export function isLocalAgentsEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.FLEXKIT_LOCAL_AGENTS === '1';
}
