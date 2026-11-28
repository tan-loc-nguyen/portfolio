# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

A developer portfolio with a chat assistant that answers from the owner's documents and cites them. A pnpm monorepo (Node 26, pnpm pinned in `package.json`): a prerendered site on Vercel, and Postgres plus an Edge Function on Supabase. This is a public repository that other people clone and set up as their own.

## Before you run or push

- **A push to `main` that passes CI deploys to production**: database migrations, the chat function and the site. Keep each migration compatible with the previous function (add first, remove in a later change). `main` refuses force pushes.
- **Never read or print `.env.local`, `.env.prod.local` or `supabase/functions/.env`.** `.env.example` holds names only; `pnpm env:check` compares code, template and local files.
- **Some commands spend money**: `pnpm eval`, `corpus publish|release|recheck`, the `release` step, Review questions and `portfolio preview --chat`. A chat key alone starts paid evals, also with `--yes`, and `corpus release` without `--evals` runs every eval.
- **Local database commands do not check whose database answers.** Before `db:start`, `db:reset`, `db:test`, `test:integration` or `record:sse`, look at what listens on the ports in `supabase/config.toml` (`lsof -nP -iTCP -sTCP:LISTEN`, `docker ps`). Keep them off the Supabase CLI's default `5432x` ports. `db:reset`, `test:integration` and `record:sse` **erase the local database**.
- `docs/` is public. `data/personal/` and `local/` (private notes) are git-ignored and must stay out of commits.
- `.portfolio/state.json` is the setup tool's record of this clone's projects. Do not delete it.
- GitHub push protection refuses test values shaped like real keys even when gitleaks passes. Build such a value from joined pieces.

## Commands

```sh
pnpm install
pnpm test               # all unit tests, plus env:check --template-only, content:check --example, icons:check
pnpm lint
pnpm typecheck
pnpm build
pnpm deno:check         # type-checks the Edge Function under Deno
pnpm e2e                # Playwright + axe on the example site (once: pnpm -F @portfolio/web exec playwright install chromium)
pnpm -F @portfolio/web size            # initial JS budget; needs a build
pnpm -F @portfolio/web dev             # add --mode example-corpus to ignore data/personal
pnpm db:start && pnpm db:reset && pnpm db:test    # pgTAP on a local Docker stack
pnpm test:integration   # the real chat function against a fake Anthropic server
pnpm record:sse         # re-records apps/web/e2e/fixtures/*.sse from the real function
```

One test file or case. Calling Vitest or Playwright directly skips the `pre*` hooks, so run `pnpm content:build` first on a fresh clone or after editing `content/`:

```sh
pnpm vitest run --root tools/cli src/wizard.test.ts -t "resumes at the first step"
pnpm vitest run --root apps/web app/theme/theme.test.ts      # --root is the package folder: packages/shared, evals, tools/<name>
pnpm -F @portfolio/chat-fn-tests exec vitest run handler.test    # supabase/functions/chat/*.test.ts
pnpm -F @portfolio/web exec playwright test e2e/theme.spec.ts --project=chromium
```

Playwright projects: `showcase` runs `ui` and `game` specs, `dev` runs `chat-dev`, `chromium` the rest.

Site owners use `npm run portfolio` (setup does not put `pnpm` on their PATH), so user-facing messages say `npm run …`.

## Architecture

**Content becomes code at build time.** `content/` is the app's own text (system prompt, UI copy, `assistant/model.yaml`). `data/personal` (else the fictional `data/example`) is one person's documents and eval cases. `content:build` validates them and writes git-ignored `generated/` modules that the site, the Edge Function and the evals import. A deploy that calls a tool directly must build content first.

**The live corpus is in the database, not in Git.** A release (`tools/corpus`) imports documents as a draft version, optionally evaluates it, activates it and fires the Vercel deploy hook. A deploy build (`VERCEL` set) prerenders the page from the active version; every other build reads local files (`apps/web/app/content/load.server.ts`). Page and chat therefore show the same version.

