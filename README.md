# Open Replay

Backend API for Open Replay: live replay and slow-motion production. See the architecture
draft in the cockpit repo (`docs/open-replay-architecture.md`).

Stack: Node 22, TypeScript, Fastify 5, zod, CouchDB (via `nano`), pnpm. It follows `open-live`.

## Run

```bash
cp .env.example .env      # set COUCHDB_PASSWORD, and STROM_URL, TAMS_GATEWAY_URL, OSC_ACCESS_TOKEN for replays
docker compose up -d couchdb
pnpm install
pnpm dev                  # http://localhost:3000, OpenAPI UI at /docs
```

`docker compose up --build` runs CouchDB and the API together, with the Studio built into the image (below). Set `COUCHDB_PORT` if 5984 is taken.

## One service (ADR-0010)

The image holds the API and the Studio, and serves both from one address: the Studio at `/`, the API at `/api/v1`. The Studio is built from
`Eyevinn/open-replay-studio` while the image is built (`--build-arg STUDIO_REF=<branch or tag>` picks the version; `main` by default). It calls
the API on its own origin, so it needs no address and no CORS. The service listens on `PORT`, 8080 in the image, which is what OSC expects.

**The environment is the list in [`.env.example`](.env.example), and nothing else.** Required: `COUCHDB_URL` (with `COUCHDB_USER` and
`COUCHDB_PASSWORD` as secrets, kept out of the address) and `STROM_URL`. The store: `TAMS_GATEWAY_URL` is the Default store and `OSC_ACCESS_TOKEN`
reads it; more stores are added in the Studio. Secrets: `COUCHDB_PASSWORD`, `STROM_AUTH_TOKEN`, `OSC_ACCESS_TOKEN`, `API_KEY`. Optional: `PORT`,
`LOG_LEVEL`, `CORS_ORIGIN`, `API_KEY`, `ENCODER_PREFERENCE`, `REPLAY_LIVE_MARGIN_MS`, and `TAMS_RETENTION_MINUTES` (development stores only).

**Auth.** Behind OSC's proxy the instance is closed to anyone without a token, so `API_KEY` is optional (the API warns at start when it is unset).
The Studio sends no key: with `API_KEY` set, the Studio gets 401 on every call. Use `API_KEY` only for a service that is not behind such a proxy and is
used without the Studio.

## API

