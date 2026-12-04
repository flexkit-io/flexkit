/**
 * Warms up the project's GraphQL backend when someone comes back to the Studio after a pause, so
 * the grid or record they open next does not wait for a cold server to build the project's schema.
 *
 * The backend answers `?warmup=1` with an empty 204 after building the schema and opening its
 * database connections. A backend without warm-ups ignores the parameter and runs the query in
 * the body instead, which reads nothing and still builds the schema.
 */

/** Without a request to the backend for this long, the next sign of the person warms it up. */
export const GRAPHQL_WARMUP_IDLE_MS = 2 * 60 * 1000;

export const GRAPHQL_WARMUP_BODY = JSON.stringify({ query: 'query FlexkitWarmup { __typename }' });

export function getGraphQLWarmupUrl(projectId: string): string {
  return `/api/flexkit/${projectId}/graphql?warmup=1`;
}

export class GraphQLWarmup {
  private lastTrafficAt = Number.NEGATIVE_INFINITY;

  constructor(
    private readonly send: () => void,
    private readonly now: () => number = Date.now,
    private readonly idleMs: number = GRAPHQL_WARMUP_IDLE_MS
  ) {}

  /** A request reached the backend: it is warm for a while. */
  noteTraffic(): void {
    this.lastTrafficAt = this.now();
  }

  /** The person is at the Studio: warms the backend up if nothing reached it for a while. */
  noteActivity(): boolean {
    if (this.now() - this.lastTrafficAt < this.idleMs) {
      return false;
    }

    this.noteTraffic();
    this.send();

    return true;
  }
}

/** Sends the warm-up request. Fire and forget: a failed warm-up only means a slower first query. */
export function sendGraphQLWarmup(projectId: string): void {
  fetch(getGraphQLWarmupUrl(projectId), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: GRAPHQL_WARMUP_BODY,
    credentials: 'same-origin',
  }).catch(() => undefined);
}
