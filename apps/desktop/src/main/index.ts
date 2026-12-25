import './env';
import { join } from 'node:path';
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme } from 'electron';
import contextMenu from 'electron-context-menu';
import { completeDesktopLogin, createFlexkitElectronHandler } from '@flexkit/studio/electron';
import { APP_ORIGIN, APP_SCHEME, IPC, LOCAL_AGENTS_PROTOCOL, LOGIN_CALLBACK_HOST } from './constants';
import { getLaunchUrl, setupDeepLinks } from './deep-link';
import { LOCAL_AGENTS } from './local-agents/catalog.ts';
import { readUploadPlace } from './local-agents/attachments.ts';
import { createChatSync } from './local-agents/chat-sync.ts';
import { createLocalAgentChats } from './local-agents/chats.ts';
import { claudeCodeDriver } from './local-agents/claude-code.ts';
import { CLIENT_INFO, codexDriver } from './local-agents/codex.ts';
import { defaultDetectDeps } from './local-agents/detect.ts';
import { isLocalAgentsEnabled } from './local-agents/flag.ts';
import { createLocalAgentFolders } from './local-agents/folders.ts';
import { callToolWithApproval } from './local-agents/mcp-call.ts';
import { agentEnv } from './local-agents/driver.ts';
import { claudeModelsFromHelp, listClaudeModels, listCodexModels } from './local-agents/models.ts';
import { createGrantExchange, createMcpRelay } from './local-agents/relay.ts';
import { createLocalAgentHandler, matchLocalAgentPath, withLocalAgentRoutes } from './local-agents/routes.ts';
import type { LocalAgentHandler } from './local-agents/routes.ts';
import { createLocalAgentService } from './local-agents/service.ts';
import { createLocalAgentSettingsStore } from './local-agents/settings.ts';
import { clearLoginState, expectedLoginState, prepareExternalUrl } from './login-state';
import { buildApplicationMenu } from './menu';
import { setupPermissions } from './permissions';
import { registerAppProtocol, registerAppScheme, restrictApiToStudio } from './protocol';
import { createSessionStore, SessionStoreError } from './session-store';
import { setupUpdater } from './updater';
import { createStudioWindow, focusWindow } from './window';

registerAppScheme();

// Builds against the local backend (`FLEXKIT_DOMAIN=flexkit.test`): its
// certificate is self-signed, and their session must not mix with production's.
app.setName('Flexkit Studio');

if (__FLEXKIT_DOMAIN__ === 'flexkit.test') {
  app.commandLine.appendSwitch('ignore-certificate-errors');
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
  app.setPath('userData', join(app.getPath('appData'), 'Flexkit Studio (flexkit.test)'));
} else if (app.isPackaged) {
  app.setPath('userData', join(app.getPath('appData'), 'Flexkit Studio'));
} else {
  app.setPath('userData', join(app.getPath('appData'), 'Flexkit Studio (dev)'));
}

