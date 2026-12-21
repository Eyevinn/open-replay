# Open Replay

Live replay and slow-motion production. This repository holds the whole product (ADR-0011): the **API** (the repository root) and the **Studio**,
the browser UI (`studio/`, [its README](studio/README.md)). They are built, tested and released together, as one service.

Stack: Node 22, TypeScript, pnpm (a workspace of the two). The API is Fastify 5, zod and CouchDB (via `nano`) and follows `open-live`; the Studio is React and Vite.

| Where | What |
|---|---|
| `src/` | The API: routes, the Strom and TAMS clients, the replay flow, the library |
| `studio/` | The Studio: the replay page and the screens around it |
| `Dockerfile` | One image holding both (below) |
| `.github/workflows/ci.yml` | The gate, one job for each part |

## Run

```bash
cp .env.example .env      # set COUCHDB_PASSWORD, and STROM_URL, TAMS_GATEWAY_URL, OSC_ACCESS_TOKEN for replays
docker compose up -d couchdb
pnpm install              # both packages
pnpm dev                  # the API: http://localhost:3000, OpenAPI UI at /docs
pnpm studio:dev           # the Studio: http://localhost:5174 (talks to the API on port 3100: see studio/.env.example)
```

**The gate** is `pnpm gate`: the API's `pnpm typecheck && pnpm test`, then the Studio's `pnpm studio:typecheck && pnpm studio:build && pnpm studio:test`.
CI runs the two parts as separate jobs on every pull request.

`docker compose up --build` runs CouchDB and the API together, with the Studio built into the image (below). Set `COUCHDB_PORT` if 5984 is taken.

## Configuration

The environment is this list, and nothing else (ADR-0010). [`.env.example`](.env.example) has the same list with comments. A secret belongs in a secret
store, never in the repo, a ticket or a chat.

| Variable | Needed | Secret | Default | What it does |
|---|---|---|---|---|
| `COUCHDB_URL` | required | no | | The CouchDB the library lives in, without credentials: `http://couch:5984` |
| `COUCHDB_USER`, `COUCHDB_PASSWORD` | with a password-protected CouchDB | **yes** | | Put into the address above. Set both or neither. An address that already has `user:password@` also works |
| `COUCHDB_NAME` | optional | no | `open-replay` | The database |
| `STROM_URL` | required to run replays | no | | The Strom that runs them. Without it the replay routes answer 503 |
| `STROM_AUTH_TOKEN` | if Strom needs a key | **yes** | | Sent to Strom as a Bearer token. The browser reaches Strom only through `/api/v1/strom`, which adds it |
| `TAMS_GATEWAY_URL` | optional | no | | The **Default** TAMS store (ADR-0009). More are added in the Studio, under Settings. Without any store the store routes answer 503 |
| `OSC_ACCESS_TOKEN` | to read an OSC store | **yes** | | Exchanged for the gateway's short-lived token, and handed to Strom for each replay flow. Never sent to a host that is not an OSC gateway |
| `PORT` | optional | no | `3000`; `8080` in the image | |
| `LOG_LEVEL` | optional | no | `info` | |
| `CORS_ORIGIN` | optional | no | | Only for a Studio served from another address than this API (local development). Not needed when the API serves the Studio |
| `API_KEY` | optional | **yes** | | Shared secret for `/api/v1` and `/metrics` (Bearer or `X-API-Key`). See Auth below |
| `GPU_POOL` | optional | no | off | The GPU pool replays run on (`osc-gpu-usage/v1`). GPU metering is off unless this is set: `/api/v1/usage/gpu` and `/metrics` then report zero |
| `GPU_CLASS` | optional | no | `shared` | The GPU class reported with the usage. Only read when `GPU_POOL` is set |
| `STORAGE_CONNECTION_KEY` | optional | **yes** | generated | 32 bytes as base64 or hex (`openssl rand -base64 32`) that encrypts the secret keys of storage connections. When it is set it always wins. When it is not, the backend generates a key on first use and keeps it in its CouchDB (see Stored secrets below). A value that is not a key stops the start |
| `TRUSTED_STORAGE_HOSTS` | optional | no | none | Comma-separated IP addresses and CIDR ranges (`10.0.0.0/8,127.0.0.1`) that a storage connection may point at although they are private, loopback or link-local. Without it such an endpoint, `localhost` and the cloud metadata names are refused. `TAMS_ALLOW_LOCAL` is for TAMS connections only |
| `ENCODER_PREFERENCE` | optional | no | `auto` | `auto` (hardware first, then software), `hardware` or `software` |
| `REPLAY_LIVE_MARGIN_MS` | optional | no | `2000` | How far behind the live edge a replay plays, in ms (0 to 10000). `auto` sends none, so Strom keeps or computes its own: the live edge's step plus 400 ms, 800 to 3000 ms (ADR-0008) |

