import type { JSX } from 'react';
import { lazy, Suspense, useId, useMemo, useState, useTransition } from 'react';
import { format, formatDistance } from 'date-fns';
import {
  ArrowRightIcon,
  CheckIcon,
  LoaderCircle,
  MoveRightIcon,
  PlayIcon,
  TriangleAlertIcon,
  XIcon,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import {
  Badge,
  Button,
  Checkbox,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DrawerModal,
  Input,
  Skeleton,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Textarea,
} from '../../ui';
import { paths, type ApiClient } from './api';
import { useRevalidateApprovalsCount } from './approvals-count';
import { diffLines, type DiffLine } from './line-diff';
import { watchSchemaDeployment } from './schema-deploy-watch';
import { SyncChangeView } from './sync-change';
import type {
  AutomationApproval,
  AutomationApprovalOperation,
  AutomationApprovalPreviewOperation,
  AutomationApprovalStatus,
  AutomationChangePreview,
  AutomationNotifyRule,
  AutomationProposalPreview,
  SkillProposalFields,
  SkillProposalPreview,
} from './types';

// The Markdown editor is heavy; load it only when a skill proposal is shown.
const SkillContentPane = lazy(() => import('./skills-pages').then((module) => ({ default: module.SkillContentPane })));

const APPROVAL_STATUS_STYLES: { [status in AutomationApprovalStatus]: string } = {
  approved: 'fk:bg-success/20 fk:text-success',
  cancelled: 'fk:bg-secondary fk:text-secondary-foreground',
  expired: 'fk:bg-secondary fk:text-secondary-foreground',
  pending: 'fk:bg-amber-500/20 fk:text-amber-600',
  rejected: 'fk:bg-destructive/15 fk:text-destructive',
};

export function ApprovalStatusBadge({ status }: { status: AutomationApprovalStatus }): JSX.Element {
  return (
    <Badge
      className={`fk:border-none fk:h-4.75 fk:text-[0.6875rem] fk:leading-4.5 fk:tracking-wide ${APPROVAL_STATUS_STYLES[status]}`}
      variant="secondary"
    >
      {status}
    </Badge>
  );
}

function formatCellValue(value: unknown): string {
  if (value === null || value === undefined) {
    return '—';
  }

  if (typeof value === 'object') {
    return JSON.stringify(value);
  }

  return String(value);
}

function DiffCell({ after, before }: { after: unknown; before: unknown }): JSX.Element {
  const beforeText = formatCellValue(before);
  const afterText = formatCellValue(after);

  if (beforeText === afterText) {
    return <span className="fk:text-muted-foreground">{beforeText}</span>;
  }

  return (
    <span className="fk:inline-flex fk:flex-wrap fk:items-center fk:gap-1.5">
      <span className="fk:rounded fk:bg-destructive/10 fk:px-1 fk:text-destructive fk:line-through fk:corner-squircle">
        {beforeText}
      </span>
      <MoveRightIcon className="fk:size-3 fk:shrink-0 fk:text-muted-foreground" />
      <span className="fk:rounded fk:bg-success/15 fk:px-1 fk:text-success fk:corner-squircle">{afterText}</span>
    </span>
  );
}

function getOperationTitle(operation: AutomationApprovalPreviewOperation): string {
  const entity = operation.entity ?? 'entities';
  const count = operation.affectedCount !== null ? ` · ${operation.affectedCount.toString()} affected` : '';

  if (operation.kind === 'create') {
    return `Create ${entity}${count}`;
  }

  if (operation.kind === 'update') {
    return `Update ${entity}${count}`;
  }

  if (operation.kind === 'delete') {
    return `Delete ${entity}${count}`;
  }

  return `Mutation on ${entity}${count}`;
}

function OperationPreviewTable({ operation }: { operation: AutomationApprovalPreviewOperation }): JSX.Element | null {
  if (operation.rows.length === 0) {
    return null;
  }

  const contextColumns = (operation.contextColumns ?? []).filter((column) => column !== '_id');

  if (operation.kind === 'delete') {
    return (
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Records to delete</TableHead>
            {contextColumns.map((column) => (
              <TableHead key={column}>{column}</TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {operation.rows.map((row, index) => (
            <TableRow className="fk:bg-destructive/5" key={row.id ?? index.toString()}>
              <TableCell className="fk:font-mono fk:text-xs fk:text-destructive">
                {row.id ?? formatCellValue(row.before?._id)}
              </TableCell>
              {contextColumns.map((column) => (
                <TableCell className="fk:text-xs fk:text-muted-foreground" key={column}>
                  {formatCellValue(row.before?.[column])}
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    );
  }

  const columns = operation.columns.filter((column) => column !== '_id' && !contextColumns.includes(column));

  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>ID</TableHead>
          {contextColumns.map((column) => (
            <TableHead key={column}>{column}</TableHead>
          ))}
          {columns.map((column) => (
            <TableHead key={column}>{column}</TableHead>
          ))}
        </TableRow>
      </TableHeader>
      <TableBody>
        {operation.rows.map((row, index) => (
          <TableRow key={row.id ?? index.toString()}>
            <TableCell className="fk:font-mono fk:text-xs fk:text-muted-foreground">{row.id ?? '—'}</TableCell>
            {contextColumns.map((column) => (
              <TableCell className="fk:max-w-72 fk:text-xs fk:text-muted-foreground" key={column}>
                <span className="fk:line-clamp-3">{formatCellValue(row.before?.[column])}</span>
              </TableCell>
            ))}
            {columns.map((column) => (
              <TableCell className="fk:text-xs" key={column}>
                {operation.kind === 'create' ? (
                  <span className="fk:rounded fk:bg-success/15 fk:px-1 fk:text-success fk:corner-squircle">
                    {formatCellValue(row.after?.[column])}
                  </span>
                ) : (
                  <DiffCell after={row.after?.[column]} before={row.before?.[column]} />
                )}
              </TableCell>
            ))}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

function OperationDocuments({
  operations,
  plugin,
  chat,
  title,
}: {
  operations: AutomationApprovalOperation[];
  plugin: boolean;
  chat: boolean;
  title?: string;
}): JSX.Element {
  return (
    <details className="fk:rounded-md fk:border fk:border-border fk:corner-squircle">
      <summary className="fk:cursor-pointer fk:px-3 fk:py-2 fk:text-xs fk:font-medium fk:text-muted-foreground">
        {title ??
          (chat ? 'Action details' : plugin ? 'Plugin tool and arguments' : `GraphQL documents (${operations.length})`)}
      </summary>
      <div className="fk:space-y-3 fk:border-t fk:border-border fk:p-3">
        {operations.map((operation, index) => (
          <div className="fk:space-y-2" key={index.toString()}>
            <pre className="fk:overflow-x-auto fk:rounded-md fk:bg-muted fk:p-3 fk:text-xs fk:corner-squircle">
              {operation.query}
            </pre>
            {operation.variables && Object.keys(operation.variables).length > 0 ? (
              <pre className="fk:overflow-x-auto fk:rounded-md fk:bg-muted/60 fk:p-3 fk:text-xs fk:corner-squircle">
                {JSON.stringify(operation.variables, null, 2)}
              </pre>
            ) : null}
          </div>
        ))}
      </div>
    </details>
  );
}

function getChatPluginAction(
  approval: AutomationApproval
): { action: string; app: string; account?: string; scope?: 'project' | 'personal' } | null {
  if (approval.kind !== 'plugin') {
    return null;
  }

  const toolPath = approval.operations[0]?.query.split('\n')[0]?.trim();
  const segments = toolPath?.split('/');
  const toolName = segments?.at(-1);
  const pluginName = segments?.[0];

  if (!toolName || !pluginName || segments?.length < 2) {
    return null;
  }

  const action = toolName
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .toLowerCase();
  const app = pluginName.replace(/[_-]+/g, ' ').replace(/\b\w/g, (letter) => letter.toUpperCase());
  const query = approval.operations[0]?.query ?? '';
  const connection = /^Connection:\s*(Project|Personal)\s+—\s+(.+)$/m.exec(query);

  if (connection?.[1] && connection[2]) {
    return {
      action,
      app,
      account: connection[2].trim(),
      scope: connection[1] === 'Project' ? 'project' : 'personal',
    };
  }

  // Older approvals only carried the account email.
  const account = /^Connection:.*?([^\s<>]+@[^\s<>]+)\s*$/m.exec(query)?.[1];

  return { action, app, account };
}

function getChatActionTitle(approval: AutomationApproval): string {
  const pluginAction = getChatPluginAction(approval);

  if (pluginAction) {
    return `${pluginAction.action.charAt(0).toUpperCase()}${pluginAction.action.slice(1)} in ${pluginAction.app}`;
  }

  if (approval.kind === 'exec') {
    return 'Run a sandbox command';
  }

  if (approval.kind === 'schema') {
    return approval.operationsSummary.replace(/^Schema: /, '');
  }

  if (approval.kind === 'automation' && approval.preview?.automation) {
    return `Create the automation “${approval.preview.automation.name}”`;
  }

  if (approval.kind === 'automation' && approval.preview?.automationChange) {
    return `Change the automation “${approval.preview.automationChange.name}”`;
  }

  if (approval.kind === 'skill' && approval.preview?.skill) {
    const { before, name } = approval.preview.skill;

    return before ? `Change the skill “${before.name}”` : `Create the skill “${name}”`;
  }

  return approval.kind === 'plugin' ? 'Use a connected app' : approval.operationsSummary;
}

function SchemaRowsTable({ operation }: { operation: AutomationApprovalPreviewOperation }): JSX.Element | null {
  if (operation.rows.length === 0) {
    return null;
  }

  const isSet = (value: unknown): boolean => value !== null && value !== undefined && value !== false;
  // Hide columns no row sets; in a change table also hide columns no row changes.
  const shownColumns = operation.columns.filter((column) => {
    const anySet = operation.rows.some((row) => isSet(row.before?.[column]) || isSet(row.after?.[column]));

    if (!anySet) return false;
    if (operation.kind !== 'update') return true;

    return operation.rows.some((row) => formatCellValue(row.before?.[column]) !== formatCellValue(row.after?.[column]));
  });

  return (
    <div className="fk:overflow-x-auto fk:rounded-md fk:border fk:border-border fk:corner-squircle">
      <Table className="fk:text-xs">
        <TableHeader>
          <TableRow>
            <TableHead className="fk:h-8">
              {operation.entity === 'scopes' || operation.entity === 'spaces' || operation.entity === 'studio'
                ? 'Setting'
                : 'Attribute'}
            </TableHead>
            {shownColumns.map((column) => (
              <TableHead className="fk:h-8" key={column}>
                {column}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {operation.rows.map((row, index) => (
            <TableRow key={row.id ?? index.toString()}>
              <TableCell className="fk:py-1.5 fk:font-mono fk:text-[0.7rem]">
                {operation.kind === 'delete' ? (
                  <span className="fk:line-through fk:text-destructive">{row.id}</span>
                ) : (
                  row.id
                )}
                {operation.kind === 'update' && row.before === null ? (
                  <Badge className="fk:ml-2" variant="secondary">
                    new
                  </Badge>
                ) : null}
                {operation.kind === 'update' && row.after === null ? (
                  <Badge className="fk:ml-2" variant="destructive">
                    removed
                  </Badge>
                ) : null}
              </TableCell>
              {shownColumns.map((column) => (
                <TableCell className="fk:py-1.5" key={column}>
                  {operation.kind === 'create' ? (
                    <span>{formatCellValue(row.after?.[column])}</span>
                  ) : operation.kind === 'delete' ? (
                    <span className="fk:text-muted-foreground">{formatCellValue(row.before?.[column])}</span>
                  ) : (
                    <DiffCell after={row.after?.[column]} before={row.before?.[column]} />
                  )}
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

function getSchemaOperationTitle(operation: AutomationApprovalPreviewOperation): string {
  const entity = operation.entity ?? 'schema';

  if (entity === 'scopes' || entity === 'spaces' || entity === 'studio') {
    return `Change ${entity === 'studio' ? 'Studio settings' : entity}`;
  }

  if (operation.kind === 'create') {
    return `Add entity ${entity} · ${operation.rows.length.toString()} attribute${operation.rows.length === 1 ? '' : 's'}`;
  }

  if (operation.kind === 'delete') {
    return `Remove entity ${entity}`;
  }

  return `Change entity ${entity}`;
}

/** Review card body for agent-proposed schema deployments. */
function SchemaChangePreview({ preview }: { preview: NonNullable<AutomationApproval['preview']> }): JSX.Element {
  const summary = preview.schema;

  return (
    <div className="fk:space-y-4">
      {summary && summary.breakingChanges.length > 0 ? (
        <div className="fk:rounded-md fk:border fk:border-destructive/30 fk:bg-destructive/5 fk:p-3 fk:text-sm fk:corner-squircle">
          <div className="fk:mb-1 fk:flex fk:items-center fk:gap-2 fk:font-medium fk:text-destructive">
            <TriangleAlertIcon className="fk:size-4" />
            Breaking changes: existing data becomes inaccessible
          </div>
          <ul className="fk:list-disc fk:pl-5 fk:text-destructive">
            {summary.breakingChanges.map((change) => (
              <li key={change}>{change}</li>
            ))}
          </ul>
        </div>
      ) : null}
      {summary && summary.warnings.length > 0 ? (
        <div className="fk:rounded-md fk:border fk:border-amber-500/40 fk:bg-amber-500/10 fk:p-3 fk:text-sm fk:corner-squircle">
          <ul className="fk:list-disc fk:pl-5">
            {summary.warnings.map((warning) => (
              <li key={warning}>{warning}</li>
            ))}
          </ul>
        </div>
      ) : null}
      {preview.operations.map((operation, index) => (
        <div className="fk:space-y-2" key={`${operation.entity ?? ''}-${index.toString()}`}>
          <div className={`fk:text-sm fk:font-medium ${operation.kind === 'delete' ? 'fk:text-destructive' : ''}`}>
            {getSchemaOperationTitle(operation)}
          </div>
          <SchemaRowsTable operation={operation} />
        </div>
      ))}
      {preview.operations.length === 0 ? (
        <div className="fk:rounded-md fk:border fk:border-dashed fk:p-3 fk:text-xs fk:text-muted-foreground fk:corner-squircle">
          No visible entity changes. Review the operations below.
        </div>
      ) : null}
    </div>
  );
}

/** Fields the card syncs from parent props; ignores object identity from SWR. */
function isSameApprovalSnapshot(left: AutomationApproval, right: AutomationApproval): boolean {
  return (
    left.id === right.id &&
    left.status === right.status &&
    left.decidedAt === right.decidedAt &&
    left.decidedBy === right.decidedBy &&
    left.executedAt === right.executedAt &&
    left.error === right.error &&
    left.reason === right.reason &&
    left.expiresAt === right.expiresAt &&
    left.operationsSummary === right.operationsSummary &&
    left.affectedCount === right.affectedCount &&
    JSON.stringify(left.preview) === JSON.stringify(right.preview)
  );
}

interface DecideOptions {
  approved: boolean;
  /** For a proposed automation: edited instructions and whether to run it once now. */
  automationEdits?: { instructions?: string; runOnce?: boolean };
  force?: boolean;
  reason?: string;
  remember?: boolean;
  /** For a proposed skill: the fields the approver edited. */
  skillEdits?: Partial<SkillProposalFields>;
}

function useApprovalDecision({
  api,
  approval: initialApproval,
  onDecided,
}: {
  api: ApiClient;
  approval: AutomationApproval;
  onDecided?: (_approval: AutomationApproval) => void;
}): {
  approval: AutomationApproval;
  decide: (_options: DecideOptions) => void;
  errorMessage: string;
  isDeciding: boolean;
  isPending: boolean;
  isRejectDialogOpen: boolean;
  isStale: boolean;
  rejectReason: string;
  setIsRejectDialogOpen: (_open: boolean) => void;
  setRejectReason: (_reason: string) => void;
} {
  const [approval, setApproval] = useState(initialApproval);
  // Keep local state for decide() responses, but adopt fresher parent data when
  // list polling / SWR revalidation replaces the prop with meaningfully new
  // data (e.g. refreshed preview while still pending). Never regress a local
  // decision back to pending — mutate/revalidation can briefly return stale
  // pending rows. Do not clear isStale here: a reference-only revalidation
  // must not drop the stale-preview banner / "Approve anyway" (force) path.
  const [prevInitialApproval, setPrevInitialApproval] = useState(initialApproval);
  const [errorMessage, setErrorMessage] = useState('');
  const [isDeciding, startDecideTransition] = useTransition();
  const [isRejectDialogOpen, setIsRejectDialogOpen] = useState(false);
  const [isStale, setIsStale] = useState(false);
  const [rejectReason, setRejectReason] = useState('');
  const revalidateApprovalsCount = useRevalidateApprovalsCount();

  if (initialApproval !== prevInitialApproval) {
    setPrevInitialApproval(initialApproval);

    if (!isSameApprovalSnapshot(initialApproval, prevInitialApproval)) {
      const wouldRegressDecision =
        approval.id === initialApproval.id && approval.status !== 'pending' && initialApproval.status === 'pending';

      if (!wouldRegressDecision) {
        setApproval(initialApproval);
      }
    }
  }

  function applyResult(nextApproval: AutomationApproval): void {
    setApproval(nextApproval);
    // The sidebar badge counts pending approvals; a decision changes it now.
    revalidateApprovalsCount();

    // An approved schema change deploys in the background; refresh the
    // project schema when it lands, wherever the approval came from.
    if (nextApproval.kind === 'schema' && nextApproval.status === 'approved') {
      watchSchemaDeployment({
        approvalId: nextApproval.id,
        approvalUrl: paths(nextApproval.projectId).approval(nextApproval.id),
        projectId: nextApproval.projectId,
      });
    }

    onDecided?.(nextApproval);
  }

  function decide({
    approved,
    automationEdits,
    force = false,
    reason,
    remember = false,
    skillEdits,
  }: DecideOptions): void {
    startDecideTransition(async () => {
      setErrorMessage('');

      try {
        const result = await api.decideApproval(approval.id, {
          approved,
          ...(automationEdits ? { automationEdits } : {}),
          force,
          reason,
          remember,
          ...(skillEdits ? { skillEdits } : {}),
        });

        if (result.errorCode === 'stale_preview') {
          setIsStale(true);

          if (result.approval) {
            setApproval(result.approval);
          }

          return;
        }

        setIsStale(false);
        setIsRejectDialogOpen(false);

        if (result.approval) {
          applyResult(result.approval);
        } else if (result.success) {
          // Successful decide omitted the payload — exit pending using the
          // decision we just submitted (the server accepted it).
          applyResult({
            ...approval,
            decidedAt: approval.decidedAt ?? new Date().toISOString(),
            reason: reason ?? approval.reason,
            status: approved ? 'approved' : 'rejected',
          });
        } else if (result.errorCode === 'already_decided') {
          // Never invent a status from the click — the real decision may differ.
          // Ask the parent to revalidate so the true approval can load.
          onDecided?.(approval);
        }

        // When already_decided includes an approval, the badge reflects truth.
        // Otherwise surface the server message (including already_decided
        // without a payload). errorMessage may be omitted on some 400 bodies.
        if (!result.success && (result.errorCode !== 'already_decided' || !result.approval)) {
          const message = Array.isArray(result.errorMessage) ? result.errorMessage.join(', ') : result.errorMessage;

          setErrorMessage(message || 'Failed to submit the decision.');
        }
      } catch (error) {
        setErrorMessage(error instanceof Error ? error.message : 'Failed to submit the decision.');
      }
    });
  }

  return {
    approval,
    decide,
    errorMessage,
    isDeciding,
    isPending: approval.status === 'pending',
    isRejectDialogOpen,
    isStale,
    rejectReason,
    setIsRejectDialogOpen,
    setRejectReason,
  };
}

function ApprovalDecisionActions({
  allowRemember = false,
  askForRejectionReason,
  decide,
  isDeciding,
  isRejectDialogOpen,
  isStale,
  rejectReason,
  setIsRejectDialogOpen,
  setRejectReason,
  variant,
}: {
  /** Offer "always allow this tool for this automation" alongside Approve. */
  allowRemember?: boolean;
  askForRejectionReason: boolean;
  decide: (_options: { approved: boolean; force?: boolean; reason?: string; remember?: boolean }) => void;
  isDeciding: boolean;
  isRejectDialogOpen: boolean;
  isStale: boolean;
  rejectReason: string;
  setIsRejectDialogOpen: (_open: boolean) => void;
  setRejectReason: (_reason: string) => void;
  variant: 'header' | 'inline';
}): JSX.Element {
  const isHeader = variant === 'header';
  const buttonClassName = isHeader ? 'fk:px-8 fk:min-w-32' : undefined;
  const buttonSize = isHeader ? 'default' : 'sm';
  const [remember, setRemember] = useState(false);
  const rememberId = useId();

  return (
    <>
      <div className="fk:flex fk:flex-nowrap fk:items-center fk:gap-2">
        <Button
          className={buttonClassName}
          disabled={isDeciding}
          size={buttonSize}
          onClick={() => decide({ approved: true, force: isStale, remember: allowRemember && remember })}
        >
          {isDeciding ? <LoaderCircle className="fk:size-4 fk:animate-spin" /> : <CheckIcon className="fk:size-4" />}
          {isStale ? 'Approve anyway' : 'Approve'}
        </Button>
        <Button
          className={buttonClassName}
          disabled={isDeciding}
          size={buttonSize}
          variant="outline"
          onClick={() => {
            if (askForRejectionReason) {
              setRejectReason('');
              setIsRejectDialogOpen(true);
            } else {
              decide({ approved: false });
            }
          }}
        >
          <XIcon className="fk:size-4" />
          Reject
        </Button>
        {allowRemember ? (
          <label
            className="fk:ml-1 fk:flex fk:cursor-pointer fk:items-center fk:gap-1.5 fk:whitespace-nowrap fk:text-xs fk:text-muted-foreground"
            htmlFor={rememberId}
          >
            <Checkbox checked={remember} id={rememberId} onCheckedChange={(checked) => setRemember(checked === true)} />
            Always allow this tool for this automation
          </label>
        ) : null}
      </div>

      {askForRejectionReason ? (
        <Dialog open={isRejectDialogOpen} onOpenChange={setIsRejectDialogOpen}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Reject this proposal?</DialogTitle>
              <DialogDescription>
                The mutation will not be executed. The agent receives your reason and can adapt its plan.
              </DialogDescription>
            </DialogHeader>
            <Textarea
              placeholder="Optional reason for the agent..."
              value={rejectReason}
              onChange={(event) => setRejectReason(event.target.value)}
            />
            <DialogFooter>
              <Button disabled={isDeciding} size="sm" variant="outline" onClick={() => setIsRejectDialogOpen(false)}>
                Cancel
              </Button>
              <Button
                disabled={isDeciding}
                size="sm"
                variant="destructive"
                onClick={() => decide({ approved: false, reason: rejectReason.trim() || undefined })}
              >
                {isDeciding ? (
                  <LoaderCircle className="fk:size-4 fk:animate-spin" />
                ) : (
                  <ArrowRightIcon className="fk:size-4" />
                )}
                Reject proposal
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ) : null}
    </>
  );
}

const NOTIFY_RULE_LABELS: { [rule in AutomationNotifyRule]: string } = {
  always: 'Every finished run',
  failures: 'Failures only',
  never: 'Never',
  when_flagged: 'Results that need attention',
};

function describeVisibility(proposal: Pick<AutomationProposalPreview, 'spaceLabel' | 'visibility'>): string {
  if (proposal.visibility === 'personal') {
    return 'Only you';
  }

  return proposal.visibility === 'space' ? `Space: ${proposal.spaceLabel ?? 'unknown'}` : 'Everyone in the project';
}

/** What a chat-proposed automation will be, with the instructions editable while it waits for a decision. */
function AutomationProposalView({
  approval,
  instructions,
  isPending,
  proposal,
  onInstructionsChange,
}: {
  approval: AutomationApproval;
  instructions: string;
  isPending: boolean;
  proposal: AutomationProposalPreview;
  onInstructionsChange?: (_instructions: string) => void;
}): JSX.Element {
  const instructionsId = useId();
  const created = approval.createdAutomation ?? null;
  const rows: { label: string; value: string }[] = [
    ...(proposal.replacesMonitor
      ? [{ label: 'Replaces', value: `The monitor “${proposal.replacesMonitor}”, which stops once this exists` }]
      : []),
    { label: 'Runs', value: proposal.triggers.join('\n') },
    ...(proposal.enabled === false
      ? [{ label: 'Status', value: 'Starts paused. Turn it on from its page once you have tried it.' }]
      : []),
    { label: 'Visible to', value: describeVisibility(proposal) },
    {
      label: 'Data changes',
      value: proposal.mutationPolicy === 'auto_approve' ? 'Applied without review' : 'Wait for approval',
    },
    {
      label: 'Notifications',
      value: `${NOTIFY_RULE_LABELS[proposal.notifyRule]}${proposal.notifyCreator ? ', to you' : ''}${
        proposal.subscribers.length > 0 ? ` and ${proposal.subscribers.join(', ')}` : ''
      }`,
    },
    ...(proposal.plugins.length > 0
      ? [
          {
            label: 'Plugins',
            value: proposal.plugins
              .map((plugin) =>
                [
                  plugin.account ? `${plugin.name} as ${plugin.account}` : plugin.name,
                  plugin.deliveryChannels.length > 0 ? `posting to ${plugin.deliveryChannels.join(', ')}` : '',
                ]
                  .filter(Boolean)
                  .join(', ')
              )
              .join('\n'),
          },
        ]
      : []),
    ...(proposal.skills.length > 0 ? [{ label: 'Skills', value: proposal.skills.join(', ') }] : []),
    ...(proposal.customTools.length > 0 ? [{ label: 'Custom tools', value: proposal.customTools.join(', ') }] : []),
    { label: 'Model', value: proposal.modelLabel },
  ];

  return (
    <div className="fk:space-y-4">
      {proposal.mutationPolicy === 'auto_approve' ? (
        <div
          className="fk:flex fk:items-start fk:gap-2 fk:rounded-md fk:border fk:border-amber-500/40 fk:bg-amber-500/10 fk:p-3 fk:text-sm fk:corner-squircle"
          role="status"
        >
          <TriangleAlertIcon className="fk:mt-0.5 fk:size-4 fk:shrink-0 fk:text-amber-600" />
          <span>
            Every run will change data{proposal.plugins.length > 0 ? ' and call these plugins' : ''} without asking
            anyone first. Reject and ask for review if that is not what you want.
          </span>
        </div>
      ) : null}
      <dl className="fk:grid fk:grid-cols-[max-content_1fr] fk:gap-x-4 fk:gap-y-1.5 fk:text-sm">
        {rows.map((row) => (
          <div className="fk:contents" key={row.label}>
            <dt className="fk:text-muted-foreground">{row.label}</dt>
            <dd className="fk:whitespace-pre-line">{row.value}</dd>
          </div>
        ))}
      </dl>
      <div className="fk:space-y-1.5">
        <label className="fk:text-sm fk:font-medium" htmlFor={instructionsId}>
          Instructions
        </label>
        {isPending && onInstructionsChange ? (
          <>
            <p className="fk:text-xs fk:text-muted-foreground">
              The automation never sees this chat, so these instructions are all it has to go on. Edit them before
              creating it.
            </p>
            <Textarea
              className="fk:min-h-40 fk:text-sm"
              id={instructionsId}
              value={instructions}
              onChange={(event) => onInstructionsChange(event.target.value)}
            />
          </>
        ) : (
          <p
            className="fk:whitespace-pre-wrap fk:rounded-md fk:border fk:p-3 fk:text-sm fk:corner-squircle"
            id={instructionsId}
          >
            {instructions}
          </p>
        )}
      </div>
      {created ? (
        <div className="fk:flex fk:flex-wrap fk:gap-2">
          <Button asChild size="sm" variant="outline">
            <Link to={`/${approval.projectId}/ai/automations/${created.automationId}`}>Open the automation</Link>
          </Button>
          {created.runId ? (
            <Button asChild size="sm" variant="ghost">
              <Link to={`/${approval.projectId}/ai/automations/${created.automationId}/runs/${created.runId}`}>
                View its first run
              </Link>
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** What changes on an existing automation: each changed setting before and after. */
function AutomationChangeView({
  approval,
  change,
}: {
  approval: AutomationApproval;
  change: AutomationChangePreview;
}): JSX.Element {
  const settings = change.changes.filter((field) => field.field !== 'instructions');
  const instructions = change.changes.find((field) => field.field === 'instructions');

  return (
    <div className="fk:space-y-4">
      {settings.length > 0 ? (
        <dl className="fk:grid fk:grid-cols-[max-content_1fr] fk:gap-x-4 fk:gap-y-2 fk:text-sm">
          {settings.map((field) => (
            <div className="fk:contents" key={field.field}>
              <dt className="fk:text-muted-foreground">{field.label}</dt>
              <dd className="fk:space-y-0.5">
                <div className="fk:whitespace-pre-line fk:text-muted-foreground fk:line-through">{field.before}</div>
                <div className="fk:whitespace-pre-line">{field.after}</div>
              </dd>
            </div>
          ))}
        </dl>
      ) : null}
      {instructions ? (
        <div className="fk:grid fk:gap-3 fk:md:grid-cols-2">
          {[
            { label: 'Current instructions', muted: true, text: instructions.before },
            { label: 'New instructions', muted: false, text: instructions.after },
          ].map((block) => (
            <div className="fk:min-w-0 fk:space-y-1.5" key={block.label}>
              <div className="fk:text-sm fk:font-medium">{block.label}</div>
              <p
                className={`fk:whitespace-pre-wrap fk:rounded-md fk:border fk:p-3 fk:text-sm fk:corner-squircle${block.muted ? ' fk:text-muted-foreground' : ''}`}
              >
                {block.text}
              </p>
            </div>
          ))}
        </div>
      ) : null}
      <Button asChild size="sm" variant="outline">
        <Link to={`/${approval.projectId}/ai/automations/${change.automationId}`}>Open the automation</Link>
      </Button>
    </div>
  );
}

/** Create, Create and run once now, Reject: the decisions on a proposed automation. */
function AutomationDecisionActions({
  decide,
  instructions,
  isDeciding,
  proposal,
}: {
  decide: (_options: DecideOptions) => void;
  instructions: string;
  isDeciding: boolean;
  proposal: AutomationProposalPreview;
}): JSX.Element {
  const trimmed = instructions.trim();
  const edits = trimmed !== proposal.instructions.trim() ? { instructions: trimmed } : {};

  return (
    <div className="fk:flex fk:flex-wrap fk:items-center fk:gap-2">
      <Button
        disabled={isDeciding || trimmed.length === 0}
        size="sm"
        variant={proposal.runOnceAfterCreate ? 'outline' : 'default'}
        onClick={() => decide({ approved: true, automationEdits: { ...edits, runOnce: false } })}
      >
        {isDeciding ? <LoaderCircle className="fk:size-4 fk:animate-spin" /> : <CheckIcon className="fk:size-4" />}
        Create
      </Button>
      <Button
        disabled={isDeciding || trimmed.length === 0}
        size="sm"
        variant={proposal.runOnceAfterCreate ? 'default' : 'outline'}
        onClick={() => decide({ approved: true, automationEdits: { ...edits, runOnce: true } })}
      >
        <PlayIcon className="fk:size-4" />
        Create and run once now
      </Button>
      <Button disabled={isDeciding} size="sm" variant="outline" onClick={() => decide({ approved: false })}>
        <XIcon className="fk:size-4" />
        Reject
      </Button>
    </div>
  );
}

/** Unchanged runs longer than this are folded down to their first and last lines. */
const DIFF_CONTEXT_LINES = 3;

type FoldedDiffLine = DiffLine | { kind: 'folded'; count: number };

function foldUnchanged(lines: DiffLine[]): FoldedDiffLine[] {
  const folded: FoldedDiffLine[] = [];
  let index = 0;

  while (index < lines.length) {
    if (lines[index]!.kind !== 'same') {
      folded.push(lines[index]!);
      index++;
      continue;
    }

    let end = index;

    while (end < lines.length && lines[end]!.kind === 'same') end++;

    const run = lines.slice(index, end);
    const head = index === 0 ? 0 : DIFF_CONTEXT_LINES;
    const tail = end === lines.length ? 0 : DIFF_CONTEXT_LINES;

    if (run.length > head + tail + 1) {
      folded.push(
        ...run.slice(0, head),
        { count: run.length - head - tail, kind: 'folded' },
        ...run.slice(run.length - tail)
      );
    } else {
      folded.push(...run);
    }

    index = end;
  }

  return folded;
}

const DIFF_LINE_STYLES: { [kind in DiffLine['kind']]: { className: string; marker: string } } = {
  added: { className: 'fk:bg-success/10', marker: '+' },
  removed: { className: 'fk:bg-destructive/10 fk:text-muted-foreground', marker: '−' },
  same: { className: '', marker: ' ' },
};

/** What a change does to a skill's Markdown, line by line. */
function ContentDiff({ after, before }: { after: string; before: string }): JSX.Element {
  const lines = useMemo(() => diffLines(before, after), [after, before]);

  if (!lines) {
    return (
      <p className="fk:rounded-md fk:border fk:border-dashed fk:p-3 fk:text-xs fk:text-muted-foreground fk:corner-squircle">
        The skill is too long to compare line by line. Review the new content below.
      </p>
    );
  }

  const added = lines.filter((line) => line.kind === 'added').length;
  const removed = lines.filter((line) => line.kind === 'removed').length;

  return (
    <div className="fk:space-y-1.5">
      <div className="fk:text-xs fk:text-muted-foreground">
        <span className="fk:text-success">+{added.toString()}</span>{' '}
        <span className="fk:text-destructive">−{removed.toString()}</span> lines
      </div>
      <div className="fk:max-h-96 fk:overflow-auto fk:rounded-md fk:border fk:py-1 fk:font-mono fk:text-xs fk:corner-squircle">
        {foldUnchanged(lines).map((line, index) =>
          line.kind === 'folded' ? (
            <div className="fk:px-3 fk:py-0.5 fk:text-muted-foreground" key={index.toString()}>
              ⋯ {line.count.toString()} unchanged {line.count === 1 ? 'line' : 'lines'}
            </div>
          ) : (
            <div className={`fk:flex fk:gap-2 fk:px-3 ${DIFF_LINE_STYLES[line.kind].className}`} key={index.toString()}>
              <span aria-hidden className="fk:w-2 fk:shrink-0 fk:select-none fk:text-muted-foreground">
                {DIFF_LINE_STYLES[line.kind].marker}
              </span>
              <span className="fk:min-w-0 fk:whitespace-pre-wrap fk:break-words">{line.text || ' '}</span>
            </div>
          )
        )}
      </div>
    </div>
  );
}

/** Before and after of a short field that changed; nothing when it did not. */
function ChangedField({ after, before, label }: { after: string; before: string; label: string }): JSX.Element | null {
  if (after === before) {
    return null;
  }

  return (
    <div className="fk:contents">
      <dt className="fk:text-muted-foreground">{label}</dt>
      <dd className="fk:space-y-0.5">
        <div className="fk:whitespace-pre-line fk:text-muted-foreground fk:line-through">{before}</div>
        <div className="fk:whitespace-pre-line">{after}</div>
      </dd>
    </div>
  );
}

/** When the agent reads a proposed skill, in words; a proposal from before load modes loads on demand. */
function describeLoadMode(loadMode: SkillProposalFields['loadMode']): string {
  return loadMode === 'always' ? 'Always, in every chat and run that can see it' : 'When relevant';
}

/**
 * A skill the chat agent proposed, or its change to an existing skill. While
 * it waits for a decision the approver can edit every field; a change also
 * shows what it does to the current skill, updated as they edit.
 */
function SkillProposalView({
  approval,
  fields,
  isPending,
  proposal,
  onFieldsChange,
}: {
  approval: AutomationApproval;
  fields: SkillProposalFields;
  isPending: boolean;
  proposal: SkillProposalPreview;
  onFieldsChange?: (_fields: SkillProposalFields) => void;
}): JSX.Element {
  const nameId = useId();
  const descriptionId = useId();
  const { before } = proposal;
  const skillId = approval.savedSkillId ?? proposal.skillId;
  const editable = isPending && onFieldsChange;

  return (
    <div className="fk:space-y-4">
      <dl className="fk:grid fk:grid-cols-[max-content_1fr] fk:gap-x-4 fk:gap-y-2 fk:text-sm">
        <dt className="fk:text-muted-foreground">Visible to</dt>
        <dd>{describeVisibility(proposal)}</dd>
        {before ? (
          <>
            <ChangedField after={fields.name} before={before.name} label="Name" />
            <ChangedField after={fields.description} before={before.description} label="Description" />
            <ChangedField
              after={describeLoadMode(proposal.loadMode)}
              before={describeLoadMode(before.loadMode)}
              label="Loads"
            />
          </>
        ) : (
          <>
            <dt className="fk:text-muted-foreground">Loads</dt>
            <dd>{describeLoadMode(proposal.loadMode)}</dd>
          </>
        )}
      </dl>
      {before ? (
        before.content === fields.content ? (
          <p className="fk:text-sm fk:text-muted-foreground">The content stays the same.</p>
        ) : (
          <div className="fk:space-y-1.5">
            <div className="fk:text-sm fk:font-medium">Changes to the content</div>
            <ContentDiff after={fields.content} before={before.content} />
          </div>
        )
      ) : null}
      {editable ? (
        <div className="fk:space-y-3">
          <p className="fk:text-xs fk:text-muted-foreground">
            Every chat and automation that can see this skill picks it by its description and follows its content. Edit
            them before saving.
          </p>
          <div className="fk:space-y-1.5">
            <label className="fk:text-sm fk:font-medium" htmlFor={nameId}>
              Name
            </label>
            <Input
              id={nameId}
              maxLength={120}
              value={fields.name}
              onChange={(event) => onFieldsChange({ ...fields, name: event.target.value })}
            />
          </div>
          <div className="fk:space-y-1.5">
            <label className="fk:text-sm fk:font-medium" htmlFor={descriptionId}>
              Description
            </label>
            <Textarea
              className="fk:min-h-16 fk:text-sm"
              id={descriptionId}
              maxLength={1024}
              value={fields.description}
              onChange={(event) => onFieldsChange({ ...fields, description: event.target.value })}
            />
          </div>
          <div className="fk:flex fk:h-96 fk:min-w-0 fk:flex-col">
            <Suspense fallback={<Skeleton className="fk:min-h-0 fk:flex-1 fk:rounded-md" />}>
              <SkillContentPane
                content={fields.content}
                onChange={(content) => onFieldsChange({ ...fields, content })}
              />
            </Suspense>
          </div>
        </div>
      ) : (
        <div className="fk:space-y-3 fk:text-sm">
          {before ? null : (
            <div className="fk:space-y-0.5">
              <div className="fk:font-medium">Description</div>
              <p className="fk:whitespace-pre-line fk:text-muted-foreground">{fields.description}</p>
            </div>
          )}
          <details className="fk:rounded-md fk:border fk:corner-squircle">
            <summary className="fk:cursor-pointer fk:px-3 fk:py-2 fk:font-medium">Content</summary>
            <pre className="fk:max-h-96 fk:overflow-auto fk:whitespace-pre-wrap fk:border-t fk:p-3 fk:font-mono fk:text-xs">
              {fields.content}
            </pre>
          </details>
        </div>
      )}
      {skillId && (!isPending || before) ? (
        <Button asChild size="sm" variant="outline">
          <Link to={`/${approval.projectId}/ai/skills/${skillId}`}>Open the skill</Link>
        </Button>
      ) : null}
    </div>
  );
}

/** Save and Reject: the decisions on a proposed skill. Only the fields the approver changed are sent. */
function SkillDecisionActions({
  decide,
  fields,
  isDeciding,
  proposal,
}: {
  decide: (_options: DecideOptions) => void;
  fields: SkillProposalFields;
  isDeciding: boolean;
  proposal: SkillProposalPreview;
}): JSX.Element {
  const trimmed: SkillProposalFields = {
    content: fields.content.trim(),
    description: fields.description.trim(),
    name: fields.name.trim(),
  };
  const isIncomplete = !trimmed.name || !trimmed.description || !trimmed.content;
  const skillEdits = Object.fromEntries(
    (Object.keys(trimmed) as ('content' | 'description' | 'name')[])
      .filter((field) => trimmed[field] !== proposal[field].trim())
      .map((field) => [field, trimmed[field]])
  ) as Partial<SkillProposalFields>;

  return (
    <div className="fk:flex fk:flex-wrap fk:items-center fk:gap-2">
      <Button
        disabled={isDeciding || isIncomplete}
        size="sm"
        onClick={() => decide({ approved: true, ...(Object.keys(skillEdits).length > 0 ? { skillEdits } : {}) })}
      >
        {isDeciding ? <LoaderCircle className="fk:size-4 fk:animate-spin" /> : <CheckIcon className="fk:size-4" />}
        {proposal.before ? 'Save changes' : 'Save skill'}
      </Button>
      <Button disabled={isDeciding} size="sm" variant="outline" onClick={() => decide({ approved: false })}>
        <XIcon className="fk:size-4" />
        Reject
      </Button>
    </div>
  );
}

/**
 * The editable fields of a skill proposal: the approver's edits for this
 * approval, otherwise what the agent proposed. Keyed by approval id, so a
 * preview that arrives late or a different approval never shows stale edits.
 */
function useSkillFields(approval: AutomationApproval): {
  fields: SkillProposalFields | null;
  proposal: SkillProposalPreview | null;
  setFields: (_fields: SkillProposalFields) => void;
} {
  const proposal = approval.kind === 'skill' ? (approval.preview?.skill ?? null) : null;
  const [edits, setEdits] = useState<{ approvalId: string; fields: SkillProposalFields } | null>(null);
  const fields =
    edits?.approvalId === approval.id
      ? edits.fields
      : proposal
        ? { content: proposal.content, description: proposal.description, name: proposal.name }
        : null;

  return { fields, proposal, setFields: (next) => setEdits({ approvalId: approval.id, fields: next }) };
}

function ApprovalCardBody({
  approval,
  automationInstructions,
  chat,
  errorMessage,
  isPending,
  isStale,
  onAutomationInstructionsChange,
  onSkillFieldsChange,
  skillFields,
}: {
  approval: AutomationApproval;
  /** The proposed automation's instructions as the approver edits them. */
  automationInstructions?: string;
  chat: boolean;
  errorMessage: string;
  isPending: boolean;
  isStale: boolean;
  onAutomationInstructionsChange?: (_instructions: string) => void;
  onSkillFieldsChange?: (_fields: SkillProposalFields) => void;
  /** The proposed skill as the approver edits it. */
  skillFields?: SkillProposalFields;
}): JSX.Element {
  const { preview } = approval;
  const pluginAction = chat ? getChatPluginAction(approval) : null;

  return (
    // min-w-0 lets the card shrink inside flex/grid parents (e.g. DrawerModal)
    // so wide preview tables scroll inside their own container instead of
    // stretching the layout.
    <div className="fk:min-w-0 fk:max-w-full fk:space-y-4">
      <div className="fk:flex fk:flex-wrap fk:items-center fk:gap-2">
        <ApprovalStatusBadge status={approval.status} />
        {approval.kind === 'schema' ? <Badge variant="outline">Schema change</Badge> : null}
        {approval.kind === 'automation' ? (
          <Badge variant="outline">{preview?.automationChange ? 'Automation change' : 'New automation'}</Badge>
        ) : null}
        {approval.kind === 'skill' ? (
          <Badge variant="outline">{preview?.skill?.before ? 'Skill change' : 'New skill'}</Badge>
        ) : null}
        {approval.kind === 'sync' ? <Badge variant="outline">Sync</Badge> : null}
        <span className="fk:text-sm fk:font-medium">
          {chat ? getChatActionTitle(approval) : approval.operationsSummary}
        </span>
      </div>
      <div className="fk:text-xs fk:text-muted-foreground">
        {approval.automationName ? `${approval.automationName} · ` : ''}
        requested {formatDistance(new Date(approval.requestedAt), new Date(), { addSuffix: true })}
        {isPending ? ` · expires ${formatDistance(new Date(approval.expiresAt), new Date(), { addSuffix: true })}` : ''}
        {approval.decidedAt ? ` · decided ${format(new Date(approval.decidedAt), 'PPpp')}` : ''}
      </div>

      {isStale ? (
        <div className="fk:flex fk:items-start fk:gap-2 fk:rounded-md fk:border fk:border-amber-500/40 fk:bg-amber-500/10 fk:p-3 fk:text-sm fk:corner-squircle">
          <TriangleAlertIcon className="fk:mt-0.5 fk:size-4 fk:shrink-0 fk:text-amber-600" />
          <span>
            The affected data changed since this proposal was created. The preview below has been refreshed — review it
            and approve again to proceed.
          </span>
        </div>
      ) : null}

      {approval.kind === 'automation' && preview?.automation ? (
        <AutomationProposalView
          approval={approval}
          instructions={automationInstructions ?? preview.automation.instructions}
          isPending={isPending}
          proposal={preview.automation}
          onInstructionsChange={onAutomationInstructionsChange}
        />
      ) : approval.kind === 'automation' && preview?.automationChange ? (
        <AutomationChangeView approval={approval} change={preview.automationChange} />
      ) : approval.kind === 'skill' && preview?.skill ? (
        <SkillProposalView
          approval={approval}
          fields={skillFields ?? preview.skill}
          isPending={isPending}
          proposal={preview.skill}
          onFieldsChange={onSkillFieldsChange}
        />
      ) : approval.kind === 'schema' && preview ? (
        <SchemaChangePreview preview={preview} />
      ) : approval.kind === 'sync' ? (
        <div className="fk:space-y-3">
          {preview?.reason ? (
            <p className="fk:whitespace-pre-line fk:text-sm" data-testid="approval-reason">
              <span className="fk:font-medium">The assistant’s explanation:</span> {preview.reason}
            </p>
          ) : null}
          <SyncChangeView operations={approval.operations} />
        </div>
      ) : preview && preview.operations.length > 0 ? (
        <div className="fk:space-y-4">
          {preview.reason ? (
            <p className="fk:whitespace-pre-line fk:text-sm" data-testid="approval-reason">
              {preview.reason}
            </p>
          ) : null}
          {preview.operations.map((operation, index) => (
            <div className="fk:space-y-2" key={index.toString()}>
              <div className="fk:text-sm fk:font-medium">{getOperationTitle(operation)}</div>
              {operation.kind === 'delete' && operation.affectedCount !== null ? (
                <div className="fk:rounded-md fk:border fk:border-destructive/30 fk:bg-destructive/5 fk:p-3 fk:text-sm fk:text-destructive fk:corner-squircle">
                  {operation.affectedCount.toString()} record{operation.affectedCount === 1 ? '' : 's'} will be
                  permanently deleted.
                </div>
              ) : null}
              <OperationPreviewTable operation={operation} />
              {operation.truncated ? (
                <div className="fk:text-xs fk:text-muted-foreground">
                  Preview limited to the first {operation.rows.length.toString()} rows.
                </div>
              ) : null}
            </div>
          ))}
        </div>
      ) : (
        <div className="fk:rounded-md fk:border fk:border-dashed fk:p-3 fk:text-xs fk:text-muted-foreground fk:corner-squircle">
          {chat
            ? pluginAction
              ? `This action uses ${pluginAction.scope === 'project' ? "the project's" : 'your'} ${pluginAction.app} account${pluginAction.account ? ` (${pluginAction.account})` : ''}. Check the details before deciding.`
              : 'The assistant wants to make this change. Check the details before deciding.'
            : approval.kind === 'plugin'
              ? 'Review the account, tool, and arguments before allowing this external call.'
              : approval.kind === 'exec'
                ? "This command runs inside the run's ephemeral sandbox but may send data out or reach other hosts. Review the command line before allowing it."
                : 'No structured preview is available for this proposal. Review the raw GraphQL documents below.'}
        </div>
      )}

      {approval.kind === 'automation' || approval.kind === 'skill' || approval.kind === 'sync' ? null : (
        <OperationDocuments
          chat={chat}
          operations={approval.operations}
          plugin={approval.kind === 'plugin' || approval.kind === 'exec'}
          title={
            approval.kind === 'exec' ? 'Command and options' : approval.kind === 'schema' ? 'Operations' : undefined
          }
        />
      )}

      {approval.reason ? (
        <div className="fk:text-sm">
          <span className="fk:font-medium">Reason:</span> {approval.reason}
        </div>
      ) : null}
      {approval.error ? (
        <div className="fk:rounded-md fk:border fk:border-destructive/30 fk:bg-destructive/5 fk:p-3 fk:text-sm fk:corner-squircle">
          Execution failed: {approval.error}
        </div>
      ) : null}
      {approval.executedAt && !approval.error ? (
        <div className="fk:flex fk:items-center fk:gap-2 fk:text-sm fk:text-success">
          <CheckIcon className="fk:size-4" />
          Executed {format(new Date(approval.executedAt), 'PPpp')}
        </div>
      ) : null}
      {errorMessage ? <div className="fk:text-sm fk:text-destructive">{errorMessage}</div> : null}
    </div>
  );
}

export function ApprovalCard({
  api,
  approval: initialApproval,
  chat,
  onDecided,
}: {
  api: ApiClient;
  approval: AutomationApproval;
  chat: boolean;
  onDecided?: (_approval: AutomationApproval) => void;
}): JSX.Element {
  const {
    approval,
    decide,
    errorMessage,
    isDeciding,
    isPending,
    isRejectDialogOpen,
    isStale,
    rejectReason,
    setIsRejectDialogOpen,
    setRejectReason,
  } = useApprovalDecision({ api, approval: initialApproval, onDecided });
  const proposal = approval.kind === 'automation' ? (approval.preview?.automation ?? null) : null;
  const [automationInstructions, setAutomationInstructions] = useState(proposal?.instructions ?? '');
  const skill = useSkillFields(approval);

  return (
    <>
      <ApprovalCardBody
        approval={approval}
        automationInstructions={proposal ? automationInstructions : undefined}
        chat={chat}
        errorMessage={errorMessage}
        isPending={isPending}
        isStale={isStale}
        onAutomationInstructionsChange={proposal ? setAutomationInstructions : undefined}
        onSkillFieldsChange={skill.proposal ? skill.setFields : undefined}
        skillFields={skill.fields ?? undefined}
      />
      {isPending && skill.proposal && skill.fields ? (
        <div className="fk:mt-4">
          <SkillDecisionActions
            decide={decide}
            fields={skill.fields}
            isDeciding={isDeciding}
            proposal={skill.proposal}
          />
        </div>
      ) : isPending && proposal ? (
        <div className="fk:mt-4">
          <AutomationDecisionActions
            decide={decide}
            instructions={automationInstructions}
            isDeciding={isDeciding}
            proposal={proposal}
          />
        </div>
      ) : isPending ? (
        <div className="fk:mt-4">
          <ApprovalDecisionActions
            allowRemember={!chat && approval.kind === 'plugin' && Boolean(approval.automationId)}
            askForRejectionReason={!chat}
            decide={decide}
            isDeciding={isDeciding}
            isRejectDialogOpen={isRejectDialogOpen}
            isStale={isStale}
            rejectReason={rejectReason}
            setIsRejectDialogOpen={setIsRejectDialogOpen}
            setRejectReason={setRejectReason}
            variant="inline"
          />
        </div>
      ) : null}
    </>
  );
}

export function ApprovalDrawer({
  api,
  approval: initialApproval,
  onClose,
  onDecided,
}: {
  api: ApiClient;
  approval: AutomationApproval;
  onClose: () => void;
  onDecided?: (_approval: AutomationApproval) => void;
}): JSX.Element {
  const {
    approval,
    decide,
    errorMessage,
    isDeciding,
    isPending,
    isRejectDialogOpen,
    isStale,
    rejectReason,
    setIsRejectDialogOpen,
    setRejectReason,
  } = useApprovalDecision({ api, approval: initialApproval, onDecided });
  const proposal = approval.kind === 'automation' ? (approval.preview?.automation ?? null) : null;
  const [automationInstructions, setAutomationInstructions] = useState(proposal?.instructions ?? '');
  const skill = useSkillFields(approval);

  return (
    <DrawerModal
      actions={
        isPending && skill.proposal && skill.fields ? (
          <SkillDecisionActions
            decide={decide}
            fields={skill.fields}
            isDeciding={isDeciding}
            proposal={skill.proposal}
          />
        ) : isPending && proposal ? (
          <AutomationDecisionActions
            decide={decide}
            instructions={automationInstructions}
            isDeciding={isDeciding}
            proposal={proposal}
          />
        ) : isPending ? (
          <ApprovalDecisionActions
            allowRemember={approval.kind === 'plugin' && Boolean(approval.automationId)}
            askForRejectionReason
            decide={decide}
            isDeciding={isDeciding}
            isRejectDialogOpen={isRejectDialogOpen}
            isStale={isStale}
            rejectReason={rejectReason}
            setIsRejectDialogOpen={setIsRejectDialogOpen}
            setRejectReason={setRejectReason}
            variant="header"
          />
        ) : null
      }
      depth={0}
      isFocused
      onClose={onClose}
      title={
        proposal
          ? 'Automation proposal'
          : approval.preview?.automationChange
            ? 'Automation change'
            : skill.proposal
              ? skill.proposal.before
                ? 'Skill change'
                : 'Skill proposal'
              : 'Mutation proposal'
      }
    >
      <ApprovalCardBody
        approval={approval}
        automationInstructions={proposal ? automationInstructions : undefined}
        chat={false}
        errorMessage={errorMessage}
        isPending={isPending}
        isStale={isStale}
        onAutomationInstructionsChange={proposal ? setAutomationInstructions : undefined}
        onSkillFieldsChange={skill.proposal ? skill.setFields : undefined}
        skillFields={skill.fields ?? undefined}
      />
    </DrawerModal>
  );
}