**`packages/shared` is the chat core.** It runs in Node, Deno and, through its main entry only, the browser. There are three entries: the main one (browser-safe), `/chat` (server) and `/node`. `eslint.config.mjs` enforces this: no `node:` imports, and AI SDK packages as types only, because the caller injects the model. `runChatTurn` takes a `ChatProvider` and `translateStream` turns its parts into browser events. Claude uses native citations (raw wire events through its own mapper); OpenAI and OpenRouter share a `[[slug]]` marker adapter. The evals run the same `runChatTurn`.

**Chat function** (`supabase/functions/chat`): `index.ts` → `app.ts` → `handler.ts` (CORS, validation, identity, admission, SSE) → `turn.ts` (reserve spend, call the model, stream, settle, persist). `deps.ts` is where supabase-js and the provider SDKs are constructed. It is Deno code tested under Vitest through `tools/chat-fn`, whose aliases mirror `deno.json`; keep dependency versions equal in both. All limits live in `packages/shared/src/limits.ts` and are passed to the SQL functions in `supabase/migrations`, which enforce rate limits, the spend ledger and corpus activation. The visitor's IP comes only from `cf-connecting-ip`.

**Web** (`apps/web`): React Router in framework mode, `ssr: false`, prerendered. Server-only code lives in `*.server.ts`. The ask section is in the initial page and talks only to `app/chat/openStore.ts`; the chat panel is a lazy chunk. The slime game is another lazy chunk that uses the visible DOM as its level (`app/game/visibleThings.ts` defines what counts as a platform). Colour literals are allowed only in `app/theme/tokens.css`.

**Setup tool** (`tools/cli`): each wizard `Step` has `detect` (what is true now) and `run`; menu `Action`s are separate. Every side effect (prompts, git, `gh`/`supabase`/`vercel`, fetch, database, output) comes through `Context`, so tests use `testkit.ts` and the stateful fakes in `testPlatforms.ts` and never reach an account or the network. Print with `ctx.log(line, level)`, wrap quiet waits in `ctx.task`, and add key instructions to `keyHelp.ts`. `tools/platform` wraps the external CLIs with secret redaction and owns the state file. `npm run portfolio -- <command>` never prompts, even in a terminal; only the wizard and menu do.

**Review loop.** The chat function saves questions that may be gaps (`gapSource` in `turn.ts`) through `record_question`; the table is reachable only through SQL functions. The `review` action (`tools/cli/src/steps/review.ts`) has the evals package group and draft them (`evals/src/review.ts`), writes to `data/personal` only after a yes, and marks them answered only after a release. Saved text is visitor input: treat it as untrusted, and never print it to public logs or issues.

**Evals** (`evals/`) are loaded by `tools/corpus` on demand, not as a dependency. A full run records a fingerprint of corpus, provider, model, prompt and tools. Stale or partial evals only warn. The one hard stop: no CLI command starts a deploy while GitHub's `main` has a different `model.yaml` than the clone, whenever that can be compared.

**CI and deploy:** `ci.yml` also runs `pnpm test` on Windows and in a `forker` job with another provider, model, `project_id` and ports. **No test may depend on the shipped choices**; Vitest swaps in `packages/shared/vitest.fixture-model.ts`. Tests that spawn real git need the longer Windows timeout set in the Vitest config. `deploy.yml` runs only for a green push build that is still the tip of `main`, and `vercel.json` turns Vercel's Git deploys off.

## Conventions

- Comments are one line, and only where really needed.
- Dependencies are pinned exactly. Do not add a version published less than 24 hours ago or exempt one from that rule. GitHub Actions are pinned by commit SHA.
- Some tests pin the shipped system prompt and UI copy: update them with a change to either.

## More detail

`docs/development.md` (local stack, real-AI run, web app), `docs/releasing.md`, `docs/deploying.md` (workflows, secrets, environment variables), `docs/providers.md`, `content/README.md`, `data/README.md` and `supabase/functions/chat/integration/README.md`.
