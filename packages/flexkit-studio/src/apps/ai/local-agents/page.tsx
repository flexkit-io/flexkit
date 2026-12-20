import type { JSX } from 'react';
import { useId, useState } from 'react';
import { MoreHorizontalIcon, RefreshCwIcon } from 'lucide-react';
import useSWR from 'swr';
import { useConfig } from '../../../core/config/config-context';
import {
  Badge,
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  ScrollArea,
  SidebarTrigger,
  Skeleton,
  Switch,
  toast,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '../../../ui';
import { fetcher } from '../api';
import {
  changeLocalAgentFolders,
  changeLocalAgentPath,
  hasLocalAgents,
  localAgentPaths,
  setLocalAgentEnabled,
  type LocalAgent,
  type LocalAgentFoldersResponse,
  type LocalAgentsResponse,
} from './api';

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'The desktop app could not make that change.';
}

/** What stands between this agent and being used, in the order the person has to deal with it. */
function AgentNote({ agent }: { agent: LocalAgent }): JSX.Element | null {
  if (!agent.installed) {
    return (
      <p className="fk:text-xs fk:text-muted-foreground">
        Not found on this computer.{' '}
        <a
          className="fk:text-link fk:underline fk:underline-offset-2"
          href={agent.installUrl}
          rel="noreferrer"
          target="_blank"
        >
          Install {agent.name}
        </a>
        , or choose where it is from the menu.
      </p>
    );
  }

  if (!agent.signedIn) {
    return (
      <p className="fk:text-xs fk:text-amber-600">
        Signed out. Run{' '}
        <code className="fk:rounded fk:bg-muted fk:px-1 fk:font-mono fk:break-all">{agent.signInCommand}</code> in a
        terminal, then refresh.{agent.signInNote ? ` ${agent.signInNote}` : ''}
      </p>
    );
  }

  // The app can find and turn on an agent before it can run chats with it.
  if (agent.chat === false) {
    return <p className="fk:text-xs fk:text-muted-foreground">Not available in chats yet.</p>;
  }

  return null;
}

