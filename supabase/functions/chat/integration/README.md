# Chat function integration suite (TEST ONLY)

Real HTTP to `supabase functions serve chat` on the **local native stack**, the real SDK, PostgREST and SQL functions. Only
Anthropic is faked: `fakeAnthropic.ts` replays the recorded streams in `packages/shared/src/chat/__fixtures__` (and a few
synthetic ones: text only, cut, 529, slow start, stall) and records every request body it receives.

Nothing in this folder is part of the deployed function: `index.ts` never imports it, `pnpm deno:check` lists the function's
own files explicitly, and `supabase functions deploy` bundles the import graph of the entrypoint (only `static_files` entries
in config.toml are added, and there are none). Do not import from here in function code.

## Run

```
pnpm test:integration   # SUPABASE_INTEGRATION=1, only integration.test.ts; plain `pnpm test` skips it
pnpm record:sse         # rewrites apps/web/e2e/fixtures/{cited-answer,handoff,session-limit}.sse (deterministic or it fails)
```

Both: `pnpm db:start` if the stack is not running, **`pnpm db:reset` (the local database is wiped, every run)**, seed the fixture
corpus (`seed.ts`: `pnpm corpus import` + the real `record_eval_pass` with the DB-computed hash and a fake report + the real
`activate_corpus_version`; refuses any URL that is not loopback), start the fake on a free port, write
`os.tmpdir()/chat-it-*/chat.env` (mode 0600: random `IP_HASH_SALT`, `ALLOWED_ORIGINS`, a fake API key, `ANTHROPIC_BASE_URL`),
serve the function with it and poll until it answers. Teardown always kills the function, closes the fake and deletes the env
file; if the run started the stack it also resets and stops it (a stack that was already running is left running).

## Environment

- `INTEGRATION_FAKE_HOST` (default `127.0.0.1`): the host the fake binds to and the function is told to call. The function only
  accepts a loopback `ANTHROPIC_BASE_URL` (env.ts); do not weaken that.
- Secrets (the local service key) are read with `supabase status --env` and never printed; failures are scrubbed.

## CI (Task 10.1)

`ubuntu-latest` has Docker, but this suite uses the native runtime (`pnpm db:start` is `--runtime native`), which works on Linux
too, so the fake server is on the runner's loopback and nothing needs `host.docker.internal`. If the job is ever switched to the
Docker runtime, serve the function with host networking (or run `functions serve --runtime native`) rather than changing the
loopback rule. Needs: Node 26, pnpm, the repo's `supabase` CLI (installed by `pnpm install`), network access for the first
`db:start` (it downloads the native binaries and caches them under `~/.supabase`; cache that directory), and about 90 s.

## Ideas, not built

Multi-turn evals: the release gate (D19) scores single-turn answers. A multi-turn case set (follow-ups that depend on history,
second-turn citations, a handoff after a successful answer) would exercise what this suite only checks structurally (the
byte-identical prefix). Add them to `evals/cases` when the single-turn gate is stable.
