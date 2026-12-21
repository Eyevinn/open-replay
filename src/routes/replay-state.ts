import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import { WebSocketServer, type WebSocket } from 'ws';
import type { Db } from '../db/index.js';
import { Connection, type CommandContext } from '../lib/live-commands.js';
import type { ReplayHub } from '../lib/replay-hub.js';
import type { Services } from '../services.js';
import { setExists } from './replay-sets.js';

/** The path of a replay set's socket, under the API prefix (so the shared-key check that guards `/api/v1` guards it, as it does the Strom proxy). */
export const REPLAY_SOCKET = /^\/api\/v1\/replay-sets\/([^/]+)\/ws$/;
const PING_MS = 25_000;
/** A client that has this much unsent data is not reading: it is dropped, and gets a snapshot when it comes back. */
const MAX_BUFFERED = 4 * 1024 * 1024;
const MAX_MESSAGE = 64 * 1024;

const refuse = (socket: Duplex, status: string) => {
  socket.write(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  socket.destroy();
};

/**
 * One WebSocket per replay set (ADR-0025): `GET /api/v1/replay-sets/:id/ws`. The server sends a `snapshot` of the replay's shared state, then
 * `change` messages with a `seq`; the client sends `cut`, `take` and `active_screen` commands, each answered by an `ack` or an `error`
 * (see `live-commands.ts`), and `resync` to ask for a new snapshot.
 *
 * It is a WebSocket upgrade, which Fastify's routes do not see, so it is handled on the server's `upgrade` event. `authorised` is the same
 * shared-key check as the `/api/v1` hook (a browser cannot set a header on a WebSocket: the Studio's own socket to Strom has the same limit).
 * The hook that closes the app also closes every socket, so the server can stop.
 */
export async function replayStateRoutes(app: FastifyInstance, opts: { services: Services; db: Db; hub: ReplayHub; authorised: (req: IncomingMessage) => boolean }) {
  const { services, db, hub } = opts;
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE });
  const clients = new Set<WebSocket>();

  const onUpgrade = (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const match = REPLAY_SOCKET.exec((req.url ?? '').split('?', 1)[0]!);
    if (!match) {
      // Not ours. When the Strom proxy is there it owns its own prefix; when this is the only listener, nobody else will answer.
      if (app.server.listenerCount('upgrade') === 1) socket.destroy();
      return;
    }
    // Until `ws` takes the socket over, an error on it (a reset while the checks run) would crash the process.
    socket.on('error', () => socket.destroy());
    if (!opts.authorised(req)) return refuse(socket, '401 Unauthorized');
    if (!hub.available) return refuse(socket, '503 Service Unavailable');
    const id = decodeURIComponent(match[1]!);
    setExists(db, id).then((found) => {
      if (socket.destroyed) return;
      if (!found) return refuse(socket, '404 Not Found');
      wss.handleUpgrade(req, socket, head, (ws) => void serve(ws, id));
    }).catch(() => { if (!socket.destroyed) refuse(socket, '502 Bad Gateway'); });
  };

  async function serve(ws: WebSocket, replayId: string): Promise<void> {
    clients.add(ws);
    let alive = true;
    ws.on('pong', () => { alive = true; });
    const ping = setInterval(() => {
      if (!alive) return ws.terminate();
      alive = false;
      ws.ping();
    }, PING_MS);
    ping.unref();
    const send = (message: unknown) => {
      if (ws.readyState !== ws.OPEN) return;
      if (ws.bufferedAmount > MAX_BUFFERED) return ws.terminate();
      ws.send(JSON.stringify(message));
    };
    const ctx: CommandContext = { services, db, hub, replayId, log: (m, msg) => (typeof m === 'string' ? app.log.warn(m) : app.log.warn(m, msg)) };
    const connection = new Connection(ctx, send, () => hub.snapshotOf(replayId));
    let stop: (() => void) | null = null;
    ws.on('message', (data, isBinary) => {
      if (isBinary) return;
      void connection.receive(data.toString());
    });
    ws.on('error', () => ws.terminate());
    ws.on('close', () => {
      clearInterval(ping);
      clients.delete(ws);
      connection.close();
      stop?.();
    });
    stop = await hub.subscribe(replayId, send);
    // The client left while the first read was going on.
    if (connection.isClosed) stop();
  }

  app.server.on('upgrade', onUpgrade);
  app.addHook('onClose', async () => {
    app.server.off('upgrade', onUpgrade);
    hub.close();
    for (const ws of clients) ws.terminate();
    wss.close();
  });
}
