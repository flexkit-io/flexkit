import { getPlatformOrigin, type ApiClient } from './api';
import type { PluginScope } from './plugin-types';

const OAUTH_START_PATH = '/plugins/oauth/start';

/** A Reconnect was completed with a different provider account than the one being reconnected. */
export class PluginAccountMismatchError extends Error {
  readonly code = 'account_mismatch';

  constructor() {
    super('You signed in with a different account. Use "Connect another account" to add it.');
    this.name = 'PluginAccountMismatchError';
  }
}

function httpsUrl(value: string): URL | null {
  let url: URL;

  try {
    url = new URL(value);
  } catch {
    return null;
  }

  if (url.protocol !== 'https:' || url.username !== '' || url.password !== '') {
    return null;
  }

  return url;
}

/** Popup navigation and postMessage stay on the platform OAuth start page. */
function trustedPluginOAuthTargets(
  authorizeUrl: string,
  completionOrigin: string
): { href: string; origin: string } | null {
  const origin = getPlatformOrigin();
  const authorize = httpsUrl(authorizeUrl);
  const completion = httpsUrl(completionOrigin);

  if (!authorize || !completion) {
    return null;
  }

  if (authorize.origin !== origin || authorize.pathname !== OAUTH_START_PATH) {
    return null;
  }

  if (completion.origin !== origin || completion.pathname !== '/') {
    return null;
  }

  return { href: authorize.href, origin };
}

/**
 * Must be called directly from the click handler so browsers allow the popup.
 * Resolves with the connection the sign-in saved (null from older platforms).
 */
export async function connectPluginPopup(
  api: ApiClient,
  pluginId: string,
  scope: PluginScope,
  options?: { connectionId?: string; accessLevel?: string; account?: string; signal?: AbortSignal }
): Promise<{ connectionId: string | null }> {
  const popup = window.open('about:blank', `flexkit-plugin-${crypto.randomUUID()}`, 'popup,width=560,height=720');

  if (!popup) {
    throw new Error('Allow popups for Studio, then connect again.');
  }

  let transaction: Awaited<ReturnType<ApiClient['connectPlugins']>>;

  try {
    transaction = await api.connectPlugins({
      pluginId,
      scope,
      studioOrigin: window.location.origin,
      ...(options?.connectionId ? { connectionId: options.connectionId } : {}),
      ...(options?.accessLevel ? { accessLevel: options.accessLevel } : {}),
      ...(options?.account ? { account: options.account } : {}),
    });

    if (options?.signal?.aborted) {
      throw new Error('Connection was cancelled.');
    }
  } catch (error) {
    popup.close();
    throw error;
  }

  const targets = trustedPluginOAuthTargets(transaction.authorizeUrl, transaction.completionOrigin);

  if (!targets) {
    popup.close();
    throw new Error('Connection could not be started.');
  }

  const expectedOrigin = targets.origin;

  return new Promise<{ connectionId: string | null }>((resolve, reject) => {
    let polling = false;
    let finished = false;
    // Once the popup leaves for the provider, `popup.closed` says nothing:
    // providers isolate their pages (Cross-Origin-Opener-Policy), which severs
    // the opener and reports the window as closed while it is open. From then
    // on only the transaction's status (and the timeout) ends the wait.
    let handedOff = false;
    const finish = (error?: Error, connectionId: string | null = null) => {
      if (finished) {
        return;
      }

      finished = true;
      window.clearInterval(interval);
      window.clearTimeout(timeout);
      window.removeEventListener('message', onMessage);
      popup.close();

      if (error) {
        reject(error);

        return;
      }

      resolve({ connectionId });
    };
    const poll = async () => {
      if (polling || finished) {
        return;
      }

      polling = true;
      let status: Awaited<ReturnType<ApiClient['pluginOAuthStatus']>>;

      try {
        status = await api.pluginOAuthStatus(transaction.transactionId);
      } catch {
        polling = false;

        return;
      }

      polling = false;

      if (status.status === 'complete') {
        finish(undefined, status.connection_id ?? null);

        return;
      }

      if (!handedOff && popup.closed && status.status === 'pending') {
        finish(new Error('Connection window was closed.'));

        return;
      }

      if (status.status === 'failed' || new Date(status.expires_at).getTime() < Date.now()) {
        finish(new Error('Connection was not completed. Please try again.'));
      }
    };
    const onMessage = (event: MessageEvent<unknown>) => {
      if (event.origin !== expectedOrigin || event.source !== popup || !event.data || typeof event.data !== 'object') {
        return;
      }

      const payload = event.data as { type?: string; transactionId?: string; status?: string; error?: string };

      if (payload.type === 'flexkit:plugin-oauth-ready' && payload.transactionId === transaction.transactionId) {
        handedOff = true;
        popup.postMessage(
          {
            type: 'flexkit:plugin-oauth-start',
            transactionId: transaction.transactionId,
            ticket: transaction.launchTicket,
          },
          expectedOrigin
        );

        return;
      }

      if (payload.type === 'flexkit:plugin-oauth' && payload.transactionId === transaction.transactionId) {
        if (payload.status === 'failed' && payload.error === 'account_mismatch') {
          finish(new PluginAccountMismatchError());

          return;
        }

        void poll();
      }
    };
    // Cancelling closes the window, so a sign-in nobody waits for cannot finish later.
    options?.signal?.addEventListener('abort', () => finish(new Error('Connection was cancelled.')), { once: true });
    const interval = window.setInterval(() => {
      void poll();
    }, 2000);
    const timeout = window.setTimeout(() => finish(new Error('Connection timed out. Please try again.')), 600_000);
    window.addEventListener('message', onMessage);
    popup.location.href = targets.href;
  });
}
