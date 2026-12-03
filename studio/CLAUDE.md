# Open Replay Studio

The browser UI for Open Replay: a replay page for a running group (live, scrub, jog, speed, marks, clips,
playlists), plus the screens around it. It lives in `studio/` of the Open Replay repository (`Eyevinn/open-replay`),
next to the API it calls, and ships in the same image (ADR-0011). Public repo.

## Stack

React 19, TypeScript (strict) and Vite 6. `pnpm` as the package manager (`packageManager` in `package.json`).
No router library: `src/app/router.ts` is a small hash router. The Studio holds no keys: it calls the Open
Replay API (`OPEN_REPLAY_API_URL`, `http://localhost:3100` by default), which talks to Strom and the TAMS store.

## The gate

A change is done when this passes, locally and in CI on the pull request (the `studio` job):

```bash
pnpm studio:typecheck && pnpm studio:build && pnpm studio:test   # from the repository root
# or, from this folder: pnpm typecheck && pnpm build && pnpm test
```

`pnpm test` runs Vitest in jsdom with Testing Library (`@testing-library/react`). Tests sit next to the code
(`*.test.ts`, `*.test.tsx`). The decision behind this is ADR-0003 in the dev team repo
(`Eyevinn/agent-team-open-replay-dev`, `docs/decisions/`).

- Test behaviour: what the user sees after an action, the commands the UI sends, key handling, how Strom's JSON is
  read. Use a fake replay client or mock `src/lib/replayApi.ts`; a test never needs a live Strom or backend.
  `scripts/mock-replay-v3.mjs` is a mock Strom replay API for trying the page by hand (`#/dev/replay-v3`).
- Layout and pixel criteria (spacing, fonts, colours, "matches the screenshots within a few pixels") are **not**
  checked by a pull request. State them in the closing comment under "What a human does next".

## Where things are

- `src/lib/replayV3/`: the client for Strom's replay API (typed state, exact `t` times in nanoseconds, events).
  `normalize.ts` is the only place that reads Strom's JSON.
- `src/lib/replayApi.ts`, `src/lib/replaySetsApi.ts` and `src/lib/libraryApi.ts`: the Open Replay API (replay
  status, preview, take, playlists and clips on the clip players; replay sets and starting a replay; marks, clips
  and playlists).
- `src/state/store.ts`: the data layer. Marks, clips and playlists live on the API and are shown at once, sent in
  order and put back if refused; replay sets (how a replay finds its cameras, ADR-0006) live on the API too; only
  outputs and settings stay in the browser.
- `src/App.tsx`, `src/components/`, `src/screens/`: the replay page and the other screens.
- `README.md` has the details and how to run the whole stack.

## Rules

- This repo is public: no secrets, tokens, internal hostnames, SRT URIs with passphrases or customer names in
  code, commits, issues or pull requests. Keys live in the backend's `.env`, never in the Studio.
- Minimise dependencies. Add a library only when it does real work, and say why in the pull request.
- No two module files in a folder may have names that differ only in case or only in the extension (`CardRows.tsx` and `cardRows.ts` was one). On macOS and Windows an import then resolves to the wrong file, while Linux CI passes. A component keeps its PascalCase name and its logic gets a distinct name (`cardRowsModel.ts`). `src/fileNames.test.ts` checks it.
- Brand files (favicon set, `apple-touch-icon.png`, `site.webmanifest`, the icon SVGs, `wordmark-light.svg`) live in `public/` and are served from the site root. Use them as they are: never redraw, recolour or replace the logo. A new brand file is added there by a person.
- Times from Strom are nanosecond strings on the group axis: read them with `BigInt`, never as a JSON number.
- Never push to `main` without a pull request when working as the dev team; the owner may push directly.
