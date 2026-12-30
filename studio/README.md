# Open Replay Studio

The browser production controller of [Open Replay](https://github.com/Eyevinn/open-replay), in `studio/` of that repository (ADR-0011): multiview, cue, mark, clip bin and playlists for live replay and slow-motion.

## Status

Early. The Studio reads the **real TAMS store** and runs the replay page for a running replay. Outputs and settings are the Studio's own data, kept in the browser. Replay sets (how a replay finds its cameras), marks, clips and playlists are kept by the Open Replay API. The object model follows ADR-0001 in the dev team repo (`Eyevinn/agent-team-open-replay-dev`, `docs/decisions/`): the core concept is the **group**, a set of recorded streams that share one timeline. ADR-0006 makes it a **replay set** that the backend resolves in the store each time a replay starts, so the Studio keeps no stream ids. ADR-0009 lets the store be chosen in the Studio. Open Replay works without Open Live.

| Screen | Route | What it does |
|---|---|---|
| Replays (home) | `#/groups` | The replays you can open, with a Running marker, Stop replay on each, and Stop all running. New replay goes to Streams |
| Streams | `#/streams` | Browse what the store holds: a store picker (with more than one store), search, production and tag filters, and a time bar per stream. Tick streams and use the **Replay panel** on the right: an optional name, Save replay, the cameras with how long they overlap, an optional output, and Start replay or Save without starting |
| Replay (detail) | `#/groups/<id>` | A replay's name, the check of each camera (exists, has video and footage), each camera's label and offset, and Stop replay |
| Outputs | `#/outputs` | Named SRT destinations to choose from when starting a replay (two Open Live replay slots to begin with) |
| Replay | `#/replay/<replay id>` | Start the replay of a saved replay, with or without an output (the backend finds and checks the cameras first, and refuses the start naming any that fail). Once it runs: live, scrub, jog, speed, marks, clips and playlists |
| Settings | `#/settings` | **TAMS stores** (add, test and delete; Default comes from the backend), mark tags, the video and audio transition defaults for new playlists, clear studio data. **Graphics** tab: the list of graphics (name and address; choose DSK 1 and DSK 2 under Edit on a replay; the replay page then has a button for each, with no shortcut until one is set) |
| New replay (old) | `#/groups/new` | The earlier way: a replay from tags or stream ids. Nothing links to it any more; Streams replaced it |

The old Library, Playlists and Desk screens are gone: clips and playlists are on the replay page. `#/library` and `#/playlists` still open, and go to the replay page when there is exactly one replay, else to Replays.

- The data layer is `src/state/`: outputs and settings, and the chosen store, are kept in the browser (`localStorage`); replay sets (`src/lib/replaySetsApi.ts`), marks, clips and playlists are kept by the API (`src/lib/libraryApi.ts`) and shown at once, sent in order, and put back to what the API holds if a change is refused. `src/state/tams.ts` reads the chosen store every 5 s.
- The Studio holds no keys. It calls the Open Replay API (the repository root), which reads the stores, starts and stops each replay on Strom, and proxies the replay page's WebSocket and video. The OSC token and the Strom key are set on that API.
- When the tab has been hidden for 60 s, the replay page closes the video it cannot be heard from (the strip, PGM and PRV; the heard screen stays while Sound is on) and connects again when the tab is shown. A page that is visible but not focused is left as it is.
- There is no router library: `src/app/router.ts` is a small hash router.

## Configuration and deployment

**The Studio needs no configuration.** In production it is served by the Open Replay API, from the same address, and calls that address (ADR-0010). The
environment variables, and how to deploy the API and the Studio together as one service on OSC, are in the
[root README](../README.md#configuration), which is where they live.

The one setting here is for development: `pnpm dev` talks to the API on `http://localhost:3100`, and `OPEN_REPLAY_API_URL` overrides that
(see `.env.example`). It is read when the Studio is built or started, so a built Studio cannot be pointed elsewhere afterwards. To check the production
behaviour locally, build with the address empty (`OPEN_REPLAY_API_URL= pnpm build`) and copy `dist/` to the API's `public/` folder.

## Develop

From the repository root (one `pnpm install` covers the API and the Studio):

```bash
pnpm install
cp studio/.env.example studio/.env   # optional
pnpm studio:dev                      # http://localhost:5174, calls the API on port 3100 (start it with pnpm dev)
pnpm studio:typecheck
pnpm studio:build
pnpm studio:test                     # Vitest, jsdom and Testing Library
```

The same scripts run from this folder without the `studio:` prefix (`pnpm dev`, `pnpm test`, and so on).

The gate for a change here is `pnpm studio:typecheck && pnpm studio:build && pnpm studio:test`, which the `studio` job in
`.github/workflows/ci.yml` runs on every pull request. Tests sit next to the code. Layout and pixel criteria are checked by a
person, not by the pull request (`CLAUDE.md`).

## Latency

The latency panel (decoding Open Live's burnt-in time on two program outputs) was removed: nothing mounted it, and it needed two
build-time addresses. Open Live still burns the time into each input when `latency_burn_in: true` is set in the production's values, and
`scripts/synthetic-chain.mjs` still builds a stand-in chain; reading the burnt-in time is by eye, or from the last commit that had
`src/lib/burnin.ts` (`git log --diff-filter=D -- src/lib/burnin.ts`).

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

**Duplicate** (#300). A playlist row's Duplicate button adds the same clip again as an entry of its own, with the row's camera, speed, channels and on/off: right below the row, or at the end while the playlist plays. The clip itself is not copied, and a clip's playlist button still takes every row of it out.

**Video transitions** (#331). Settings holds the system defaults, which a new playlist gets a copy of. **Transitions** on the Playlist tab shows the video settings of the open playlist and of the selected entries, and the audio settings behind **Audio**: type and duration first, the rest behind **More**. On an entry, a setting that the type has no use for cannot be edited, and each can be reset to the playlist's. A row's **Fade** button is marked **V** for the entry's own video settings and **A** for its own audio ones. While the panel is open the rows are compact. A note says that the picture cuts between the clips when Strom does not have video transitions (#332).

**Audio transitions** (#309). Settings holds the system defaults, which a new playlist gets a copy of. **Transitions** on the Playlist tab, under **Audio**, shows the open playlist's settings and those of the selected entries: a setting an entry does not override follows the playlist. A row's **Fade** button (marked **A** when the entry has its own settings), Ctrl or Cmd click and Shift click select several entries without cueing or changing Next; only the setting that is changed is written. A note says that the sound plays without these transitions when Strom does not have them.

**Thumbnails** (ADR-0024). The 72x40 box of a clip row and of a playlist row shows a still of the clip's In (`src/replayPage/Thumb.tsx`). The API makes it with Strom and keeps it on the clip; the Studio only asks for it: `GET /api/v1/clips/:id/thumbnail?streamId=<camera>&v=<In>` as a plain `<img>` (same origin, no key; the API sets an `ETag`). A playlist entry asks for its own camera when it has one, else the clip's. The box stays the empty placeholder until the picture has loaded, and when the API answers 404 the row asks again after 3, 10 and 30 s (the image appears a moment after a clip is made, or once the replay flow runs), then stops until the list is loaded again. A clip the API marked `nofootage` for its In and camera (`thumbs` on the clip) is not asked for. `scripts/mock-replay-v3.mjs` mocks Strom's replay API only, not the library, so the Studio's tests fake the library and `<img>` events (`src/replayPage/thumb.test.tsx`, `clipsTab.test.tsx`, `playlistTab.test.tsx`).
