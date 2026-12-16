# Flexkit Studio for desktop

The downloadable Studio for macOS and Windows. It is `@flexkit/studio` in **hosted mode**, the same Studio that runs at [flexkit.app](https://flexkit.app), inside Electron. The app contains no Studio UI code of its own: it consumes the package from the workspace, so every Studio change ships to the desktop with the next release.

## How it works

- **The Studio loads from the app's own scheme**, `flexkit://app`, not from a server. The main process serves the built renderer (`src/main/protocol.ts`) and answers the Studio's `/api/flexkit/*` calls with `@flexkit/studio/electron`, the same BFF core the Next.js, Astro and TanStack Start adapters wrap. The Flexkit session lives in the OS keychain (`safeStorage`, `src/main/session-store.ts`) instead of an HttpOnly cookie.
- **Sign-in happens in the system browser.** The Studio opens the provider with `flexkit://auth/callback` as the callback; after the OAuth round trip the Flexkit backend hands the one-time code to that URL, the OS opens the app with it (`src/main/deep-link.ts`) and the main process exchanges it for a session. Email (OTP) sign-in works inside the app. Only the backend's allowlist knows this callback, so a self-hosted Flexkit cannot use the desktop app.
- **Desktop behaviour reaches the Studio through one bridge**, `window.flexkitDesktop` (`src/preload/index.ts`, typed as `FlexkitDesktopBridge` in `@flexkit/studio`): the Flexkit domain the app was built for, dock badge for Activity, window focus from a notification, paths to open (deep links, menu), downloaded updates. Studio features check for the bridge, never for a platform.
- **Links to `flexkit://app/<path>`** open the Studio at that path, in the running window or a new one.
- Native notifications come from the Studio's Activity poller, which keeps running while the window is closed (macOS keeps the app open). Web Push is not used in the app.
- A provider login leaves for the system browser with a nonce (`state`) the Flexkit backend echoes to `flexkit://auth/callback`; the app exchanges the code only for the login it started (`src/main/login-state.ts`), and the login expires after ten minutes.
- Pages get only the permissions the Studio needs (`src/main/permissions.ts`): notifications, the clipboard and the microphone for dictation. On macOS the microphone also needs the system's consent, which the usage description in `electron-builder.yml` and the audio-input entitlement make possible.
- Updates come from the GitHub release the app was published with (`electron-updater`). By default they download in the background and a dialog then offers to install (install and relaunch, install on quit, or skip that version); its checkbox turns automatic downloads off, after which the app asks before downloading. Choices persist in `userData/update-settings.json`. The Studio's app bar shows "Restart to update" as a fallback, and unless skipped a downloaded update installs on the next quit. "Check for Updates…" in the menu reports every outcome in a dialog.

## Develop

```bash
pnpm --filter desktop dev                              # against flexkit.io
FLEXKIT_DOMAIN=flexkit.test pnpm --filter desktop dev  # against the local backend
```

`dev` builds the main and preload scripts, starts Vite for the renderer and launches Electron. The window still loads `flexkit://app`; the main process forwards page requests to Vite, so development and production share one code path (session, origin, routing). Builds against `flexkit.test` trust its self-signed certificate and keep their session apart from production's.

The `flexkit://` scheme is only honoured by macOS from a real app bundle, so test sign-in and deep links with a local package:

```bash
FLEXKIT_DOMAIN=flexkit.test pnpm --filter desktop build && pnpm --filter desktop dist:dir
open "dist/mac-arm64/Flexkit Studio.app"
open "flexkit://app/<projectId>/desk"
```

`FLEXKIT_DEBUG_PROTOCOL=1` logs the requests the scheme serves, navigations and deep links (never the login code).

`FLEXKIT_LOCAL_AGENTS=1` turns on local agents, an unreleased feature that runs the person's own Claude Code or Codex. With it the main process answers `/api/flexkit/<projectId>/local-agent/*` itself (`src/main/local-agents`) and the bridge gains `localAgents`; without it neither exists. The Studio then shows **AI → Local agents**, where the person turns on the agents they want: the app finds each program on their login shell's PATH (or at a location they pick in a system dialog), asks it for its version and whether it is signed in, and keeps their choices in `userData/local-agents.json`. Nothing is on until they turn it on, and the app never reads an agent's credentials.

An agent that is on appears in the chat's model picker. A chat with it is served by the main process under `/local-agent/chats`, with the same shapes as the cloud chat API: each turn starts the person's own program once, with their own setup left out and no tools yet (`claude -p` with `--safe-mode --restricted`; `codex exec --json` with `--ignore-user-config --ignore-rules`, the read-only sandbox and its tool features disabled), in an empty folder under `userData/local-agents/workspaces`. For Flexkit's own tools, each turn gets a URL on this computer (`src/main/local-agents/relay.ts`): what the agent sends there is passed on to the platform's MCP server with a five-minute, read-only token for the project, which the app gets by exchanging the Studio session it already holds (`POST /api/me/mcp-token`; the platform must have `LOCAL_AGENT_MCP_TOKENS=1`). The token stays in the main process. The agent gets the URL and a key for it, the key in its environment and not its arguments, and the key stops working when the turn ends. Without a token the turn runs with no tools. Where the platform also has `LOCAL_AGENT_MCP_WRITES=1`, the agent can create and change records: the app then makes the agent's tool calls itself (`src/main/local-agents/mcp-call.ts`), so the platform's question about a change is shown to the person as an approval request in the chat and the agent never gets to answer it. The agent's call waits for the answer, up to ten minutes. The platform also gives a local agent a `load_rich_output` tool with the chat's chart, table and diagram format, so its replies can carry the same components as the cloud agent's; a finished reply is saved with them split out (`src/main/local-agents/rich-output.ts`), the way the page drew them while it streamed. On the "Local agents" page the person can pick folders on this computer for the project, each in the system's own dialog (`src/main/local-agents/folders.ts`; the home folder itself is refused). A turn then lets the agent read those folders and not change them: Claude Code gets its `Read`, `Glob` and `Grep` tools with `--add-dir`, which `--restricted` confines to them; Codex gets its shell under a permission profile that denies reading anything else, apart from system and temporary files, and still blocks writing and the network. What the agent reads or runs shows in the chat's status line; Codex reports no event for a command its sandbox refused. Every turn can also use the web without asking: Claude Code gets its `WebSearch` and `WebFetch` tools, and Codex its own web search (`web_search="live"`), which runs at its provider while its commands stay without network. Each search and opened page is added to a "Web activity" list that stays in the reply. Codex does not report every page it opens, so its list can be short of what it read. A switch on the same page, off by default, lets agents ask to change files and run commands (`src/main/local-agents/local-actions.ts`). Each request is an approval card in the chat with the exact command, or the file and its new contents, and nothing happens without a yes. Claude Code then gets its `Write`, `Edit` and `Bash` tools, with its own permission question sent to a tool on the relay (`--permission-prompt-tool`) and a settings rule that makes every command ask. Codex cannot ask anyone in `codex exec`, and its app server would send the app's name to its provider and load the person's own Codex setup, so Codex keeps its sandbox and gets `write_file` and `run_command` tools on the relay, which the app carries out itself once approved: a file only inside a shared folder, a command in the person's shell with no sandbox. The history is kept in `userData/local-agents/chats`; the program keeps its own session, which the app never reads.

Its logic that needs no Electron is tested with `pnpm --filter desktop test`. Node runs those files as they are, so modules in `src/main/local-agents` import each other with the `.ts` extension.

Studio UI changes are made in `packages/flexkit-studio` as usual (`pnpm --filter @flexkit/studio build` for the running app to pick them up); for day-to-day Studio development keep using `apps/next-16`.

## Release

Installers are built by the `Release` workflow after `changeset publish`, from the same commit as the npm packages and the hosted Studio, and attached to a GitHub release of this repository. The app's version is the `@flexkit/studio` version it bundles (`scripts/build-installers.mjs`), so installers, npm and flexkit.app always line up.

Signing and notarization run when the credentials are present as GitHub secrets, and are skipped otherwise. An unsigned macOS build is ad-hoc signed (`scripts/adhoc-sign.cjs`), so Gatekeeper offers **System Settings → Privacy & Security → Open Anyway** after the first launch attempt instead of calling the app damaged; Windows shows a SmartScreen warning. The secrets:

- macOS: `CSC_LINK` (base64 `.p12` of the Developer ID Application certificate), `CSC_KEY_PASSWORD`, `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID`.
- Windows: `WIN_CSC_LINK` and `WIN_CSC_KEY_PASSWORD` (Authenticode `.pfx`), or Azure Trusted Signing variables as electron-builder documents them.

The session is encrypted with a key the app keeps in the keychain (`Flexkit Studio Safe Storage`). macOS ties that entry to the binary that created it: a Developer ID build creates it once and later versions use it silently, but every local package is a new ad-hoc binary, so after a local build macOS asks for the login keychain password the next time any Flexkit Studio build signs in. Choose Allow (or Always Allow). A refusal fails the sign-in with a dialog that says so.

Backend: the login callback `flexkit://auth/callback` is allowlisted in the Flexkit web project (`lib/auth/hosted-origins.ts`).
