import { useRef, useState, type JSX } from 'react';
import { formatDistance } from 'date-fns';
import { ArrowLeft, ArrowLeftRight, ArrowRight, Pause, Play, TriangleAlert } from 'lucide-react';
import { Link, useNavigate } from 'react-router-dom';
import useSWR from 'swr';
import { useConfig } from '../../core/config/config-context';
import { newProjectPath } from '../../core/config/create-project';
import type { OnboardingNavigationState } from '../../core/config/onboarding';
import { Alert, AlertDescription, Button, Skeleton, toast } from '../../ui';
import { FetcherError, fetcher, type ApiClient } from './api';
import type {
  PluginConnection,
  SyncOverview,
  SyncProblem,
  SyncPulse,
  SyncState,
  SyncTypeOverview,
} from './plugin-types';
import {
  directionLabel,
  externalTypeLabel,
  fixPrompt,
  isBehind,
  isSyncBusy,
  loadedLabel,
  problemLabel,
  progressLabel,
  progressShare,
  setupPrompt,
  syncStatus,
} from './sync-overview-parts';

const BUSY_REFRESH_MS = 5_000;
const REFRESH_MS = 60_000;
/** How often a quiet sync is asked whether something started, e.g. from the chat. */
const PULSE_MS = 4_000;

const TONES = {
  active: 'fk:bg-emerald-500',
  busy: 'fk:bg-sky-500 fk:animate-pulse',
  stopped: 'fk:bg-amber-500',
};

const DIRECTION_ICONS = { 'in': ArrowRight, out: ArrowLeft, both: ArrowLeftRight };

const count = (value: number) => value.toLocaleString('en-US');

/** The two-way sync of the plugin's project accounts, on its page: how it is doing, and pause and resume. */
export function SyncSection({
  api,
  base,
  connections,
  pluginName,
}: {
  api: ApiClient;
  base: string;
  connections: PluginConnection[];
  pluginName: string;
}): JSX.Element | null {
  if (connections.length === 0) {
    return null;
  }

  return (
    <section className="fk:flex fk:flex-col fk:gap-3">
      <h2 className="fk:text-xl fk:font-semibold">Sync</h2>
      {connections.map((connection) => (
        <SyncCard api={api} base={base} connection={connection} key={connection.id} pluginName={pluginName} />
      ))}
    </section>
  );
}

