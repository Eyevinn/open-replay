# Open Replay

Live replay and slow-motion for broadcast, in one repository (ADR-0011). The **API** (the root) reads the TAMS
store, drives Strom's replay flows, keeps marks, clips and playlists, and proxies Strom for the browser. The
**Studio** (`studio/`, with its own `studio/CLAUDE.md` for its rules) is the browser UI. They ship as one image.
Public repo. A change to both is one pull request.

## Stack

Node 22, TypeScript (strict), Fastify 5 with zod schemas, CouchDB through `nano`, Vitest. `pnpm` is the package
manager (`packageManager` in `package.json`).

## The gate

A change is done when the gate for what it touches passes, locally and in CI on the pull request (CI runs both
parts as separate jobs):

```bash
pnpm typecheck && pnpm test                                   # the API (src/)
pnpm studio:typecheck && pnpm studio:build && pnpm studio:test  # the Studio (studio/)
pnpm gate                                                     # both
```

`pnpm test` runs Vitest over `src/**/*.test.ts`. Tests need no service:

- CouchDB is replaced by an in-memory stand-in for `nano` (`fakeDb()` in the test files) that honours equality
  selectors and the `_rev` rule.
- Strom is replaced by `MockStrom` in `src/__tests__/mock-strom.ts`, an HTTP server bound to `127.0.0.1`.
- A test never needs a live CouchDB, Strom or TAMS.

## Where things are

- `src/server.ts`, `src/main.ts`, `src/services.ts`, `src/config.ts`: the Fastify app, startup and environment.
- `src/routes/`: the HTTP routes (health, streams, playback, playlist play, replays, library).
- `src/lib/`: the clients and logic (Strom, TAMS, the replay flow, live edge, playlist runner).
- `src/db/`: CouchDB access, record types and the migration of older records.
- `studio/`: the Studio, a package of its own (a pnpm workspace; see `studio/CLAUDE.md`).
- `README.md` has the API, the configuration and how to run and deploy it.

## Rules

- This repo is public: no secrets, tokens, internal hostnames, SRT URIs with passphrases or customer names in
  code, commits, issues or pull requests. Keys (`OSC_ACCESS_TOKEN`, `STROM_AUTH_TOKEN`) live in the service's
  environment, never in code.
- Minimise dependencies. Add a library only when it does real work, and say why in the pull request.
- Never push to `main` without a pull request when working as the dev team; the owner may push directly.
