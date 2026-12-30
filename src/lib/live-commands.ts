import { z } from 'zod';
import type { Db } from '../db/index.js';
import { clipEndAction } from '../db/replay-set-types.js';
import { clipCueOf } from './clip-cue.js';
import { transportCommand, TRANSPORT_COMMANDS } from './live-command.js';
import { cutProgram } from '../routes/playback.js';
import { clearInPoint, dskLayer, inPointShape, setActiveScreen, setDskLayer, setClipEndAction, setInPoint, setScreenSpeed, takeReplay } from '../routes/replay-sets.js';
import type { Services } from '../services.js';
import { fail, type Outcome, type Status } from './outcome.js';
import { prvGroupOf } from './replay-flow.js';
import type { ReplayHub } from './replay-hub.js';
import type { ServerMessage } from './replay-state.js';

/**
 * The live commands of the replay socket (ADR-0025). Each is a function of the same name as its REST route's body (`cutProgram`, `takeReplay`,
 * `setActiveScreen`), so the socket and REST give the same result by construction: the table below only turns a message into the call and an
 * `Outcome` into an `ack` or an `error`.
 *
 * TO ADD A COMMAND (the transport commands of #230): add one entry to `COMMANDS` with a zod schema for its arguments and a `run` that calls the
 * function the REST route calls. Nothing else changes: the envelope (`cmd`, `seq`, `client_ref`), the order, the answers and the rejection of a
 * command in flight when the socket drops are the connection's, below.
 */

/** What a command runs with: the services, the database, the hub, and the replay set the socket follows. */
export interface CommandContext {
  services: Services;
  db: Db;
  hub: ReplayHub;
  /** The replay set (and so the replay's id) the socket is on. */
  replayId: string;
  log: (message: string | object, msg?: string) => void;
}

export interface CommandDef<A = unknown> {
  /** The command's own fields; the envelope's (`cmd`, `seq`, `client_ref`) are not part of it. */
  args: z.ZodType<A>;
  run(ctx: CommandContext, args: A): Promise<Outcome<unknown>>;
}

const screen = z.enum(['pgm', 'prv']);

function command<A>(def: CommandDef<A>): CommandDef<A> {
  return def;
}

/** A transport command: the screen it is for, and Strom's own fields for the command, which go on as they are (`live-command.ts`). */
const transportArgs = z.object({ screen }).passthrough();
const screenId = (ctx: CommandContext, s: 'pgm' | 'prv') => (s === 'prv' ? prvGroupOf(ctx.replayId) : ctx.replayId);
const transport = (cmd: (typeof TRANSPORT_COMMANDS)[number]) => command({
  args: transportArgs,
  run: (ctx, { screen: s, ...rest }: z.infer<typeof transportArgs>) => transportCommand(ctx, screenId(ctx, s), { ...rest, cmd }),
});

export const COMMANDS: Record<string, CommandDef<any>> = {
  /** Cut a source of a screen's group to its bus: `PUT /groups/:groupId/playback/program` (`<id>` for PGM, `<id>-prv` for PRV). */
  cut: command({
    args: z.object({ screen, source: z.number().int().min(0) }),
    run: (ctx, a) => cutProgram(ctx, a.screen === 'prv' ? prvGroupOf(ctx.replayId) : ctx.replayId, a.source),
  }),
  /** Transport: `POST /groups/:groupId/playback/command`, to the player on the screen's bus now. */
  play: transport('play'),
  pause: transport('pause'),
  live: transport('live'),
  seek: transport('seek'),
  jog: transport('jog'),
  uncue: transport('uncue'),
  /** Cue: with `in` and `out` the raw pass-through of the transport route (a `clipId` then says which clip it is); with only a `clipId` the clip route's cue (`PUT /groups/:groupId/playback/clip`). */
  cue: command({
    args: transportArgs,
    run: async (ctx, { screen: s, ...rest }: z.infer<typeof transportArgs>) => {
      if (!('clipId' in rest) || 'in' in rest || 'out' in rest) return transportCommand(ctx, screenId(ctx, s), { ...rest, cmd: 'cue' });
      const cue = clipCueOf(ctx.services);
      return cue ? cue(screenId(ctx, s), rest, { warn: ((m: string | object, msg?: string) => ctx.log(m, msg)) as never }) : fail(503, 'Clips cannot be cued on this server.');
    },
  }),
  /** Take: `POST /replay-sets/:id/take`. */
  take: command({
    args: z.object({}),
    run: (ctx) => takeReplay(ctx, ctx.replayId, ctx.log),
  }),
  /** The active screen: `PUT /replay-sets/:id/active-screen`. */
  active_screen: command({
    args: z.object({ screen }),
    run: (ctx, a) => setActiveScreen(ctx, ctx.replayId, a.screen),
  }),
  /** The set speed of a screen: `PUT /replay-sets/:id/set-speed`. */
  set_speed: command({
    args: z.object({ screen, speed: z.number().finite() }),
    run: (ctx, a) => setScreenSpeed(ctx, ctx.replayId, a.screen, a.speed),
  }),
  /** A graphic layer on or off: `PUT /replay-sets/:id/dsk`. */
  dsk: command({
    args: z.object({ layer: dskLayer, enabled: z.boolean() }),
    run: (ctx, a) => setDskLayer(ctx, ctx.replayId, a.layer, a.enabled),
  }),
  /** "At clip end": `PUT /replay-sets/:id/clip-end-action`. */
  clip_end_action: command({
    args: z.object({ endAction: clipEndAction }),
    run: (ctx, a) => setClipEndAction(ctx, ctx.replayId, a.endAction),
  }),
  /** The waiting In point: `PUT /replay-sets/:id/in-point`. */
  set_in_point: command({
    args: inPointShape,
    run: (ctx, a) => setInPoint(ctx, ctx.replayId, a),
  }),
  /** Clear it: `DELETE /replay-sets/:id/in-point`. */
  clear_in_point: command({
    args: z.object({}),
    run: (ctx) => clearInPoint(ctx, ctx.replayId),
  }),
};