On OSC's private "My Apps" route, OSC sets `PORT` and `APP_URL` itself; do not set them there.

**The Studio adds nothing to this list.** In production it is served by the API and calls its own address. Its one setting, `OPEN_REPLAY_API_URL`, is for
local development only (`studio/.env.example`): `pnpm studio:dev` talks to the API on port 3100 without it. It is read when the Studio is built or started, so
it does not belong in a deployment's environment.

**Auth.** `API_KEY`, when set, guards `/api/v1` and `/metrics`. Behind OSC's proxy the instance is closed to anyone without a token, so `API_KEY` is optional, and the API warns at start when it is unset.
The Studio sends no key: with `API_KEY` set, the Studio gets 401 on every call. Use `API_KEY` only for a service that is not behind such a proxy and is
used without the Studio.

## One service (ADR-0010)

The image holds the API and the Studio and serves both from one address: the Studio at `/` (which redirects to `/index.html`), the API at `/api/v1`. The [Dockerfile](Dockerfile)
builds the Studio from `studio/` in this repository and puts it in `public/`; the API serves that folder when it exists. The Studio calls its own origin, so it
needs no address and no CORS. To try the same locally without Docker, `pnpm build:studio` builds the Studio and copies it to `public/`, then `pnpm dev`.

```bash
docker build -t open-replay .
docker run -p 8080:8080 -e COUCHDB_URL=... -e COUCHDB_USER=... -e COUCHDB_PASSWORD=... -e STROM_URL=... open-replay
```

The image always holds the Studio that belongs to the API in the same commit.

## Deploy on OSC

**Status: nothing is deployed or submitted yet.** What follows is what OSC's own tool documentation says (read 2026-12-01), plus what we have to do for it.
The API and the Studio are one repository and one image (ADR-0011), so there is **one thing to deploy and one repository to submit**; the earlier
separate Studio repository is not part of it. There are two routes:

1. **A catalog service, like Open Live (the route to aim for).** The repository is submitted to OSC's public catalog together with its environment
   variables (a name and whether each is mandatory), reviewed, and then anyone in a workspace can create an instance from it, filling in the
   variables. Open Live runs this way: its instance runs the image `ghcr.io/eyevinn-osaas/open-live`. For us the variables are the table above: mark `COUCHDB_URL` and
   `STROM_URL` mandatory, and the rest optional. The repository is public. How the image gets built and published for the catalog is not in the tool
   documentation I read, so ask OSC before relying on the Dockerfile here.
2. **A private "My App".** OSC clones the repository, runs `npm install`, `npm run build` and `npm start` from the repository root, as `NODE_ENV=production`,
   and expects the app on `PORT` (8080). This is why the API stays at the repository root and the Studio sits in `studio/` (OSC builds from one root `package.json`;
   a subfolder app needs `subPath`, which has a known problem loading a parameter store). Whether `npm install` copes with this repository's pnpm workspace
   is not tested. Secrets go in a parameter store that the app is bound to. This route does **not** use our Dockerfile, and `npm run build` builds only the API: the Studio is not in the app unless the build also runs
   `build:studio` (which needs pnpm, and is not wired in). It suits a single person's test instance, not the service.

Either way, create the first instance with: a CouchDB (OSC has one as a service), `STROM_URL` (the shared Strom), `OSC_ACCESS_TOKEN` (a secret), and
`TAMS_GATEWAY_URL` for the first store. Then add other stores in the Studio. Leave `API_KEY` unset.

## API

