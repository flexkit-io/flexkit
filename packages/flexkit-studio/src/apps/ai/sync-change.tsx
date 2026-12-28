import type { JSX } from 'react';
import type { AutomationApprovalOperation } from './types';

/**
 * What a sync approval changes, as the platform describes it: the lines after the first one, which
 * is the card's title. What changes data in bulk comes first, then the mapping with a line per field.
 */
export function describeSyncChange(operations: AutomationApprovalOperation[]): string[] {
  return operations.flatMap((operation) =>
    operation.query
      .split('\n')
      .slice(1)
      .filter((line) => line.trim() !== '')
  );
}

/** Shown open, not behind "Action details": these lines are what the person approves. */
export function SyncChangeView({ operations }: { operations: AutomationApprovalOperation[] }): JSX.Element {
  const lines = describeSyncChange(operations);
  const variables = operations.flatMap((operation) =>
    operation.variables && Object.keys(operation.variables).length > 0 ? [operation.variables] : []
  );

  return (
    <div className="fk:space-y-3">
      {lines.length > 0 ? (
        <div
          className="fk:max-h-96 fk:space-y-1 fk:overflow-y-auto fk:rounded-md fk:border fk:p-3 fk:text-sm fk:corner-squircle"
          data-testid="sync-change"
        >
          {lines.map((line, index) => (
            // Indented lines are the fields of the record type above them.
            <p
              className={`fk:whitespace-pre-wrap fk:break-words${line.startsWith(' ') ? ' fk:pl-4 fk:text-xs fk:text-muted-foreground' : ''}`}
              key={index.toString()}
            >
              {line.trim()}
            </p>
          ))}
        </div>
      ) : null}
      {variables.length > 0 ? (
        <details className="fk:rounded-md fk:border fk:border-border fk:corner-squircle">
          <summary className="fk:cursor-pointer fk:px-3 fk:py-2 fk:text-xs fk:font-medium fk:text-muted-foreground">
            Technical details
          </summary>
          <pre className="fk:overflow-x-auto fk:border-t fk:border-border fk:p-3 fk:text-xs">
            {variables.map((value) => JSON.stringify(value, null, 2)).join('\n')}
          </pre>
        </details>
      ) : null}
    </div>
  );
}
