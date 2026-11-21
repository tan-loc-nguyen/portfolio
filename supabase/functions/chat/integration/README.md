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
corpus (`seed.ts`: the corpus tools' import, in process, + the real `record_eval_skip` with the DB-computed hash (no fake report) + the real
`activate_corpus_version`; refuses any URL that is not loopback), start the fake on a free port, write
`os.tmpdir()/chat-it-*/chat.env` (mode 0600: random `IP_HASH_SALT`, `ALLOWED_ORIGINS`, a fake API key, `ANTHROPIC_BASE_URL`),
serve the function with it and poll until it answers. Teardown always kills the function, closes the fake and deletes the env
file; if the run started the stack it also resets and stops it (a stack that was already running is left running).

## Environment

- `INTEGRATION_FAKE_HOST` (default `127.0.0.1`): the host the fake binds to and the function is told to call. The function only
  accepts a loopback `ANTHROPIC_BASE_URL` (env.ts); do not weaken that.
- Secrets (the local service key) are read with `supabase status --env` and never printed; failures are scrubbed.

## CI (Task 10.1)

Use the native runtime (`pnpm db:start` is `--runtime native`) so the fake server is on the runner's loopback and nothing needs
`host.docker.internal`; the loopback-only `ANTHROPIC_BASE_URL` guard in env.ts stays as it is. **Native on `ubuntu-latest` is
not proven yet** (this suite has only run on macOS/arm64): try it first, and if it does not work serve the function with host
networking instead of weakening the guard. Needs: Node 26, `pnpm install` (brings the pinned `supabase` CLI), **Deno** (for
`pnpm deno:check`, a separate step), network for the first `db:start`, and a job timeout of 15 to 20 minutes (the suite is
~90 s warm; the first start downloads the native binaries). Cache `~/.supabase` between runs. The harness's own limits: 10 min for
`db:start`, 3 min for other commands, 2.5 min for the function to answer.

## Teardown

Children run in their own process group with a scrubbed environment (no `SUPABASE_*`, `ANTHROPIC_*`, `PG*`, `POSTGRES_*`,
`DATABASE_URL` inherited; `--workdir` is passed explicitly). `afterAll`, SIGINT/SIGTERM and a failed start all run the same
idempotent teardown (`teardown.ts`) over whatever exists at that moment.

## Ideas, not built

Multi-turn evals: the release gate (D19) scores single-turn answers. A multi-turn case set (follow-ups that depend on history,
second-turn citations, a handoff after a successful answer) would exercise what this suite only checks structurally (the
byte-identical prefix). Add them to the eval cases (`content/assistant/checks` for generic ones, `data/example/checks` and `data/personal/checks` for corpus-specific ones) when the single-turn gate is stable.
