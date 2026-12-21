/**
 * What a live command answers, as a value: the REST route turns it into a status and a body, the socket (`live-commands.ts`) into an `ack` or an
 * `error`. One implementation of each command, so the two cannot drift (ADR-0025).
 */
export type Status = 400 | 404 | 409 | 502 | 503;
export interface Failure<S extends Status = Status> {
  ok: false;
  /** The HTTP status the REST route answers with. */
  status: S;
  error: string;
}
export type Outcome<T, S extends Status = Status> = { ok: true; value: T } | Failure<S>;

export const fail = <S extends Status>(status: S, error: string): Failure<S> => ({ ok: false, status, error });