function SyncCard({
  api,
  base,
  connection,
  pluginName,
}: {
  api: ApiClient;
  base: string;
  connection: PluginConnection;
  pluginName: string;
}): JSX.Element | null {
  const { data, error, mutate } = useSWR<SyncOverview>(`${base}/plugin-connections/${connection.id}/sync`, fetcher, {
    refreshInterval: (latest) => (isSyncBusy(latest?.sync) ? BUSY_REFRESH_MS : REFRESH_MS),
  });
  const quiet = data !== undefined && !isSyncBusy(data.sync);

  const catchingUp = useRef(false);

  // A failure isn't shown: the overview is still read every minute, and shows its own.
  useSWR<SyncPulse>(quiet ? `${base}/plugin-connections/${connection.id}/sync/state` : null, fetcher, {
    refreshInterval: PULSE_MS,
    // Polling stops at an error until a retry succeeds. None when the platform doesn't have it, or refuses.
    shouldRetryOnError: (failure: unknown) => !(failure instanceof FetcherError && failure.status < 500),
    errorRetryInterval: PULSE_MS,
    onSuccess: (pulse) => {
      // One at a time: another request would drop the one under way. After an error, SWR retries by itself.
      if (!data || error || catchingUp.current || !isBehind(data.sync, pulse)) {
        return;
      }

      catchingUp.current = true;
      void mutate()
        .catch(() => undefined)
        .finally(() => {
          catchingUp.current = false;
        });
    },
  });

  const { currentProjectId } = useConfig();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);

  // Disconnected meanwhile.
  if (error instanceof FetcherError && error.status === 404) {
    return null;
  }

  if (!data) {
    return error ? (
      <Alert variant="destructive">
        <AlertDescription>Unable to load the sync of {connection.displayName}.</AlertDescription>
      </Alert>
    ) : (
      <Skeleton className="fk:h-24 fk:w-full" />
    );
  }

  const { canManage, sync } = data;

  function openChat(composerPrompt: string): void {
    if (currentProjectId) {
      const state: OnboardingNavigationState = { composerPrompt };

      navigate(newProjectPath(currentProjectId), { state });
    }
  }

  async function change(action: 'pause' | 'resume'): Promise<void> {
    setBusy(true);

    try {
      await api.changePluginSync(connection.id, action);
    } catch (failure) {
      toast.error(failure instanceof Error ? failure.message : `Unable to ${action} the sync.`);
    } finally {
      // Also after a refusal: it may have been paused or resumed elsewhere.
      await mutate().catch(() => undefined);
      setBusy(false);
    }
  }

  if (!sync) {
    return (
      <div className="fk:flex fk:flex-wrap fk:items-center fk:gap-3 fk:rounded-lg fk:border fk:p-4">
        <div className="fk:flex fk:min-w-0 fk:flex-1 fk:flex-col">
          <span className="fk:truncate fk:text-sm fk:font-medium">{connection.displayName}</span>
          <span className="fk:text-sm fk:text-muted-foreground">
            {canManage
              ? `Keep records in Flexkit and ${pluginName} the same. The agent sets it up with you, and nothing syncs until you approve it.`
              : 'Not set up. Ask an owner or developer to set it up.'}
          </span>
        </div>
        {canManage ? (
          <Button
            disabled={connection.status !== 'connected'}
            size="sm"
            variant="outline"
            onClick={() => openChat(setupPrompt(pluginName, connection.displayName))}
          >
            Set up sync
          </Button>
        ) : null}
      </div>
    );
  }

  const status = syncStatus(sync);
  const running = sync.state === 'first_sync' || sync.state === 'syncing';

  return (
    <div className="fk:flex fk:flex-col fk:gap-4 fk:rounded-lg fk:border fk:p-4">
      <div className="fk:flex fk:flex-wrap fk:items-center fk:gap-3">
        <div className="fk:flex fk:min-w-0 fk:flex-1 fk:flex-col">
          <span className="fk:truncate fk:text-sm fk:font-medium">{connection.displayName}</span>
          <span className="fk:flex fk:items-center fk:gap-2 fk:text-sm fk:text-muted-foreground">
            <span aria-hidden="true" className={`fk:size-2 fk:shrink-0 fk:rounded-full ${TONES[status.tone]}`} />
            <span>
              {status.label}
              {sync.lastChangeAt
                ? ` · last change ${formatDistance(new Date(sync.lastChangeAt), new Date(), { addSuffix: true })}`
                : ''}
            </span>
          </span>
        </div>
        {canManage && running ? (
          <Button disabled={busy} size="sm" variant="outline" onClick={() => void change('pause')}>
            <Pause />
            Pause
          </Button>
        ) : null}
        {canManage && sync.state === 'paused' ? (
          <Button
            disabled={busy || connection.status !== 'connected'}
            size="sm"
            variant="outline"
            onClick={() => void change('resume')}
          >
            <Play />
            Resume
          </Button>
        ) : null}
      </div>
      {sync.paused ? (
        <Alert>
          <AlertDescription>
            {sync.paused.why}
            {canManage ? ` ${sync.paused.fix}` : ''}
          </AlertDescription>
        </Alert>
      ) : null}
      {sync.lastFirstSync ? <FirstSyncFinished last={sync.lastFirstSync} /> : null}
      <ul className="fk:flex fk:flex-col fk:divide-y">
        {sync.types.map((type) => (
          <SyncTypeRow key={`${type.external}:${type.entity}`} pluginName={pluginName} type={type} />
        ))}
      </ul>
      <SyncNumbers pluginName={pluginName} sync={sync} />
      {sync.attention.total > 0 ? (
        <div className="fk:flex fk:flex-col fk:gap-2 fk:border-t fk:pt-3">
          <div className="fk:flex fk:flex-wrap fk:items-center fk:gap-2">
            <TriangleAlert className="fk:size-4 fk:text-amber-600" />
            <span className="fk:flex-1 fk:text-sm fk:font-medium">
              {sync.attention.total === 1 ? '1 needs attention' : `${count(sync.attention.total)} need attention`}
            </span>
            {canManage ? (
              <Button
                size="sm"
                variant="outline"
                onClick={() => openChat(fixPrompt(pluginName, connection.displayName, sync.attention.total))}
              >
                Fix in chat
              </Button>
            ) : null}
          </div>
          {sync.attention.latest?.length ? (
            <ul className="fk:flex fk:flex-col fk:gap-1">
              {sync.attention.latest.map((problem) => (
                <SyncProblemRow
                  key={`${problem.kind}:${problem.externalId ?? ''}:${problem.recordId ?? ''}:${problem.createdAt}`}
                  problem={problem}
                />
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** Stays after the first sync, which is often over before anyone looks. */
function FirstSyncFinished({ last }: { last: NonNullable<SyncState['lastFirstSync']> }): JSX.Element {
  const loaded = loadedLabel(last.loaded);
  // Not in the future when this computer's clock is behind.
  const finishedAt = new Date(Math.min(Date.parse(last.finishedAt), Date.now()));

  return (
    <p className="fk:text-sm fk:text-muted-foreground">
      First sync finished {formatDistance(finishedAt, new Date(), { addSuffix: true })}
      {loaded ? ` · read ${loaded}` : ''}
    </p>
  );
}

function SyncTypeRow({ pluginName, type }: { pluginName: string; type: SyncTypeOverview }): JSX.Element {
  const Icon = DIRECTION_ICONS[type.direction];
  const progress = type.firstSync;
  const share = progress ? progressShare(progress) : null;

  return (
    <li className="fk:flex fk:flex-col fk:gap-2 fk:py-2">
      <div className="fk:flex fk:flex-wrap fk:items-center fk:gap-2 fk:text-sm">
        <span>{externalTypeLabel(type.external)}</span>
        <Icon aria-hidden="true" className="fk:size-4 fk:text-muted-foreground" />
        <span className="fk:sr-only">syncs {directionLabel(type.direction, pluginName)} with</span>
        <span>{type.entity}</span>
        <span className="fk:ml-auto fk:tabular-nums fk:text-muted-foreground">
          {progress ? `${progressLabel(progress)} · ` : ''}
          {count(type.linked)} linked
        </span>
      </div>
      {share === null ? null : (
        <div aria-hidden="true" className="fk:h-1 fk:overflow-hidden fk:rounded-full fk:bg-muted">
          <div
            className="fk:h-full fk:bg-sky-500 fk:transition-[width] fk:duration-500"
            style={{ width: `${String(share * 100)}%` }}
          />
        </div>
      )}
    </li>
  );
}

function SyncNumbers({ pluginName, sync }: { pluginName: string; sync: SyncState }): JSX.Element {
  const rows = [
    {
      label: 'Last 24 hours',
      value: `${count(sync.lastDay.applied)} synced${sync.lastDay.failed > 0 ? `, ${count(sync.lastDay.failed)} failed attempts` : ''}`,
    },
    { label: 'Active records this month, whole project', value: count(sync.activeRecordsThisMonth) },
    ...(sync.sending
      ? [{ label: `Existing records queued for ${pluginName}`, value: count(sync.sending.queued) }]
      : []),
  ];

  return (
    <dl className="fk:flex fk:flex-col fk:gap-1 fk:text-sm">
      {rows.map((row) => (
        <div className="fk:flex fk:justify-between fk:gap-4" key={row.label}>
          <dt className="fk:text-muted-foreground">{row.label}</dt>
          <dd className="fk:tabular-nums">{row.value}</dd>
        </div>
      ))}
    </dl>
  );
}

function SyncProblemRow({ problem }: { problem: SyncProblem }): JSX.Element {
  const { currentProjectId, projects } = useConfig();
  const entity = projects
    .find((project) => project.projectId === currentProjectId)
    ?.schema.find((candidate) => candidate.name === problem.entity);
  const type = problem.externalType ? externalTypeLabel(problem.externalType) : (problem.entity ?? 'Record');

  return (
    <li className="fk:flex fk:min-w-0 fk:items-baseline fk:gap-2 fk:text-sm">
      {entity && problem.recordId && currentProjectId ? (
        <Link
          className="fk:shrink-0 fk:underline fk:underline-offset-4"
          to={`/${currentProjectId}/desk/list/${entity.plural}?id=${encodeURIComponent(problem.recordId)}`}
        >
          {type}
        </Link>
      ) : (
        <span className="fk:shrink-0">{type}</span>
      )}
      <span className="fk:min-w-0 fk:break-words fk:text-muted-foreground">{problemLabel(problem)}</span>
    </li>
  );
}