const sessionStore = createSessionStore();
const handleBff = createFlexkitElectronHandler({ sessionStore });
// Where local agents are off, the BFF is the whole API.
const localAgents = isLocalAgentsEnabled();
/** Local agents: their settings and their chats. Built only when the feature is on. */
function createLocalAgents(): { handle: LocalAgentHandler; shutdown: () => void } {
  const root = join(app.getPath('userData'), 'local-agents');
  const agents = createLocalAgentService({
    definitions: LOCAL_AGENTS,
    settings: createLocalAgentSettingsStore(
      join(app.getPath('userData'), 'local-agents.json'),
      LOCAL_AGENTS.map((agent) => agent.id)
    ),
    deps: defaultDetectDeps(),
    isBusy: (agentId) => chats.isRunning(agentId),
    // The program to run is picked in the system's own dialog, never named by the page.
    homeDir: (definition) => join(root, `${definition.id}-home`),
    // Each program is asked for its own models: Claude Code in its help, Codex through its app server.
    models: {
      'claude-code': async ({ path, env, run }) => {
        const clean = agentEnv(env, env.PATH ?? '');
        const listed = await listClaudeModels({ path, env: clean, cwd: app.getPath('temp') });

        // An older Claude Code does not say: its short names from its help are offered instead.
        return listed.length > 0
          ? listed
          : claudeModelsFromHelp((await run(path, ['--help'], { env: clean, timeoutMs: 10_000 })).stdout);
      },
      codex: ({ path, env }) => listCodexModels({ path, env, clientInfo: CLIENT_INFO }),
    },
    pickFile: async (agent) => {
      const window = getWindow();
      const options = {
        title: `Choose the ${agent.name} program`,
        message: `Choose the "${agent.command}" program`,
        buttonLabel: 'Choose',
        properties: ['openFile' as const, 'showHiddenFiles' as const],
      };
      const { canceled, filePaths } = await (window
        ? dialog.showOpenDialog(window, options)
        : dialog.showOpenDialog(options));

      return canceled ? null : (filePaths[0] ?? null);
    },
  });
  // The agent reaches Flexkit's tools through a relay that holds the app's own short-lived token.
  const relay = createMcpRelay({
    getGrant: createGrantExchange({
      origin: `https://${__FLEXKIT_DOMAIN__ || 'flexkit.io'}`,
      getSessionToken: async () => sessionStore.get(),
    }),
    // A change an agent asks for is put to the person in the chat; see the relay.
    callTool: callToolWithApproval,
  });
  const folders = createLocalAgentFolders({
    file: join(app.getPath('userData'), 'local-agent-folders.json'),
    home: app.getPath('home'),
    // The folder is picked in the system's own dialog, never named by the page.
    pickFolder: async () => {
      const window = getWindow();
      const options = {
        title: 'Choose a folder agents can read',
        message: 'Local agents will be able to read the files in this folder',
        buttonLabel: 'Choose',
        properties: ['openDirectory' as const],
      };
      const { canceled, filePaths } = await (window
        ? dialog.showOpenDialog(window, options)
        : dialog.showOpenDialog(options));

      return canceled ? null : (filePaths[0] ?? null);
    },
    confirmActions: async () => {
      const window = getWindow();
      const options = {
        type: 'question' as const,
        message: 'Let local agents ask to change files and run commands?',
        detail:
          'An agent will ask in the chat before each change or command, and you approve or decline it there. You can turn this off again in Local agents.',
        buttons: ['Cancel', 'Allow'],
        defaultId: 0,
        cancelId: 0,
      };
      const { response } = await (window ? dialog.showMessageBox(window, options) : dialog.showMessageBox(options));

      return response === 1;
    },
  });
  // A finished turn is saved with the person's other chats, unless they keep the project's chats here.
  const sync = createChatSync({
    dir: join(root, 'chat-sync'),
    request: handleBff,
    getSessionToken: async () => sessionStore.get(),
    readTurn: (projectId, chatId, turnId) => chats.turn(projectId, chatId, turnId),
    keepLocal: folders.keepLocal,
  });
  const chats = createLocalAgentChats({
    dir: join(root, 'chats'),
    onTurnStarted: (turnId) => sync.begin(turnId),
    user: () => sync.user(),
    // Flexkit says where this person's uploads are; an attachment is fetched from nowhere else.
    uploads: async (projectId) => {
      const response = await handleBff(new Request(`flexkit://app/api/flexkit/${projectId}/agent/uploads`));

      return response.ok ? readUploadPlace(await response.json(), projectId) : null;
    },
    onTurnSaved: (projectId, chatId, turnId) => void sync.enqueue(projectId, chatId, turnId),
    workspaceDir: (projectId) => join(root, 'workspaces', projectId),
    launch: agents.launch,
    drivers: { 'claude-code': claudeCodeDriver, codex: codexDriver },
    relay,
    folders: folders.list,
    actions: folders.actions,
    env: process.env,
  });

  // Turns that could not be saved in an earlier run of the app are tried again, once it has started.
  setTimeout(() => void sync.resume(), 10_000).unref();

  return {
    handle: createLocalAgentHandler({ protocol: LOCAL_AGENTS_PROTOCOL, agents, chats, folders }),
    shutdown: () => {
      sync.shutdown();
      chats.shutdown();
      relay.shutdown();
      agents.shutdown();
    },
  };
}

const localAgentRuntime = localAgents ? createLocalAgents() : null;
const handleApi = localAgentRuntime ? withLocalAgentRoutes(handleBff, localAgentRuntime.handle) : handleBff;

// A turn still running when the app quits is stopped with it.
app.on('will-quit', () => localAgentRuntime?.shutdown());

let mainWindow: BrowserWindow | null = null;
let pendingUrl = getLaunchUrl();
// URLs from the OS wait until the scheme is served and the window exists.
let ready = false;

function getWindow(): BrowserWindow | null {
  return mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
}