function AgentRow({
  agent,
  busy,
  onChange,
}: {
  agent: LocalAgent;
  busy: boolean;
  onChange: (_change: () => Promise<LocalAgent>) => void;
}): JSX.Element {
  const { currentProjectId } = useConfig();
  const switchId = useId();
  const projectId = currentProjectId ?? '';

  return (
    <li className="fk:flex fk:items-center fk:gap-3 fk:py-3">
      <div className="fk:min-w-0 fk:flex-1 fk:space-y-0.5">
        <div className="fk:flex fk:items-center fk:gap-2">
          <label className="fk:text-sm fk:font-medium" htmlFor={switchId}>
            {agent.name}
          </label>
          {agent.version ? <span className="fk:text-xs fk:text-muted-foreground">{agent.version}</span> : null}
        </div>
        {agent.path ? (
          <p className="fk:truncate fk:font-mono fk:text-xs fk:text-muted-foreground" title={agent.path}>
            {agent.path}
          </p>
        ) : null}
        <AgentNote agent={agent} />
      </div>
      <Switch
        checked={agent.enabled}
        disabled={busy || !agent.installed}
        id={switchId}
        onCheckedChange={(enabled) => {
          onChange(() => setLocalAgentEnabled(projectId, agent.id, enabled));
        }}
      />
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button aria-label={`More options for ${agent.name}`} disabled={busy} size="icon-sm" variant="ghost">
            <MoreHorizontalIcon className="fk:size-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem
            onClick={() => {
              onChange(() => changeLocalAgentPath(projectId, agent.id, 'choose'));
            }}
          >
            Choose location…
          </DropdownMenuItem>
          {agent.customPath ? (
            <DropdownMenuItem
              onClick={() => {
                onChange(() => changeLocalAgentPath(projectId, agent.id, 'reset'));
              }}
            >
              Find it automatically
            </DropdownMenuItem>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
    </li>
  );
}

function AgentGroup({
  agents,
  busyId,
  count,
  onChange,
  title,
}: {
  agents: LocalAgent[];
  busyId: string | null;
  count: string;
  onChange: (_agent: LocalAgent, _change: () => Promise<LocalAgent>) => void;
  title: string;
}): JSX.Element | null {
  if (agents.length === 0) {
    return null;
  }

  return (
    <section className="fk:space-y-2">
      <div className="fk:flex fk:items-center fk:gap-2">
        <h2 className="fk:text-sm fk:font-semibold">{title}</h2>
        <Badge className="fk:font-normal" variant="outline">
          {count}
        </Badge>
      </div>
      <ul className="fk:divide-y fk:rounded-md fk:border fk:px-4 fk:corner-squircle">
        {agents.map((agent) => (
          <AgentRow
            agent={agent}
            busy={busyId === agent.id}
            key={agent.id}
            onChange={(change) => {
              onChange(agent, change);
            }}
          />
        ))}
      </ul>
    </section>
  );
}

/** The folders on this computer that agents may read during chats in this project. */
function FolderSection({ projectId }: { projectId: string }): JSX.Element {
  const { data, mutate } = useSWR<LocalAgentFoldersResponse>(localAgentPaths(projectId).folders(), fetcher);
  const [busy, setBusy] = useState(false);
  const folders = data?.folders ?? [];
  const switchId = useId();
  const keepLocalId = useId();

  function handleChange(change: Parameters<typeof changeLocalAgentFolders>[1]): void {
    setBusy(true);

    void changeLocalAgentFolders(projectId, change)
      .then((next) => mutate(next, { revalidate: false }))
      .catch((changeError: unknown) => {
        toast.error(getErrorMessage(changeError));
      })
      .finally(() => {
        setBusy(false);
      });
  }

  return (
    <section className="fk:space-y-2">
      <div className="fk:flex fk:items-center fk:gap-2">
        <h2 className="fk:text-sm fk:font-semibold">Folders agents can read</h2>
        <Button
          className="fk:ml-auto"
          disabled={busy}
          size="sm"
          variant="outline"
          onClick={() => {
            handleChange({ action: 'add' });
          }}
        >
          Add folder…
        </Button>
      </div>
      {folders.length > 0 ? (
        <ul className="fk:divide-y fk:rounded-md fk:border fk:px-4 fk:corner-squircle">
          {folders.map((folder) => (
            <li className="fk:flex fk:items-center fk:gap-3 fk:py-2" key={folder}>
              <p className="fk:min-w-0 fk:flex-1 fk:truncate fk:font-mono fk:text-xs" title={folder}>
                {folder}
              </p>
              <Button
                aria-label={`Stop sharing ${folder}`}
                disabled={busy}
                size="sm"
                variant="ghost"
                onClick={() => {
                  handleChange({ action: 'remove', folder });
                }}
              >
                Remove
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="fk:rounded-md fk:border fk:px-4 fk:py-3 fk:text-sm fk:text-muted-foreground fk:corner-squircle">
          None. Agents cannot read files on this computer.
        </p>
      )}
      <p className="fk:text-xs fk:text-muted-foreground">
        In chats in this project, an agent can read the files in these folders and cannot change them. What it reads is
        sent to the agent&apos;s provider. Codex can also read system and temporary files outside them.
      </p>
      {data && data.actions !== undefined ? (
        <div className="fk:flex fk:items-center fk:gap-3 fk:rounded-md fk:border fk:px-4 fk:py-3 fk:corner-squircle">
          <div className="fk:min-w-0 fk:flex-1 fk:space-y-0.5">
            <label className="fk:text-sm fk:font-medium" htmlFor={switchId}>
              Let agents ask to change files and run commands
            </label>
            <p className="fk:text-xs fk:text-muted-foreground">
              Each time, the chat shows the exact command or the file and its new contents, and nothing happens until
              you approve. An approved command runs on this computer as you, with no limits. Files can only be written
              in the folders above.
            </p>
          </div>
          <Switch
            checked={data.actions}
            disabled={busy}
            id={switchId}
            onCheckedChange={(enabled) => {
              handleChange({ action: 'set-actions', enabled });
            }}
          />
        </div>
      ) : null}
      {data && data.keepLocal !== undefined ? (
        <div className="fk:flex fk:items-center fk:gap-3 fk:rounded-md fk:border fk:px-4 fk:py-3 fk:corner-squircle">
          <div className="fk:min-w-0 fk:flex-1 fk:space-y-0.5">
            <label className="fk:text-sm fk:font-medium" htmlFor={keepLocalId}>
              Keep local chats on this computer
            </label>
            <p className="fk:text-xs fk:text-muted-foreground">
              A chat with a local agent is otherwise saved to Flexkit with your other chats in this project, so it is in
              your history wherever you sign in. Turned on, new local chats stay in this app only.
            </p>
          </div>
          <Switch
            checked={data.keepLocal}
            disabled={busy}
            id={keepLocalId}
            onCheckedChange={(enabled) => {
              handleChange({ action: 'set-keep-local', enabled });
            }}
          />
        </div>
      ) : null}
    </section>
  );
}

/**
 * Settings for local agents: the coding agents on this computer that the
 * desktop app can run for the person, on their own account. Nothing is used
 * until they turn it on here.
 */
export function LocalAgentsPage(): JSX.Element {
  const { currentProjectId } = useConfig();
  const available = hasLocalAgents();
  const key = available && currentProjectId ? localAgentPaths(currentProjectId).agents() : null;
  const { data, error, isLoading, mutate } = useSWR<LocalAgentsResponse>(key, fetcher, { revalidateOnFocus: true });
  const [busyId, setBusyId] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  if (!available) {
    return (
      <main className="fk:flex fk:h-full fk:flex-1 fk:items-center fk:justify-center fk:p-8 fk:text-sm fk:text-muted-foreground">
        Local agents are not available here.
      </main>
    );
  }

  const agents = data?.agents ?? [];
  const installed = agents.filter((agent) => agent.installed);
  const missing = agents.filter((agent) => !agent.installed);

  function handleChange(agent: LocalAgent, change: () => Promise<LocalAgent>): void {
    setBusyId(agent.id);

    void change()
      .then((updated) =>
        mutate(
          (current) => ({ agents: (current?.agents ?? []).map((item) => (item.id === updated.id ? updated : item)) }),
          { revalidate: false }
        )
      )
      .catch((changeError: unknown) => {
        toast.error(getErrorMessage(changeError));
      })
      .finally(() => {
        setBusyId(null);
      });
  }

  /** Looks again without the app's short cache: the person just installed or signed in. */
  function handleRefresh(): void {
    if (!currentProjectId) {
      return;
    }

    setRefreshing(true);

    void mutate(fetcher<LocalAgentsResponse>(localAgentPaths(currentProjectId).agents(true)), { revalidate: false })
      .catch(() => {
        toast.error('Unable to check the agents on this computer.');
      })
      .finally(() => {
        setRefreshing(false);
      });
  }

  let content: JSX.Element;

  if (isLoading) {
    content = (
      <div className="fk:space-y-3">
        <Skeleton className="fk:h-5 fk:w-32" />
        <Skeleton className="fk:h-28 fk:w-full" />
      </div>
    );
  } else if (error || !data) {
    content = <p className="fk:text-sm fk:text-muted-foreground">Unable to check the agents on this computer.</p>;
  } else {
    content = (
      <>
        <AgentGroup
          agents={installed}
          busyId={busyId}
          count={`${installed.length.toString()} detected`}
          title="Installed"
          onChange={handleChange}
        />
        <AgentGroup
          agents={missing}
          busyId={busyId}
          count={missing.length === 1 ? '1 agent' : `${missing.length.toString()} agents`}
          title="Available to install"
          onChange={handleChange}
        />
        {currentProjectId ? <FolderSection projectId={currentProjectId} /> : null}
      </>
    );
  }

  return (
    <div className="fk:flex fk:h-full fk:min-h-0 fk:flex-col">
      <div className="fk:mb-2 fk:flex fk:shrink-0 fk:items-center fk:gap-2 fk:pr-4">
        <Tooltip>
          <TooltipTrigger asChild>
            <SidebarTrigger className="fk:-ml-1 fk:h-4 fk:w-4" />
          </TooltipTrigger>
          <TooltipContent>Toggle Sidebar</TooltipContent>
        </Tooltip>
        <h1 className="fk:text-sm fk:font-medium">Local agents</h1>
        <Button
          className="fk:ml-auto"
          disabled={refreshing || isLoading}
          size="sm"
          variant="ghost"
          onClick={handleRefresh}
        >
          <RefreshCwIcon className={refreshing ? 'fk:animate-spin' : undefined} />
          Refresh
        </Button>
      </div>
      <ScrollArea className="fk:h-0 fk:min-h-0 fk:flex-1">
        <div className="fk:mx-auto fk:max-w-2xl fk:space-y-6 fk:pb-6 fk:pr-4 fk:pt-4">
          <p className="fk:text-sm fk:text-muted-foreground">
            Use a coding agent you already have on this computer, on your own account with its provider. Flexkit Studio
            starts the program for you; it never sees your sign-in. Turn on the agents you want to use.
          </p>
          {content}
        </div>
      </ScrollArea>
    </div>
  );
}
