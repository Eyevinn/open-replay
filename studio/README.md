# open-replay-studio

Browser production controller for [Open Replay](https://github.com/Eyevinn/open-replay): multiview, cue, mark, clip bin and playlists for live replay and slow-motion.

## Status

Early. The studio has a shell and the screens around the replay screen, **reading the real TAMS store** (streams, their tags and extents) and the replay page for a running group. Outputs and settings are the studio's own data, kept in the browser. Replay sets (how a replay finds its cameras), marks, clips and playlists are kept by the Open Replay API. The object model follows ADR-0001 in the dev team repo (`Eyevinn/agent-team-open-replay-dev`, `docs/decisions/`): the core concept is the **group**, a named, ordered set of recorded streams that share one timeline; ADR-0006 makes it a **replay set** that the backend resolves in the store each time a replay starts, so the studio keeps no stream ids. Open Replay works without Open Live.

| Screen | Route | What it does |
|---|---|---|
| Replays (home) | `#/groups` | The replays you can open, and where each one's cameras come from |
| New replay | `#/groups/new` | Make a replay from an Open Live production, a tag or stream ids, and see the cameras the store holds for it |
| Replay (detail) | `#/groups/<id>` | A replay's name, the check of each camera (exists, has footage, same size), each camera's label and offset, and Stop replay |
| Streams | `#/streams` | Browse what the store holds: tags, format, extent and id |
| Outputs | `#/outputs` | Named SRT destinations to choose from when starting a replay (two Open Live replay slots to begin with) |
| Replay | `#/replay/<replay id>` | Choose an output and start the replay (the backend finds and checks the cameras first, and refuses the start naming any that fail). Once it runs (Strom serving replay API v3), the replay page: live, scrub, jog, speed, marks, clips and playlists. Stop replay is on the replay's screen, `#/groups/<id>`, behind a confirmation |
| Settings | `#/settings` | Store status, mark tags, optional Open Live link, clear studio data |

The old Library, Playlists and Desk screens are gone: clips and playlists are on the replay page. `#/library` and `#/playlists` still open, and go to the replay page when there is exactly one replay, else to Replays. Clips and playlists the old screens kept in the browser are not carried over (they were demo data).

- The data layer is `src/state/`: the user's outputs and settings are kept in the browser (`localStorage`); replay sets (`src/lib/replaySetsApi.ts`), marks, clips and playlists are kept by the API (`src/lib/libraryApi.ts`) and shown at once, sent in order, and put back to what the API holds if a change is refused. `src/state/tams.ts` reads the TAMS store every 5 s. The studio holds no keys: it calls the Open Replay API (`repos/open-replay`, address in `OPEN_REPLAY_API_URL`, `http://localhost:3100` by default), which reads the store, starts and stops each group's replay on Strom, and proxies the operator screen's WebSocket and video. The OSC access token and the Strom key are set on that API. Starting a replay (the Replay screen of a group) sends its program to the chosen output, for example an Open Live replay slot (`srt://127.0.0.1:5031?mode=caller` for a listener on 5031).
- There is no router library: `src/app/router.ts` is a small hash router.
- The video comes from a WHEP multiview stream when `OPEN_REPLAY_MULTIVIEW_WHEP_URL` is set (untested against Strom so far). Without it the Studio draws a demo source whose clocks run behind real time by the current offset.

## Develop

```bash
pnpm install
cp .env.example .env   # optional
pnpm dev               # http://localhost:5174
pnpm typecheck
pnpm build
pnpm test              # Vitest, jsdom and Testing Library
```

The gate for a change is `pnpm typecheck && pnpm build && pnpm test`, which CI runs on every pull request
(`.github/workflows/ci.yml`). Tests sit next to the code. Layout and pixel criteria are checked by a person, not by
the pull request (`CLAUDE.md`).

## Latency

The Studio can show how long a frame takes from the input of an Open Live production to the screen, on the Open
Live path and on the Open Replay path (through TAMS). Open Live burns the time into each input's picture, as UTC
text and a machine-readable code row, and the Studio decodes it on each program output (`src/lib/burnin.ts`).

1. In Open Live, set `latency_burn_in: true` in the production's values (the Demo Production has it) and activate
   the production. Each input then gets a Reference Timestamp block with burn-in, ahead of the mixers, the ISO
   recorder and the TAMS tap, so the program output and the TAMS segments both carry the time. It draws on the
   picture, so it is a test mode and off by default.
2. Set `OPEN_REPLAY_LATENCY_LIVE_WHEP_URL` to that production's program output and
   `OPEN_REPLAY_LATENCY_REPLAY_WHEP_URL` to the Open Replay flow's (see `.env.example`).

The delay counts from the input of the production: the camera, the network and the SRT buffer before it are not in
it. The Open Replay figure includes the replay offset, so it grows when you jump back.

### Replay API v3

Strom is getting a new replay API ("Förslag: städat replay-API", version 3: exact times as nanosecond strings, typed
state, events with reasons). The Studio speaks it already, written from that document, and picks the version at run
time: `GET /api/replay` on Strom answers v3, a 404 means the first API, which keeps working. The controls for v3 are
live, play, pause, speed (slow motion from live starts 4, 8 or 15 s back), jump, frame step and scrub; mark and mark
8 s back; in, out, cue, play clip, release and save clip (with exact in and out); follow live, the live margin
(computed or set) and the readiness of the angles; and a list of what Strom reports happened and why. Keys: space,
L, left and right arrows (shift for five frames), I, O, C and M.

All reading of Strom's JSON is in `src/lib/replayV3/normalize.ts`, written from the definition and not from Strom's own
`REPLAY_API.md` and `openapi.json`, which are not published yet: check the field names there first when v3 deploys.
There is no Strom with v3 yet, so `scripts/mock-replay-v3.mjs` stands in for it (`node scripts/mock-replay-v3.mjs`,
port 4010). Open `#/dev/replay-v3`, press Connect, and the controls run against the mock without the videos.

### Live margin

`live` plays a margin behind the newest segment Strom knows about, so a late segment doesn't run the cursor dry.
Measured on the Demo Production with 1 s segments (four runs per setting, delay median of the Open Replay program,
smooth = no gap over 125 ms): 1500 ms gave 4.0 s; 1000 ms gave 3.5 s, smooth in every run; 750 ms gave 2.9 s,
smooth; 500 ms gave 3.0 s with a 625 ms gap in one run; 250 ms gave 2.4 s with a 167 ms gap. Set
`REPLAY_LIVE_MARGIN_MS` on the Open Replay API; the studio gets the value from the playback status and uses it for its live commands and for the offset readout. A shorter segment
length should allow a shorter margin: with 500 ms segments (Strom branch `exp/subsecond-segments`, Open Live
`TAMS_SEGMENT_MS=500`) 800 ms was smooth in four runs and gave 2.4 to 2.5 s, 1000 ms gave about 2.65 s, and 600 ms
stuttered (four skips, a 1.25 s gap).

### Synthetic chain (optional)

When there are no real streams to measure on, `scripts/synthetic-chain.mjs` builds a stand-in: a Strom flow that
generates a picture with the time burned in, an Open Live production that takes it, and a Strom flow that plays it
back from TAMS. It leaves nothing behind when deleted.

```bash
pnpm chain:create    # once: the source, the production and the two flows
pnpm chain:start     # start them in order and set the replay to live
pnpm chain:stop
pnpm chain:delete    # remove everything create made (the gateway keeps its flow)
```

Strom's TAMS Output registers a flow once, at its first segment. If that is before the stream's caps are known, the
flow has no frame rate and the replay never gets a timeline; `chain:start` retries once.

## License

Apache-2.0

## Clips and playlists

They are on the replay page (the Clips and Playlist tabs). The playlist panel is also on the dev page (`#/dev/replay-v3`), which drives Strom's replay API directly; `scripts/mock-replay-v3.mjs` is a mock of it.