function showStudio(path = '/'): void {
  const window = getWindow() ?? createWindow();

  void window.loadURL(`${APP_ORIGIN}${path}`);
  focusWindow(window);
}

/** The window holds the Studio, loaded or still loading (a fresh window has nothing). */
function hasStudio(window: BrowserWindow): boolean {
  return window.webContents.getURL().startsWith(APP_ORIGIN);
}

/** The Studio is on screen and can take a path over IPC. */
function isStudioLoaded(window: BrowserWindow): boolean {
  return hasStudio(window) && !window.webContents.isLoading();
}

/** The callback of the login in flight came back without a session: its code was missing, spent or not exchanged. */
const UNFINISHED_LOGIN_DETAIL =
  'Flexkit did not return a session for this sign-in. Check your connection and sign in again.';
/** A callback while a login is in flight, but not for it: an earlier sign-in, finished in another browser tab. */
const OTHER_LOGIN_DETAIL =
  'This sign-in was started earlier than the one Flexkit Studio is waiting for. Finish the most recent sign-in in your browser, or sign in again.';
/** How long one callback may hold up the next: the code exchange has no timeout of its own. */
const LOGIN_CALLBACK_TIMEOUT_MS = 30 * 1000;

/**
 * The login callback arrived but the session could not be established.
 * Without this the Studio would just stay on the login page.
 */
function reportLoginFailure(error: unknown): void {
  const window = getWindow();
  const keychainRefused = error instanceof SessionStoreError && process.platform === 'darwin';
  const detail = keychainRefused
    ? 'macOS did not let Flexkit Studio save your session in your keychain. Sign in again and choose Allow when macOS asks: that keychain entry only holds the key that encrypts your Flexkit session on this Mac.'
    : error instanceof Error
      ? error.message
      : String(error);

  console.error('[deep-link] login failed:', error);

  if (window) {
    focusWindow(window);
  }

  const options = {
    type: 'error' as const,
    title: 'Sign-in failed',
    message: 'Flexkit Studio could not finish signing in.',
    detail,
  };

  void (window ? dialog.showMessageBox(window, options) : dialog.showMessageBox(options));
}

/** Login callbacks in the order the OS handed them over. */
let loginCallbacks: Promise<void> = Promise.resolve();

/** A `flexkit://` URL from the OS: the login callback, or a path into the Studio. */
async function handleAppUrl(url: string): Promise<void> {
  let parsed: URL;

  if (process.env.FLEXKIT_DEBUG_PROTOCOL) {
    // The login code is a secret: never log the whole callback URL.
    console.log('[deep-link]', url.split('?')[0]);
  }

  try {
    parsed = new URL(url);
  } catch {
    return;
  }

  if (parsed.protocol !== `${APP_SCHEME}:`) {
    return;
  }

  if (parsed.host === LOGIN_CALLBACK_HOST) {
    // One callback at a time: a browser can hand over the same callback twice,
    // and the second must see the login already finished, not race the first
    // for the code and report the loser as a failed sign-in.
    // A hung exchange must not hold every later sign-in up with it.
    const callback = loginCallbacks.then(() => handleLoginCallback(url));
    const timeout = new Promise<void>((resolve) => {
      setTimeout(resolve, LOGIN_CALLBACK_TIMEOUT_MS).unref();
    });

    loginCallbacks = Promise.race([callback, timeout]).catch(() => undefined);
    await callback;

    return;
  }

  if (url === APP_ORIGIN || url.startsWith(`${APP_ORIGIN}/`)) {
    const window = getWindow();
    const path = `${parsed.pathname}${parsed.search}`;

    if (window && isStudioLoaded(window)) {
      window.webContents.send(IPC.navigate, path);
      focusWindow(window);
    } else {
      showStudio(path);
    }
  }
}