- `GET /health`, `GET /ready` (ready checks CouchDB)
- `GET /api/v1/reauth`: renews the platform's service token (for `eyevinn-open-replay`) and sets it as the HttpOnly cookie `eyevinn-open-replay.prod.sat` (2 h); answers `{ renewed: true }`, or `{ renewed: false }` without `OSC_ACCESS_TOKEN`, or `502` when the token service fails. The Studio calls it every 45 minutes and when its tab becomes visible. Takes `API_KEY` when it is set.
- `GET /api/v1/streams`: the recorded streams in a TAMS store (every flow with segments, its tags and extent). `?connection=<id>` names the store; without it, the Default one.
- `GET|POST /api/v1/tams-connections`, `PATCH|DELETE .../:id`, `POST .../:id/test`: the stores Open Replay can read (ADR-0009). The store in `TAMS_GATEWAY_URL` is the read-only Default connection; others are added here and read with the backend's own OSC token (nothing secret is stored). Only an HTTPS OSC gateway address is accepted, because the token is sent to it. A replay set is made on one connection (`connectionId`, none = Default) and reads that store each time; a connection that a replay uses cannot be deleted.
- `GET|POST /api/v1/storage-connections`, `GET|PATCH|DELETE .../:id`, `POST .../:id/test`: the S3-compatible buckets Open Replay can write to (name, endpoint, SSL on or off, region, access key, secret key, default bucket, optional prefix). The secret key is accepted on create and edit and is never returned: a reply says only `secretKeySet`, and a PATCH without `secretKey` keeps the stored one. `test` writes a small object under the prefix and deletes it, and answers a readable message for a wrong secret key, a missing bucket (`NoSuchBucket`) or an endpoint that does not answer. See Stored secrets.
- `GET|POST /api/v1/replay-sets`, `GET|PATCH|DELETE .../:id`, `POST .../:id/resolve`, `PUT .../:id/playback`: replay sets (ADR-0006), how a replay finds its cameras. A set has a `selector` (one to four `key=value` tags, or one to fourteen flow ids), edits by camera key (`cameras`) and an optional `outputUri` (an SRT address of at most 500 characters, for example `srt://receiver.example.net:5031`) that is kept with the set and left out when not set. `PATCH` can rename, change `cameras`, change the `selector` (used the next time the set is resolved or started; a running replay keeps its cameras) and set `outputUri` (`null` removes it). `PUT .../playback` takes `srtUri` as before and does **not** use the stored `outputUri`: without a body the replay has no SRT output, so a caller sends the stored address itself.
- `GET|PUT|DELETE /api/v1/groups/:groupId/playback`: whether the group's replay runs on Strom, start it (body: `name`, `srtUri`, `members`), stop it. The program goes out over SRT to `srtUri` and as WHEP video for the browser (`programPath` in the status). A flow started before the program WHEP existed is reported `outdated`.
- A replay is ONE Strom flow with two groups, `a` (replay group `<id>`) and `b` (`<id>-prv`), and ONE switcher `sw` (`builtin.strip_switcher` with `buses: 2` and `strip_sets: 2`) (ADR-0019). Its inputs are the cameras of a, the cameras of b, the clip player of a, the clip player of b (N cameras: a is `i`, b is `N+i`, clips `2N` and `2N+1`). `sw` has a program output (WHEP and the SRT output), a preview output (WHEP) and one strip. PGM and PRV are roles: `onAir` (`a` or `b`, on the replay set) says which group is PGM; it is the group that owns the input now on `program`. Every route below takes the PGM screen's id (`<id>`) or the PRV screen's (`<id>-prv`) and works on the group that holds that role now: the PGM screen cuts `sw`'s `program`, the PRV screen its `preview`, with the group's offset. `POST /api/v1/replay-sets/:id/take` swaps `program` and `preview` in ONE call and flips the roles; nothing is re-cued; every call to Strom there has a 10 s timeout (502 when it runs out). `PUT /api/v1/replay-sets/:id/strip` (body `{screen: 'pgm'|'prv'}`) moves the one strip (`strip_set`) to the group that holds that screen's role: the Studio calls it when the viewed screen changes and after a Take. `PUT .../playback/program` (body `{source}`) cuts a source to the screen's bus. `POST .../playback/command` (body: Strom's replay command as it is, `cmd` one of `play`, `pause`, `live`, `seek`, `jog`, `cue` with `in` and `out`, `uncue`; any other `cmd` is `400`) sends a transport command to the player on that screen's bus now: the clip player's Strom group (`<id>-a`/`<id>-prv-a`) when the bus holds the clip input, otherwise the cameras' group (`<id>`/`<id>-prv`). It runs in the replay's queue with a Take and a strip move, reading the roles there, so a Take in between cannot misroute it, and it can wait behind one (10 s at most, ADR-0019). Answers: Strom's state; `503` without Strom; `404` when the group has no replay running; `409` for a replay of the old layout or when Strom refuses (for example `conflict` before the group has media); `502` when Strom cannot be reached. To cue a clip by id use `PUT .../playback/clip`. The strip shows the N cameras of the viewed group side by side in 1 or 2 rows (up to 10 cameras); a clip player is on the program or preview only. Status (per screen) lists the program or preview WHEP path (fixed), the strip's WHEP path (one for both) with each camera's rectangle in it (`strip`), `side`, `onAir` and the clip player. Cutting to the clip player makes the cameras follow its playhead (Strom's `follow`), cutting to a camera lets them go. This needs a Strom with the two-bus strip switcher (`buses`, `preview`, `strip_sets`, one PATCH for several properties) and `follow` (branch `strom-strip`, not in a release yet); a replay started on an earlier layout is reported `outdated`: restart it. Starting a replay first reads Strom's `builtin.strip_switcher` definition (`GET /api/blocks/builtin.strip_switcher`) and checks that it lists `buses`, `strip_sets` and `audio`; on a Strom that lacks any of them the start answers `409` with a message that names what is missing, and nothing is created or removed (`502` when the definition cannot be read). The Studio shows that message on the Replay screen. When Strom refuses to start the new flow, the start answers `502` with Strom's own reason (its `error` and `details`, each cut to 200 characters; the status code alone when the answer has neither), the new flow is removed, and the Studio shows that text.
- `GET /api/v1/usage/gpu[?since=<ISO-8601>]` and `GET /metrics`: GPU usage in the OSC standard `osc-gpu-usage/v1`. Metering is on only when `GPU_POOL` is set; off, the first answers `hours: []` (without reading the store) and the second only its `# HELP`/`# TYPE` lines. The first lists closed UTC-hour buckets (`hour + 1h <= settledThrough`, the start of the current hour; never the current hour), after `since` (strictly) when given, as `tenantId: "unattributed"`; `400` on a malformed `since`, `503` when the store cannot be read. `/metrics` is Prometheus text with `osc_gpu_seconds_total` and `osc_gpu_active`, for dashboards, not billing; it also answers `503` when the store cannot be read. Both take `API_KEY` when it is set. The buckets are written by the meter (below).
- **GPU metering** (on only with `GPU_POOL`). The billable unit is the replay set: one resource per set, its id, and the wall-clock time its one replay flow is playing. **Every playing replay flow is metered, whatever its encoder**: this service cannot see whether Strom chose a hardware encoder. The meter looks at Strom's flow list every 15 s (a constant, not a setting), finds a set's flow by its group `studio-<id>` (not the `-prv` group) and counts the flows that are `playing`. It writes whole seconds, rounded down, into one `gpu-hour` document per UTC hour and set, kept apart from the set so a set deleted while it runs keeps its usage. A stop through `DELETE /api/v1/groups/:groupId/playback`, a start that replaces a running replay and a failed start settle the final seconds at that moment; a flow stopped or removed any other way (the Strom proxy, a Strom restart) stays counted up to the last time it was seen playing. The running state is kept in CouchDB (`gpu-meter-state`), so a restart of this service continues a flow that still plays under the same id with no gap and no double count, and time before metering was first enabled is never counted. `/api/v1/usage/gpu` lists closed hours (`settledThrough` is the top of the current UTC hour); the meter also looks a moment after each top of the hour, so the last seconds before an hour closes are written within moments of the boundary. `osc_gpu_seconds_total` is the stored buckets plus the seconds of the current hour not yet written; `osc_gpu_active` is the number of sets playing now. `tenantId` is always `unattributed`, and no retention is applied: buckets are kept. **Not built:** the platform-default rule of Open Live's ADR-005 Amendment 2 (metering on the platform's shared Strom with no `GPU_POOL`): without `GPU_POOL` nothing is metered or billed.
- `/api/v1/strom/*`: Strom for the browser (REST, the replay WebSocket, WHEP video), with the Strom key added here.
- `/api/v1/replays`: `GET` list, `POST`, `GET|PATCH|DELETE /:id`. Auth with `X-API-Key` or `Authorization: Bearer`. The earlier single-angle form; `clips` below replaces it.
- The library, each with `GET` list (filter by `groupId`; clips also by `streamId`), `POST`, `GET|PATCH|DELETE /:id`:
  - `/api/v1/marks`: a moment on a group's axis (`t`, nanoseconds as a decimal string), with an optional `name` (trimmed, at most 80 characters; an empty string in a PATCH clears it).
  - `/api/v1/clips`: a range on the group's axis (`inT`, `outT`) with a default camera (`streamId`), a `number` the server gives (per group, never reused) and a list of `tags`. A clip has no speed: a single clip is played at the `speed` the caller sends (default 1), and a playlist entry keeps its own. Strom applies each camera's sync offset itself, so a clip carries none.
  - Clip thumbnails (ADR-0024): `GET /api/v1/clips/:id/thumbnail[?streamId=<camera>]` answers the clip's JPEG for a camera (default: the clip's own), with an `ETag` made from the In and the camera (`If-None-Match` gets `304`) and `Cache-Control: private, no-cache`; `404` when there is none. It is behind the same optional key as every other `/api/v1` route, and the Studio sends no key, so an `<img>` on the same origin works. The server makes the image: when a clip is created, when its In or camera changes (the old image is removed in the same save), when a playlist entry with its own `streamId` is saved, and when a clip list or a playlist list that shows a clip with no image is read. A queue asks Strom's `GET /api/flows/{flow}/replay-still/{camera}?t=<inT>` (the replay flow of the clip's group; the camera must be a TAMS flow id) **one request at a time** and keeps the bytes as the attachment `thumb-<streamId>` of the clip's CouchDB document (no new library: `nano`), with a marker on the clip, `thumbs: { <streamId>: { inT, state: "image" | "nofootage" } }`, read-only (a client cannot set it). The marker is checked against the clip's current In and camera when the image is stored, so an image is never stored for an In that has moved on; the document is read again and the save retried on a `409`. The Strom answer is chosen by its `error` code, not its status: `gap`, `out_of_range`, `gone` and `unknown_source` mark the clip `nofootage` for that In and camera and it is not asked again until the In or camera changes; `busy` (429), `not_running`, `no_tams_source` and an unknown flow (a `404` `Flow not found`), or no running replay flow, are retried after a short wait (2 s for `busy`, 15 s otherwise, up to an hour); `invalid` (400), `unsupported`, `decode_failed`, `store_error`, a timeout or a network error are retried after 60 s, eight times by the timer, then only when a list is read again. Nothing retries in a tight loop. Without Strom nothing is asked and the clip has no image (the Studio keeps the placeholder). Deleting a clip deletes its images with the document. Any writer of a clip document must read it with `get` (not `find`) so the `_attachments` stubs go back with the write.
  - Imported streams: a stream Open Replay imported into a group's store (a file made into a clip) carries the flow tag `openreplay_imported=true`. It is not a camera: `GET /api/v1/streams` and a replay set's cameras (by tag or by flow id) leave it out, and a flow id of one in a set's fixed list is reported as a problem. Otherwise the store is read-only to Open Replay; the one exception is deleting a clip: when no other clip, of any group, has the same `streamId` and the stream carries that tag, the stream's flow and its member flows are deleted from the group's store. A flow without the tag is never deleted, and a store that cannot be reached is logged and does not fail the clip delete.
  - `GET|POST /api/v1/groups/:groupId/tags`, `PATCH|DELETE .../tags/:name`: a group's tag list with the number of clips for each (a tag can have none). Rename and delete act on every clip of the group; renaming to a name that exists is `409`.
  - Records saved in the first shape (clip `speed`, `starred`, `tag`; mark `tag`, and a mark `name` that is not valid) are migrated at start.
  - `/api/v1/playlists`: belongs to a group (`groupId`, required, fixed), has `autoPlay` (default false) and an ordered `items` list of entries `{ clipId, streamId?, speed, audioChannels? }`: `streamId` is the camera to play from (the clip's own when left out), `speed` is the entry's own (`0 < speed <= 1`, default 1), `audioChannels` is the list of the camera's audio channels the entry plays (ADR-0022): 0-based indices, no repeats, at most 8, and an empty list is silent. The server fills it in on save for an entry that has none: all of its camera's channels (read from the multi flow in TAMS), or an empty list when the entry's `audio` is `false` or its clip has audio off; if the camera cannot be read the field stays absent and the save still succeeds. An entry saved before it has no list and reads `audio: false` as silent and anything else as all channels (`audio` is no longer written on entries). A clip has the same optional `audioChannels` (same rules) for when it is played on its own, and an entry added from a clip starts from a copy of the clip's list; the entry's list is its own from then on, and changing one never changes the other. A clip with no `audioChannels` (saved before) reads its `audio` on/off: off is silent, on plays all of the camera's channels. The runner sends an entry's channels with the `audio` command as the entry starts (`audio_tracks`, dropping indices the camera no longer has when its channels can be read), and the export does the same; a clip played on its own sends its `audioChannels` the same way (a clip with no list sends its on/off and no list). A Strom that does not know `audio_tracks` refuses the list, and Open Replay then sends the entry's on/off alone: an empty list is silent and any other list plays the first track (the refusal and the fallback are logged as warnings). `GET /api/v1/streams` returns each camera's `channels` (`{ index, label }`, from the multi flow's audio members in order; the label is the member's role) beside `hasAudio`. Every clip must exist. `POST /api/v1/playlists/:id/copy` with `{ name }` saves a copy in the same group. Deleting a clip removes it from the playlists that held it.
  - A playlist also has an `endAction`: `freeze` (default, hold the last frame), `loop` or `live`.
  - A `PATCH` may carry the `rev` it was read at; if the document has changed since, the answer is `409` instead of a silent overwrite.

- `PUT|GET|DELETE /api/v1/groups/:groupId/playback/playlist` (`?player=a`, the flow's one clip player; body `{playlistId, secondsAfter?}`; `secondsAfter`, 0 to 10 s, default 0, is added to the last entry's out): play a playlist on a clip player of the group's replay flow, read its progress, stop it. The runner keeps two items queued ahead on Strom and follows its `item_started` and `ended` events, reading the state to catch one that is lost. Replay flows have two clip players (A and B, mixer inputs after the cameras; a replay has at most 14 cameras). The player is cut to the flow's program. A replay started before clip players existed answers `409`: start it again. Strom reports `source_switch` and `cue_next` in the replay API's `features` when it can; without them these routes answer `409` and say which is missing. It is built and tested against a mock of Strom's planned clip queue (`src/__tests__/mock-strom.ts`), written from the Strom author's description and not from Strom's code (ADR-0002 in the dev team repo). Runners live in memory.
- `POST /api/v1/clips/:id/export` (#183): export one clip as an MP4 into the same queue. It answers `202` with the same job shape, `{ jobId, kind: "clip", clipId, camera?, name, clips: 1, state, progress, totalMs }` (`camera` is the camera's label when it can be read; a playlist job has `kind: "playlist"` and `playlistId`, and never `clipId`). The clip plays from its own camera, In to Out, at its saved speed, with its `audioChannels` (a clip with none reads its `audio` flag: off is silent, else all channels), and a clip that a tag filter hides in the Studio exports all the same. The file is named after the clip. Refusals are the playlist's: more than 10 minutes of playing time `422`, 20 jobs in the list `409`, no Strom or TAMS `503`, and `404` for a clip that is gone. It waits its turn behind a running export like any job.
- `POST /api/v1/playlists/:id/export`, `GET /api/v1/exports`, `GET /api/v1/exports/:jobId`, `DELETE /api/v1/exports/:jobId`, `GET /api/v1/exports/:jobId/file` (#141): export a playlist as an MP4. The POST starts a job (`202`, `{ jobId, kind: "playlist", playlistId, name, clips, state, progress, totalMs }`; `clips` is the number of enabled entries) that plays the enabled entries, each cut at its In and Out, at its own speed and with its Audio setting, in real time in a Strom flow of its own (a media player, H.264 and AAC encoders and Strom's Recorder block writing one MP4), then takes the flow down. One job runs at a time (it is one Strom flow); a job started meanwhile waits its turn (`state` `waiting`) and the jobs run in the order they came in (#192). `GET /exports` lists the jobs, oldest first, so the Studio can rebuild its queue after a reload; `DELETE /exports/:jobId` cancels a waiting job (it never runs), stops a running one (its flow is taken down, its file removed and the next job starts) or drops a finished or failed one (its file is deleted), `204`. `state` is `waiting`, `starting`, `running`, `finished` or `failed` (with `error`); `progress` is 0 to 1 (elapsed real time over the playing time). The file route streams the finished file from Strom's media folder as `<playlist name>.mp4` and answers `410` ("That export has expired. Export again.") once the file is gone. The file is deleted when its download ends in full (an aborted download keeps it), and otherwise 15 minutes after the export finished, after which the job reads `failed` with that same expired message (a job is listed until it is removed); the `open-replay-exports` folder in Strom's media folder is emptied when the API starts, and before each export it is emptied of the folders of jobs the API no longer tracks (ADR-0023). Cleanup failures are logged and never fail an export. Strom reports no free disk space, so there is no disk check; the 10-minute cap is the only guard. Refused: more than 10 minutes of playing time (`422`), 20 jobs already in the list (`409`), nothing enabled (`409`). No new setting. Jobs live in memory.
- Export to a bucket (#232): `POST /api/v1/playlists/:id/export` and `POST /api/v1/clips/:id/export` take an optional JSON body `{ "destination": "<storage connection id>" }`. Left out (no body) or `"local"` is local disk, exactly as above: the browser downloads the file. A storage connection id (see storage connections) makes the job upload the finished file to that bucket instead; an id that does not exist is `422`. The job reports `destination` (`local` or the connection id) and, for a bucket, `connectionName`, `bucket` and `key`, and has one more state, `uploading`, between rendering and `finished`. The key is the connection's prefix, the file name and a short unique suffix (`<prefix>/<name>-<8 hex>.mp4`), so a second export of the same name never overwrites the first. The file is streamed from Strom into a multipart upload, one part of 16 MiB at a time (no AWS SDK; the upload is aborted when it fails), and is deleted from Strom once the upload is whole. A failed upload ends `failed` with a readable `error` (a refused key, a missing bucket, an endpoint that does not answer), keeps the file in Strom for the same 15 minutes as a finished local export and reports `retryable: true`; `POST /api/v1/exports/:jobId/retry` (`202`) uploads it again, with a new key, without rendering again (`409` when the job is not a failed upload with its file still there, such as a local export or one whose file has expired). `GET /exports/:jobId/file` answers `409` for a bucket export, which has no download. Jobs are in memory.
- Before it cues anything, `PUT .../playback/playlist` and `PUT .../playback/clip` check each playable item against TAMS: the stream (the item's own `streamId`, else the clip's, else the one in the clip body) must exist, have segments, and hold the clip's own `inT` to `outT` (`secondsAfter` is not counted). Otherwise the answer is `409` naming the clip, the stream's label when it can be read, and what is wrong, and nothing is sent to Strom. A `404` or an empty segment list from TAMS counts as "gone"; any other failure (token, network, `5xx`) skips the check and the route goes on. Each distinct stream is read once per request. While the token service fails the check waits through the client's retries (a few seconds) before it skips.
- Playing a playlist in more detail (all take `?player=a`, the default):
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

### The replay's shared state over one WebSocket (ADR-0025)

`GET /api/v1/replay-sets/:id/ws` (a WebSocket upgrade) is one socket per replay set. The server holds the state of the running replay and pushes it, so the Studio, a Stream Deck panel and a script agree at once. It is under `/api/v1`, so it takes `API_KEY` like the rest (`Authorization: Bearer` or `X-API-Key` on the upgrade; a browser cannot set a header on a WebSocket, which is also true of the Strom proxy socket and is open for hosted instances). An unknown replay set is `404`, a wrong key `401`, no `STROM_URL` `503`, all as the answer to the upgrade. Text frames, JSON, one message each.

**From the server.** Every message has a `seq` that goes up by one with each message of the replay set.

- `{"type":"snapshot","seq":12,"state":{...}}` is sent first, and again after any reconnect to Strom (and when the client sends `resync`). It is the whole state.
- `{"type":"change","seq":13,"changes":[{"path":"screens.pgm.input","value":1}]}` carries the leaves that changed: a dotted `path` and its new `value` (a `null` is a value). A client sets each path in its copy. When a `change` has a `seq` other than the last one plus one, a message was missed: send `{"cmd":"resync"}` and carry on from the `snapshot` that comes back.

The state:

```json
{
  "running": true,
  "flowId": "…",
  "onAir": "a",
  "activeScreen": "prv",
  "stripSet": 0,
  "screens": {
    "pgm": { "side": "a", "input": 0, "mode": { "state": "live", "speed": 1, "behindLiveMs": 1500 } },
    "prv": { "side": "b", "input": 0, "mode": { "state": "paused", "speed": 0, "behindLiveMs": 8200 } }
  },
  "playlist": { "playlistId": "…", "state": "running", "entryId": "…", "index": 0, "total": 3 }
}
```

- `input` is the camera on the screen's bus, group-local (the same number as `mixer.program` of `GET /groups/:id/playback`; the group's clip player is the number after the last camera); `side` is the group that holds the screen's role now (a Take moves it). `onAir` is PGM's group.
- `mode.state` is `live`, `playing` or `paused` (null while the group has no media or the link to Strom is down), from the group's replay socket on Strom. A change of `state` or `speed` is pushed at once; `behindLiveMs` changes at most once a second. The playhead, ranges and audio levels are not here: they stay on Strom's replay socket (`/api/v1/strom/api/replay/...`).
- `activeScreen` (`pgm` or `prv`) is one per replay set, last writer wins, kept in memory (`prv` after a restart of this service). Set it with the `active_screen` command or `PUT /api/v1/replay-sets/:id/active-screen` (body `{"screen":"pgm"|"prv"}`, same answer and errors as `PUT .../strip`, which it also does: it moves the strip to the group that holds the screen's role, and is not set when that fails).
- `playlist` is the active playlist run on one of the replay's clip players, or null.
- `running` is false when there is no replay flow, or while the service has lost its link to Strom (it reads Strom again with a backoff of 1 s doubling to 30 s, and sends a new `snapshot` when it is back; a Strom restart wipes flows, so the snapshot may say the replay is gone).

**From the client.** Commands are `{"cmd": "<name>", "seq": <any JSON value>, "client_ref": "<text>", ...fields}`. `seq` and `client_ref` are optional and are echoed in the answer (the client's `seq` is its own, apart from the server's). Each is answered by one message:

- `{"type":"ack","seq":…,"client_ref":…,"cmd":…,"result":{...}}`, where `result` is what the REST route answers as its body, or
- `{"type":"error","seq":…,"client_ref":…,"cmd":…,"code":"conflict","status":409,"error":"…"}`, where `status` is what the REST route answers in the same case and `code` is `invalid` (400, also a message that is not JSON or an unknown `cmd`), `not_found` (404), `conflict` (409), `upstream` (502), `unavailable` (503) or `connection_closed`.

| `cmd` | Fields | Same as REST |
|---|---|---|
| `cut` | `screen` (`pgm`/`prv`), `source` (group-local input, from 0) | `PUT /api/v1/groups/:id/playback/program` (`<id>` for PGM, `<id>-prv` for PRV) |
| `take` | none | `POST /api/v1/replay-sets/:id/take` |
| `active_screen` | `screen` | `PUT /api/v1/replay-sets/:id/active-screen` |
| `play`, `pause`, `live`, `seek`, `jog`, `uncue` | `screen`, and Strom's fields for the command (`speed`, `to`, `frames`, ...) | `POST /api/v1/groups/:id/playback/command` with `{cmd, ...}` |
| `cue` | `screen`, and `in` and `out` (raw), or `clipId` (and `streamId`, `speed`, `play`, `program`, `secondsAfter`, `endAction`, `keepPosition`) | `POST .../playback/command`, or `PUT /api/v1/groups/:id/playback/clip` |

The socket and the REST route call the same function, so they check, queue (with the Take and the strip move of the replay) and fail the same way. Commands on one connection run in the order sent, one at a time. A command in flight when the connection drops is answered `connection_closed` (to nobody: the socket is gone) and is not retried; the ones waiting behind it never start. The one that was running cannot be taken back: it may have reached Strom, so a client that reconnects reads the new `snapshot` rather than assuming. `{"cmd":"resync"}` is answered with a `snapshot` and has no `ack`. REST stays the route for scripts and simple clients; a client falls back to it (and to polling the status routes) while the socket is down. The seven transport commands and cue by clip id are on the socket (table above): each takes `screen` (`pgm`/`prv`) and the fields of Strom's replay command, and goes to the player on that screen's bus now, as `POST .../playback/command` does. `cue` with `in` and `out` is the raw pass-through; `cue` with a `clipId` (and the clip route's other fields) is `PUT .../playback/clip`; both together is `400`. The `ack`'s `result` is Strom's state.

## Keys stay here

The OSC access token (`OSC_ACCESS_TOKEN`) and the Strom key (`STROM_AUTH_TOKEN`) are set on this service only. The Studio
is a browser app and never holds them: it calls this API, which reads the store (it deletes from it only an imported stream, with its last clip), drives Strom and proxies the
operator screen's WebSocket and video. Without `TAMS_GATEWAY_URL` and `OSC_ACCESS_TOKEN` the store routes answer 503;
without `STROM_URL` the playback routes do.

### Stored secrets

A storage connection holds an object-store secret key, the first credential Open Replay stores. It is kept as `encv1:` ciphertext (AES-256-GCM) in the connection's record, never as plain text, and no route returns it. It is not logged: the request log redacts a `secretKey` field. A value that will not decrypt is never used or shown; Test then asks for the secret key to be entered again.

- **The key.** Set `STORAGE_CONNECTION_KEY` to choose it. Without it, the backend generates a 32-byte key the first time a secret is stored and keeps it in this service's own CouchDB, in one document (`credential-encryption-key`); every later start reads that key back and never makes a new one, so a restart keeps the connections working. A key kept in the database sits next to the secrets it protects: anyone who can read the whole database can decrypt them. Set `STORAGE_CONNECTION_KEY` (as a secret of the deployment) to keep the key out of the database.
- **Rotation.** The key is not re-applied to the records. After you set, change or remove `STORAGE_CONNECTION_KEY`, the secrets stored under the old key no longer decrypt: enter the secret key again for each connection (Edit, type it, Save). Until then Test says so.
- **Addresses.** The endpoint is checked when a connection is added, edited and tested. A private, loopback or link-local IP address, `localhost` and the cloud metadata names are refused unless `TRUSTED_STORAGE_HOSTS` lists the address (an IP or a CIDR range), for example `TRUSTED_STORAGE_HOSTS=10.20.0.0/16` for a MinIO on the local network. A DNS name is not resolved, so a public name that points at a private address is not caught by this check.

Going live: a new replay group starts paused at the first recorded segment (Strom 0.8.4 and later), so after starting a replay the backend waits for the group's live edge and sends Strom's `live` command itself, `REPLAY_LIVE_MARGIN_MS` behind the edge (2000 ms by default); with `auto`, `live` carries no margin and Strom keeps or computes its own, which follows the segment length (ADR-0008). A group that is already playing is left alone. No browser has to be attached. The playback status reports the margin (`liveMarginMs`, null on `auto`), and the studio uses that value for its own `live` commands, so it is set in one place.

Encoders: replay flows ask Strom for `auto` (hardware first, then software). Set `ENCODER_PREFERENCE` to `hardware` or `software` to force one.

## Test

```bash
pnpm typecheck && pnpm test
```
