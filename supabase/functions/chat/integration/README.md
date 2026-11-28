# Chat function integration suite (TEST ONLY)

Real HTTP to `supabase functions serve chat` on the **local Docker stack**, the real SDK, PostgREST and SQL functions. Only
Anthropic is faked: `fakeAnthropic.ts` replays the recorded streams in `packages/shared/src/chat/__fixtures__` (and a few
synthetic ones: text only, cut, 529, slow start, stall) and records every request body it receives.

Nothing in this folder is part of the deployed function: `index.ts` never imports it, `pnpm deno:check` lists the function's
own files explicitly, and `supabase functions deploy` bundles the import graph of the entrypoint (only `static_files` entries
in config.toml are added, and there are none). Do not import from here in function code.

## Run

Both commands are for contributors and need Docker and `pnpm` on your PATH (the harness calls it; see
[Contributor commands](../../../../guides/development.md#contributor-commands)). **They erase the local database, and they do not
check whose database answers:** first look at what listens on ports 55321 and 55322 (`lsof -nP -iTCP -sTCP:LISTEN`, and
`docker ps`). There should be nothing, or this project's containers.

```
pnpm test:integration   # only integration.test.ts; vitest.integration.config.ts opts in, so plain `pnpm test` skips it
pnpm record:sse         # rewrites apps/web/e2e/fixtures/{cited-answer,handoff,session-limit}.sse (deterministic or it fails)
```

Both: `pnpm db:start` if the stack is not running, **`pnpm db:reset` (the local database is wiped, every run)**, seed the fixture
corpus (`seed.ts`: the corpus tools' import, in process, + the real `record_eval_skip` with the DB-computed hash (no fake report) + the real
`activate_corpus_version`; refuses any URL that is not loopback), start the fake on a free port, write
`os.tmpdir()/chat-it-*/chat.env` (mode 0600: random `IP_HASH_SALT`, `ALLOWED_ORIGINS`, a fake API key, `ANTHROPIC_BASE_URL`),
serve the function with it, start the two bridges (below) and poll until it answers. Teardown always kills the function, closes the fake and deletes the env
file; if the run started the stack it also resets and stops it (a stack that was already running is left running).

## The two bridges (`bridge.ts`)

With the Docker CLI the function runs in a container behind the Kong gateway. Two containers from the Kong image the stack
already has, each running a few lines of Perl that forward TCP, make the suite see the function as it is:

- **model:** shares the function container's network and listens on its `127.0.0.1:<port>`, which forwards to the fake on
  the host. `ANTHROPIC_BASE_URL` stays loopback, the only kind `env.ts` accepts; do not weaken that.
- **function:** a free loopback port on the host, forwarded to the edge runtime itself. Kong's `cors` plugin would replace
  the function's CORS headers with `*` (the hosted gateway does not), so the suite goes past it.

A run that was killed hard can leave its bridges behind. The next run replaces them; to remove them yourself (the names end in
the `project_id` of `supabase/config.toml`):

```
docker rm -f chat-it-model-portfolio chat-it-function-portfolio
```

## The model config

The suite fakes Anthropic only, so it does not use your `content/assistant/model.yaml`. Before serving, it rebuilds the
git-ignored generated modules with a Claude test config (`fixtureModel.ts`, the same one the unit tests see), and the teardown
builds them from your own files again. No production code changes, and the `ANTHROPIC_BASE_URL` rules are the same. If a run
is killed hard, run `pnpm content:build` before anything that reads the generated files by itself (a hand-run `functions serve`
or `functions deploy`).

Docker Desktop forwards `host.docker.internal` to the host's loopback. Linux does not, so there the fake binds to the stack
network's gateway address (the host, as containers see it). Docker Desktop inside WSL is not covered.

Secrets (the local service key) are read with `supabase status` and never printed; failures are scrubbed.

## CI

The `database` job runs on `ubuntu-latest`, which has Docker. It needs Node 26 and `pnpm install` (brings the pinned
`supabase` CLI), network for the image pulls, and a generous job timeout (`ci.yml` uses 25 minutes; the suite is ~80 s warm). The
harness's own limits: 10 min for `db:start`, 3 min for other commands, 2.5 min for the function to answer.

## Teardown

Children run in their own process group with a scrubbed environment (no `SUPABASE_*`, `ANTHROPIC_*`, `PG*`, `POSTGRES_*`,
`DATABASE_URL` inherited; `--workdir` is passed explicitly). `afterAll`, SIGINT/SIGTERM and a failed start all run the same
idempotent teardown (`teardown.ts`) over whatever exists at that moment.

## Ideas, not built

Multi-turn evals: the release gate (the evals a release runs before a corpus version goes live)
scores single-turn answers. A multi-turn case set (follow-ups that depend on history,
second-turn citations, a handoff after a successful answer) would exercise what this suite only checks structurally (the
byte-identical prefix). Add them to the eval cases (`content/assistant/checks` for generic ones, `data/example/checks` and `data/personal/checks` for corpus-specific ones) when the single-turn gate is stable.