async function handleLoginCallback(url: string): Promise<void> {
  const expectedState = expectedLoginState();
  // Read here rather than from the parsed callback: a callback without a
  // usable code parses to nothing, and its state still says which login it is.
  const isForLoginInFlight = expectedState !== null && new URL(url).searchParams.get('state') === expectedState;
  let redirect: string | null = null;
  let failed = false;

  try {
    redirect = await completeDesktopLogin(url, sessionStore, { expectedState });
  } catch (error) {
    // Storing the session failed (the keychain refused); the next attempt starts a new login.
    clearLoginState();
    reportLoginFailure(error);
    failed = true;
  }

  if (redirect !== null) {
    clearLoginState();
  } else if (!failed && isForLoginInFlight) {
    // This login came back without a session (no usable code, or the exchange
    // failed). Its nonce is spent, so a repeat of this callback stays quiet.
    clearLoginState();
    reportLoginFailure(new Error(UNFINISHED_LOGIN_DETAIL));
  } else if (!failed && expectedState !== null) {
    // Another sign-in's callback. The one in flight may still arrive: keep its nonce.
    reportLoginFailure(new Error(OTHER_LOGIN_DETAIL));
  }
  // With no login in flight (a link from elsewhere, a repeat of a finished one) it stays quiet.

  if (process.env.FLEXKIT_DEBUG_PROTOCOL) {
    const reason =
      expectedState === null ? 'no login in flight' : isForLoginInFlight ? 'no session for this login' : 'other login';

    console.log('[deep-link] login', redirect === null ? `refused (${reason})` : `ok -> ${redirect}`);
  }

  // A refused code leaves the Studio where it is (the login page, or the
  // path a first, accepted callback is still loading).
  const window = getWindow();

  if (redirect !== null) {
    showStudio(redirect);
  } else if (window && hasStudio(window)) {
    focusWindow(window);
  } else {
    showStudio('/');
  }
}

function handleOsUrl(url: string): void {
  if (ready) {
    void handleAppUrl(url);
  } else {
    pendingUrl = url;
  }
}

function createWindow(): BrowserWindow {
  const window = createStudioWindow({ version: app.getVersion(), prepareExternalUrl, localAgents });

  mainWindow = window;

  window.on('closed', () => {
    mainWindow = null;
  });

  return window;
}

if (
  setupDeepLinks(handleOsUrl, () => {
    const window = getWindow();

    if (window) {
      focusWindow(window);
    }
  })
) {
  void app.whenReady().then(async () => {
    app.setAppUserModelId('app.flexkit.studio');

    if (process.env.FLEXKIT_DEBUG_PROTOCOL) {
      console.log('[session] store', sessionStore.file, 'token length', (await sessionStore.get()).length);
    }

    registerAppProtocol({
      handleApi,
      rendererDir: join(__dirname, '../renderer'),
      devServerUrl: app.isPackaged ? undefined : process.env.ELECTRON_RENDERER_URL,
    });

    setupPermissions();
    restrictApiToStudio(
      (webContentsId) => webContentsId !== undefined && webContentsId === getWindow()?.webContents.id,
      localAgents ? (pathname) => matchLocalAgentPath(pathname) !== null : undefined
    );

    contextMenu({ showSearchWithGoogle: false, showLookUpSelection: process.platform === 'darwin' });

    const updater = setupUpdater(getWindow);

    Menu.setApplicationMenu(
      buildApplicationMenu({ getWindow, checkForUpdates: () => void updater.checkForUpdates(true) })
    );

    // Only the Studio window may talk to the main process.
    const fromStudio = (event: { sender: { id: number } }): boolean => event.sender.id === getWindow()?.webContents.id;

    ipcMain.on(IPC.setBadge, (event, count: unknown) => {
      if (fromStudio(event)) {
        app.setBadgeCount(typeof count === 'number' && Number.isFinite(count) && count > 0 ? Math.floor(count) : 0);
      }
    });

    ipcMain.on(IPC.focusWindow, (event) => {
      const window = getWindow();

      if (window && fromStudio(event)) {
        focusWindow(window);
      }
    });

    ipcMain.on(IPC.installUpdate, (event) => {
      if (fromStudio(event)) {
        updater.installUpdate();
      }
    });

    ipcMain.handle(IPC.getUpdate, (event) => (fromStudio(event) ? updater.getDownloadedVersion() : null));

    nativeTheme.on('updated', () => {
      getWindow()?.setBackgroundColor(nativeTheme.shouldUseDarkColors ? '#020817' : '#ffffff');
    });

    createWindow();
    ready = true;

    if (pendingUrl) {
      const url = pendingUrl;

      pendingUrl = undefined;
      await handleAppUrl(url);
    } else {
      showStudio('/');
    }

    app.on('activate', () => {
      // macOS: the dock icon reopens the window after it was closed.
      if (BrowserWindow.getAllWindows().length === 0) {
        showStudio('/');
      } else {
        const window = getWindow();

        if (window) {
          focusWindow(window);
        }
      }
    });
  });

  app.on('window-all-closed', () => {
    // macOS apps stay open without windows; notifications keep arriving.
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });
}