/** The `code` of an `error` for an HTTP status: Strom's replay API v3 names its errors the same way (`invalid`, `conflict`, ...). */
const CODES: Record<Status, string> = { 400: 'invalid', 404: 'not_found', 409: 'conflict', 502: 'upstream', 503: 'unavailable' };

export interface Ack {
  type: 'ack';
  /** The command's `seq`, as sent. */
  seq: unknown;
  client_ref: string | null;
  cmd: string;
  /** What the REST route answers as its body. */
  result: unknown;
}
export interface ErrorReply {
  type: 'error';
  seq: unknown;
  client_ref: string | null;
  cmd: string | null;
  /** `invalid`, `not_found`, `conflict`, `upstream`, `unavailable`, or `connection_closed`. */
  code: string;
  /** The status the REST route answers with in the same case; 0 for `connection_closed`. */
  status: number;
  error: string;
}
export type Reply = Ack | ErrorReply;
/** What a connection sends to its client. */
export type Outgoing = ServerMessage | Reply;

const envelope = z.object({ cmd: z.string(), seq: z.unknown().optional(), client_ref: z.string().optional() }).passthrough();

const errorReply = (seq: unknown, clientRef: string | null, cmd: string | null, status: Status | 0, error: string): ErrorReply => ({
  type: 'error', seq: seq ?? null, client_ref: clientRef, cmd, code: status === 0 ? 'connection_closed' : CODES[status], status, error,
});

/**
 * One client of the socket. Commands run one at a time, in the order they were sent (a second does not start before the first has been answered).
 * When the connection closes, the command that is running and every one waiting are rejected with `connection_closed`: none is retried, and none
 * that has not started ever starts. The one that was running cannot be taken back: its effect on Strom may have happened, and its answer is lost
 * with the connection, so a client that reconnects reads the state (a new `snapshot`) instead of assuming.
 */
export class Connection {
  private chain: Promise<unknown> = Promise.resolve();
  private closed = false;
  private onClosed!: () => void;
  private readonly closedP = new Promise<void>((resolve) => { this.onClosed = resolve; });

  /**
   * `send` writes a message to the client; `resync` answers a `resync` request with a snapshot (or null when there is none to give).
   */
  constructor(
    private readonly ctx: CommandContext,
    private readonly send: (message: Outgoing) => void,
    private readonly resync: () => ServerMessage | null,
    private readonly commands: Record<string, CommandDef<any>> = COMMANDS,
  ) {}

  get isClosed(): boolean {
    return this.closed;
  }

  /** The client closed or the connection dropped. */
  close(): void {
    this.closed = true;
    this.onClosed();
  }

  /** A text frame from the client. Answers are sent as they are ready; the returned promise settles when this frame has been answered. */
  async receive(text: string): Promise<void> {
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      return this.reply(errorReply(null, null, null, 400, 'The message is not JSON.'));
    }
    const parsed = envelope.safeParse(raw);
    if (!parsed.success) return this.reply(errorReply((raw as { seq?: unknown } | null)?.seq, null, null, 400, 'A message is an object with a `cmd`.'));
    const { cmd, seq, client_ref: clientRef, ...rest } = parsed.data;
    if (cmd === 'resync') {
      const snapshot = this.resync();
      if (snapshot) this.reply(snapshot);
      return;
    }
    this.reply(await this.submit(cmd, seq, clientRef ?? null, rest));
  }

  /** Queue one command and answer it: an `ack`, or an `error` (also for a command that was not run because the connection closed). */
  submit(cmd: string, seq: unknown, clientRef: string | null, args: Record<string, unknown>): Promise<Reply> {
    const def = Object.prototype.hasOwnProperty.call(this.commands, cmd) ? this.commands[cmd] : undefined;
    if (!def) return Promise.resolve(errorReply(seq, clientRef, cmd, 400, `Unknown command \`${cmd}\`.`));
    const checked = def.args.safeParse(args);
    if (!checked.success) return Promise.resolve(errorReply(seq, clientRef, cmd, 400, checked.error.issues.map((i) => `${i.path.join('.') || 'message'}: ${i.message}`).join('; ')));
    const rejected = () => errorReply(seq, clientRef, cmd, 0, 'The connection closed before the command was answered; it was not retried. Read the state to see whether it took effect.');
    if (this.closed) return Promise.resolve(rejected());
    const run = this.chain.then(async (): Promise<Reply> => {
      if (this.closed) return rejected();
      let out: Outcome<unknown>;
      try {
        out = await def.run(this.ctx, checked.data);
      } catch (err) {
        out = fail(502, err instanceof Error ? err.message : String(err));
      }
      return out.ok ? { type: 'ack', seq: seq ?? null, client_ref: clientRef, cmd, result: out.value } : errorReply(seq, clientRef, cmd, out.status, out.error);
    });
    this.chain = run;
    return Promise.race([run, this.closedP.then(rejected)]);
  }

  private reply(message: Outgoing): void {
    if (!this.closed) this.send(message);
  }
}