- `GET /health`, `GET /ready` (ready checks CouchDB)
- `GET /api/v1/streams`: the recorded streams in a TAMS store (every flow with segments, its tags and extent). `?connection=<id>` names the store; without it, the Default one.
- `GET|POST /api/v1/tams-connections`, `PATCH|DELETE .../:id`, `POST .../:id/test`: the stores Open Replay can read (ADR-0009). The store in `TAMS_GATEWAY_URL` is the read-only Default connection; others are added here and read with the backend's own OSC token (nothing secret is stored). Only an HTTPS OSC gateway address is accepted, because the token is sent to it. A replay set is made on one connection (`connectionId`, none = Default) and reads that store each time; a connection that a replay uses cannot be deleted. Retention (`TAMS_RETENTION_MINUTES`) applies to the Default connection only.
- `GET|PUT|DELETE /api/v1/groups/:groupId/playback`: whether the group's replay runs on Strom, start it (body: `name`, `srtUri`, `members`), stop it. The program goes out over SRT to `srtUri` and as WHEP video for the browser (`programPath` in the status). A flow started before the program WHEP existed is reported `outdated`.
- `PUT /api/v1/groups/:groupId/playback/preview` (body `{source}`) puts a source in preview, including the one on air (the preview mixer can show any source); `POST .../playback/take` cuts the preview to program. Status lists the program's WHEP path, each source with its own WHEP video, one preview video that follows whatever is in preview (a second, preview-only mixer inside the replay flow, so changing the preview opens no new connection), and which source is on air and in preview.
- `/api/v1/strom/*`: Strom for the browser (REST, the replay WebSocket, WHEP video), with the Strom key added here.
- `/api/v1/replays`: `GET` list, `POST`, `GET|PATCH|DELETE /:id`. Auth with `X-API-Key` or `Authorization: Bearer`. The earlier single-angle form; `clips` below replaces it.
- The library, each with `GET` list (filter by `groupId`; clips also by `streamId`), `POST`, `GET|PATCH|DELETE /:id`:
  - `/api/v1/marks`: a moment on a group's axis (`t`, nanoseconds as a decimal string), with an optional `name` (trimmed, at most 80 characters; an empty string in a PATCH clears it).
  - `/api/v1/clips`: a range on the group's axis (`inT`, `outT`) with a default camera (`streamId`), a `number` the server gives (per group, never reused) and a list of `tags`. A clip has no speed: a single clip is played at the `speed` the caller sends (default 1), and a playlist entry keeps its own. Strom applies each camera's sync offset itself, so a clip carries none.
  - `GET|POST /api/v1/groups/:groupId/tags`, `PATCH|DELETE .../tags/:name`: a group's tag list with the number of clips for each (a tag can have none). Rename and delete act on every clip of the group; renaming to a name that exists is `409`.
  - Records saved in the first shape (clip `speed`, `starred`, `tag`; mark `tag`, and a mark `name` that is not valid) are migrated at start.
  - `/api/v1/playlists`: belongs to a group (`groupId`, required, fixed), has `autoPlay` (default false) and an ordered `items` list of entries `{ clipId, streamId?, speed, audioTracks }`: `streamId` is the camera to play from (the clip's own when left out), `speed` is the entry's own (`0 < speed <= 1`, default 1), `audioTracks` is four on/off switches (default `[true, true, false, false]`; stored only, the replay flow has no audio yet). Every clip must exist. `POST /api/v1/playlists/:id/copy` with `{ name }` saves a copy in the same group. Deleting a clip removes it from the playlists that held it.
  - A playlist also has an `endAction`: `freeze` (default, hold the last frame), `loop` or `live`.
  - A `PATCH` may carry the `rev` it was read at; if the document has changed since, the answer is `409` instead of a silent overwrite.

- `PUT|GET|DELETE /api/v1/groups/:groupId/playback/playlist` (`?player=a|b`, body `{playlistId, secondsAfter?}`; `secondsAfter`, 0 to 10 s, default 0, is added to the last entry's out): play a playlist on a clip player of the group's replay flow, read its progress, stop it. The runner keeps two items queued ahead on Strom and follows its `item_started` and `ended` events, reading the state to catch one that is lost. Replay flows have two clip players (A and B, mixer inputs after the cameras; a replay has at most 14 cameras). The player is put in preview, so Take sends it to air. A replay started before clip players existed answers `409`: start it again. Strom reports `source_switch` and `cue_next` in the replay API's `features` when it can; without them these routes answer `409` and say which is missing. It is built and tested against a mock of Strom's planned clip queue (`src/__tests__/mock-strom.ts`), written from the Strom author's description and not from Strom's code (ADR-0002 in the dev team repo). Runners live in memory.
- Before it cues anything, `PUT .../playback/playlist` and `PUT .../playback/clip` check each playable item against TAMS: the stream (the item's own `streamId`, else the clip's, else the one in the clip body) must exist, have segments, and hold the clip's own `inT` to `outT` (`secondsAfter` is not counted). Otherwise the answer is `409` naming the clip, the stream's label when it can be read, and what is wrong, and nothing is sent to Strom. A `404` or an empty segment list from TAMS counts as "gone"; any other failure (token, network, `5xx`) skips the check and the route goes on. Each distinct stream is read once per request. While the token service fails the check waits through the client's retries (a few seconds) before it skips.
- Playing a playlist in more detail (all take `?player=a|b`, default a):
  - `PUT .../playback/playlist` also takes `startIndex`: an integer from 0 (default 0) into the playlist's stored entries. A negative, non-integer or too large value (not below the number of entries) answers `400` and nothing is sent to Strom. If the entry there points at a clip that is gone, the run starts at the next playable entry and lists the clip in `skipped`.
  - The playlist's `autoPlay` decides how it plays. On: the runner queues ahead, as above. Off: it cues one entry at a time with `end_action: freeze`, queues nothing, and when the entry reaches its Out (Strom's `ended` event, or its state if the event is missed) the run is `held` on that entry's `index`.
  - `POST .../playback/playlist/next`: only while `held`. Cues the next entry and plays it at that entry's speed. After the last entry it applies the playlist's `endAction`: `freeze` finishes, `loop` goes back to entry 0 (counting a `round`), `live` sends Strom `live` and finishes. `409` when the run is not `held`. `secondsAfter` applies only after the last entry.
  - `POST .../playback/playlist/pause`: Strom `pause`, which keeps the cue, the queue and the position. The run is `paused`. `409` unless `running`.
  - `POST .../playback/playlist/resume`: Strom `play` at the current entry's speed. `409` unless `paused`.
  - `DELETE` stops from any active state (`running`, `paused`, `held`) with `clear_queue`, `uncue`, `pause`.
  - `GET` returns `state`: `running`, `paused`, `held`, `finished`, `stopped` or `failed`. `running` is true in `running`, `paused` and `held` and false after the others. It also returns `autoPlay` and `playhead`: `{entryElapsedMs, entryRemainingMs, playlistRemainingMs}` in whole, non-negative milliseconds at the entry's own speed, or `null` when Strom's state has no cursor yet (or the run is stopped or failed). It is read from Strom's state at the time of the `GET` (`motion.cursor.at.t`, `motion.cue.in.t`, `motion.cue.out.t`), never from timers. While `held` the entry's remaining time is 0. `playlistRemainingMs` is the entry's remaining time plus `(out - in) / speed` of each later entry; `secondsAfter` is already in the last entry's out, so it is counted once.
  - Not yet verified on a real Strom: that `cue` then `play` on a player held at its Out starts the next entry at once (`next` relies on it). The mock covers it.
- `PUT|DELETE /api/v1/groups/:groupId/playback/clip` (`?player=a|b`, default b; body `{clipId, streamId?, speed?, secondsAfter?, play?, preview?}`) cues one clip: `speed` is the fader's (default 1) and `secondsAfter` (0 to 10 s, default 0) is added to the clip's out.

A replay is an in/out range on one angle, as TAI nanoseconds (decimal strings), plus a speed.
The database and a `type`/`createdAt` index are created on startup.

## Keys stay here

The OSC access token (`OSC_ACCESS_TOKEN`) and the Strom key (`STROM_AUTH_TOKEN`) are set on this service only. The Studio
is a browser app and never holds them: it calls this API, which reads the store, drives Strom and proxies the
operator screen's WebSocket and video. Without `TAMS_GATEWAY_URL` and `OSC_ACCESS_TOKEN` the store routes answer 503;
without `STROM_URL` the playback routes do.

Going live: a new replay group starts paused at the first recorded segment (Strom 0.8.4 and later), so after starting a replay the backend waits for the group's live edge and sends Strom's `live` command itself, `REPLAY_LIVE_MARGIN_MS` behind the edge when that is set; when it is not (the default), `live` carries no margin and Strom keeps or computes its own, which follows the segment length (ADR-0008). A group that is already playing is left alone. No browser has to be attached. The playback status reports the margin (`liveMarginMs`, null when none is set), and the studio uses that value for its own `live` commands, so it is set in one place.

Keeping a development store small: set `TAMS_RETENTION_MINUTES` (5 or more) and the backend asks the gateway, at start and then every minute, to delete the segments of every flow that end before that many minutes ago. It is off when unset. It removes footage that marks, clips and playlists point at, so use it only on a store you can lose. The gateway deletes in the background and frees the objects.

Encoders: replay flows ask Strom for `auto` (hardware first, then software). Set `ENCODER_PREFERENCE` to `hardware` or `software` to force one.

## Test

```bash
pnpm typecheck && pnpm test
```
