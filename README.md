# Portfolio

A personal portfolio site with a chat assistant that answers questions about its owner, grounded in a versioned corpus. A pnpm monorepo: a prerendered site on Vercel, and a database and chat function on Supabase.

## Start here

You need Node 26 or newer, git and the GitHub CLI (`gh`; the setup says how to get it). The setup asks for GitHub, Supabase and Vercel accounts and an API key for the model provider. Docker is needed only for the local database and the chat preview.

```sh
./setup.sh      # macOS and Linux
./setup.ps1     # Windows, in PowerShell
```

If Windows blocks the script (it may show no message at all), run `powershell -ExecutionPolicy Bypass -File setup.ps1`. The script checks your tools, installs the dependencies and starts the guided setup. To check only: `./setup.sh --check-only`, or `./setup.ps1 -CheckOnly`.

Setup runs pnpm through `npx`, so **it does not put `pnpm` on your PATH**. Use these forms (the CLI prints the same ones):

```sh
npm run portfolio                        # the guided setup, then the menu; finished steps are skipped
npm run portfolio -- --help              # every step, action and flag
npm run portfolio -- preview             # your page on a local server, without chat (no Docker)
npm run portfolio -- preview --chat --yes   # page and chat on a local database (Docker, paid model calls)
```

The setup steps, in order: `tools`, `accounts`, `login`, `github`, `supabase`, `vercel`, `provider`, `secrets`, `data`, `release`, `deploy`. The other actions are `preview`, `rollback`, `status`, `check`, `domain` and `eval-key`. The menu asks for everything it needs. A single step (`npm run portfolio -- <step>`) never asks: it takes flags, needs `--yes` to confirm a change, and reads any secret from an environment variable, never from a flag. Which projects your clone uses is saved in the git-ignored `.portfolio/state.json` (ids only).

Where `npm run corpus` or `npm run db:seed-local` print `pnpm X ...`, type `npm run X -- ...` (for `pnpm supabase` and `pnpm vercel`, type `npx --no -- supabase` and `npx --no -- vercel`).

**GitHub plan:** on GitHub Free, a private repository has no environments, and the deploy secrets live in one. To deploy, make your repository public (first check that no private data or key is anywhere in its history), or use GitHub Pro or Team.

## Licence

- **Code** is released under the [MIT License](LICENSE).
- **Personal content** is **all rights reserved** and is not covered by the MIT License. This includes my name, photo, writing, corpus content, pixel art, and the curation of the fun-fact list. Please do not republish it.

In your own copy, replace `apps/web/public/og.png` (1200 x 630, the link-preview image): it carries the owner's name. Its tags are added only when the build knows the site URL (`SITE_URL`, or Vercel's).

## Content

Two folders hold everything that is text rather than code. `content/` is the app's text (the assistant's prompt, the model choice, the site and chat copy, the game's fun facts): committed and optional to tweak, see [content/README.md](content/README.md). `data/` is about a person: your git-ignored `data/personal` (corpus and eval cases, made by `npm run portfolio -- data`) and the committed fictional `data/example`, see [data/README.md](data/README.md).

```sh
npm run content:build                 # validate content/ and data/example, write the git-ignored generated/ modules
npm run content:check                 # check data/personal (a missing or invalid file is listed with its fix)
npm run content:check -- --example    # check the committed example
npm run content:check -- --release    # also require data/personal/checks (needed to run every eval)
```

The `build`, `lint`, `test`, `typecheck`, `deno:check`, `e2e`, `eval` and `corpus` scripts run `content:build` first (pre-hooks), the portfolio CLI runs it itself, and the web dev server rebuilds when `content/` changes. **CI and deploy steps must run `content:build` first**: the Edge Function imports the generated prompt, and a tool called directly skips the hooks.

## Releasing your corpus

The deployed site and the live chat use the **active corpus version** in your hosted database. `data/personal` is never committed, so your text reaches production only through a release. In the menu: **Corpus**. As single commands:

```sh
npm run portfolio -- release --evals none --yes        # publish data/personal; --evals is all, none or pick (+ --categories)
npm run portfolio -- rollback --version <versionId> --yes   # make an earlier version live; without --version it lists them
```

The release goes to the Supabase project this clone picked. The `corpus` tool does the same work in smaller steps. These commands take `--target local` (the local database, which must be running) or `--target prod` (your picked project); the target never comes from `.env.local`:

```sh
npm run corpus -- publish --target prod --evals all           # import, evaluate, confirm, activate, rebuild the site
npm run corpus -- import --target prod                        # data/personal/corpus as a new draft
npm run corpus -- release <draftId> --target prod --evals all # evaluate a draft, activate it, rebuild the site
npm run corpus -- activate <versionId> --target prod          # also the rollback; safe to run again
npm run corpus -- export <versionId> <outDir> --target prod   # back a version up as .md files
npm run corpus -- fingerprint-check --target prod             # free: is the live version fully evaluated for today's chat?
npm run corpus -- recheck --target prod                       # paid: full eval of the live version
```

`publish` needs `--evals` (at a terminal it asks). **`release` without `--evals` runs every eval.** Without a terminal, a command that writes also needs `--yes`. After a release to `prod`, the tool calls your Vercel project's deploy hook (`corpus-release`) to rebuild the site.

### Evals are paid

Evals are real model calls, for the chat model and for the judge. For each provider the key is taken from `<PROVIDER>_EVAL_API_KEY`, else from the chat key `<PROVIDER>_API_KEY` (`ANTHROPIC_`, `OPENAI_` or `OPENROUTER_`), in your shell or `.env.local`.

**A chat key alone starts paid evals, also with `--yes`.** An eval key (`ANTHROPIC_EVAL_API_KEY` included) is optional. Without one, evals count against the same provider limit as your live chat. The menu (Settings, Eval key) can save one.

A run stops when it passes `--max-cost` (default 3 USD). That money is spent and nothing is published. The release step shows the upper bound of each choice before it runs. `--evals none` needs no key and is recorded as skipped, never as a pass. No workflow runs evals. To run them without a release: `npm run eval -- --source example|personal|active|version:<id> --model <id priced in model.yaml>` (`active` and `version:<id>` read `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`).

### What is untested

A full eval (`--evals all` or `recheck`) is recorded with a fingerprint: the corpus content hash plus the chat provider and the request it sends (model, effort, prompt, tools, document format; `packages/shared/src/chat/fingerprint.ts`). Prices and the judge are not part of it. A `pick` run is recorded as partial, `none` as skipped.

**Nothing blocks a deploy because of evals.** The CLI warns (stale fingerprint, skipped or partial evals, CI on `main` not passing, GitHub's `main` differing from your clone) before a release, a rollback, a deploy and a site address change. `npm run portfolio -- check` shows the same warnings. A plain `git push` shows none, so run it before you push.

**Deploy ships GitHub's `main`, not your clone**, and a release or rollback rebuilds the site from it, while the evals run on your clone's files. So the CLI fetches `main` (it moves no branch or ref) and compares it with your working tree, uncommitted files included, over what shapes the chat and its evals: `content/assistant`, `packages/shared/src`, `tools/content/src`, `supabase/config.toml`, `supabase/functions`, `supabase/migrations`, `vercel.json`, `.github/workflows/deploy.yml` and `.github/actions` (tests and fixtures left out; the list is in `tools/platform/src/shipped.ts`). A difference, or a comparison that cannot be made (offline, `origin` is not your saved repo), is a warning. When the comparison can be made, a different `content/assistant/model.yaml` is more than that: **no command here starts the Deploy workflow** until `main` has your file. When it cannot be made, nothing knows whether your file differs, so there is only a warning.

## Chat provider and model

`content/assistant/model.yaml` holds the chat model, the eval judge and their prices (the spend cap counts with them). The providers are `anthropic`, `openai` and `openrouter`, all through the Vercel AI SDK. Claude cites with its native citations; the others cite with markers.

Change it with the `provider` step (menu: Settings, or `npm run portfolio -- provider` with flags). `--refresh-prices` takes today's prices from OpenRouter's public list; it never lowers a price unless you add `--allow-lower`.

**When you change the chat provider, set the new function secret BEFORE the commit is deployed**, or the live chat breaks: run the provider step, then the `secrets` step, then commit and push. Once the production secrets are set, a push to `main` that passes CI deploys by itself, so keep that order. The CLI never commits or pushes this for you. The guided setup asks you to do it when the `secrets` step has finished:

```sh
git add content/assistant/model.yaml
git commit -m "chore: choose the chat model"
git push origin HEAD:main            # the explicit target works whatever your local branch is called
```

With `openrouter`, every request sends `provider.data_collection: deny` and `provider.max_price` (your input and output prices from `model.yaml`). OpenRouter then uses no dearer upstream, so **a price that is too low, or no upstream that meets the data rule, stops the chat**.

## Environment variables

`.env.example` (committed) is a flat list of the names: live `NAME=` lines are required, `# NAME=` lines optional, blank is fine. **`.env.local` is for local work only.** Copy `.env.example` to the root `.env.local` (git-ignored). Quote values containing `#`, `$` or spaces. Never commit real values.

```sh
npm run env:sync                       # .env.local -> supabase/functions/.env (the local function's secrets only)
npm run env:sync -- --print function   # the names only, no write
npm run env:check                      # template vs code; old and browser-exposed names in your files (names only)
```

`env:sync` writes the key of the chat provider in `model.yaml`, `IP_HASH_SALT` and `ALLOWED_ORIGINS`. Never upload that file as production secrets. `env:check` names the replacement of any old name it finds.

| Variable | Secret? | In your `.env.local` |
| --- | --- | --- |
| `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `OPENROUTER_API_KEY` | secret | a key for local use, of the chat provider (**evals use it too** when there is no eval key) |
| `*_EVAL_API_KEY` (optional) | secret | a key used only for evals |
| `IP_HASH_SALT` | secret | any random string, 16+ characters |
| `ALLOWED_ORIGINS` | no | `http://localhost:5173` |
| `SUPABASE_URL` | no | for a local build or dev server run by hand: the API URL of the local stack |
| `SUPABASE_SERVICE_ROLE_KEY` | secret | the local stack's service key, for `eval --source active` (a local page build does not use it) |
| `SITE_URL` (optional) | no | unset |

**You keep no production values in a file.** The `secrets` step sets them straight on the platforms. In the guided setup and the menu it asks for hidden pastes; as a single command (`npm run portfolio -- secrets --yes`) it reads environment variables. A secret you pasted or generated earlier is kept unless you choose to replace it (`--replace <names>`); what comes from your projects (ids, URL, service key, site address) is written again each time.

| Where | What |
| --- | --- |
| GitHub environment `production`, secrets | `SUPABASE_ACCESS_TOKEN`, `SUPABASE_PROJECT_REF`, `SUPABASE_DB_PASSWORD`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `VERCEL_TOKEN`, `VERCEL_ORG_ID`, `VERCEL_PROJECT_ID` |
| GitHub environment `production`, variables | `SITE_URL`, `SUPABASE_POOLER_HOST` (the host of the Supabase session pooler; GitHub's runners need it because the direct database host is IPv6-only) |
| Vercel project, production | `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` (Sensitive), `SITE_URL` |
| Chat function | the chat provider's key, `IP_HASH_SALT`, `ALLOWED_ORIGINS` (the site origin) |

- The chat's address is derived from `SUPABASE_URL` at build time: `<SUPABASE_URL>/functions/v1/chat`. Nothing else of the env reaches the browser. With `SUPABASE_URL` unset the chat is off (contact card). A build with `CI` or `VERCEL` set fails unless `SUPABASE_URL` is an `https://` URL, so a missing variable cannot ship a site without the chat.
- `SITE_URL` is the canonical origin in `og:url`. Without it a Vercel build uses `VERCEL_PROJECT_PRODUCTION_URL`, then `VERCEL_URL`. To change your site's address, use the menu (Settings, Domain; as a single command, `npm run portfolio -- domain --domain <name> --yes` or `npm run portfolio -- domain --default --yes`): it updates GitHub, Vercel and the chat function together.
- `corpus` takes only the eval and chat keys from `.env.local`; `eval` loads the whole file; `db:seed-local` reads none of it.

## CI/CD (GitHub Actions)

| Workflow | When | What it does | Secrets |
| --- | --- | --- | --- |
| `ci.yml` | every PR, push to `main` | lint, typecheck, `pnpm test`, Deno check, e2e (builds the example site, no database), JS budget, a Windows job (`pnpm test`), a `forker` job (`pnpm test` again with a stand-in provider, models, `project_id` and ports, so no test depends on the shipped ones), and a `database` job (pgTAP and the chat function integration suite on a local Supabase stack) | none |
| `secret-scan.yml` | PR, push to `main`, Mondays, manual | gitleaks over the full history (`.gitleaks.toml` allows the synthetic fixtures of a few test files) | none |
| `deploy.yml` | after a green CI of the commit that is still the tip of `main`; manual | database migrations, the chat function, then (if a corpus is active) the site build and deploy with the Vercel CLI, then smoke tests | `production` environment |
| `cron.yml` | daily, manual | database maintenance: purges old chats, settles stale reservations, fails if no corpus is active or the project cannot be reached (the daily traffic also helps keep a Free-plan project awake) | `production` environment |

`deploy.yml` and `cron.yml` skip, with a notice, while the secrets they need are missing, so a fresh copy stays green. **Once all the GitHub secrets and `SUPABASE_POOLER_HOST` are set, every push to `main` that passes CI deploys to production.**

`vercel.json` turns Vercel's own Git deployments off, so there are no pull request preview deployments. You set no build settings in the Vercel dashboard.

The first time, the database has no tables and no active corpus. A deploy creates the tables and the function and skips the site; then release your corpus and deploy again. The guided setup walks you through it (`npm run portfolio -- deploy --yes` starts a deploy by hand). A deploy by hand takes `main` as GitHub has it: commit and push first (see "What is untested").

**When a deploy goes wrong.** A red CI never starts the Deploy workflow. It does not stop a corpus release or rollback: those still rebuild the site from `main` through the deploy hook (you only get a warning, and `--yes` goes on). For a flaky CI job, use "Re-run failed jobs"; if no deploy follows, run **Deploy** by hand. A deploy run by hand skips CI on purpose. There is no automatic rollback: revert the commit and push, or run **Deploy** from an older tag. Migrations apply before the function, so keep each migration compatible with the previous function (add first, remove in a later change). A failed smoke test leaves what was already deployed in place.

Known gap: some pixel-exact e2e layout checks are skipped on CI (Linux draws 15 px classic scrollbars) and run only locally.

## Local database (Supabase in Docker)

Migrations are in `supabase/migrations/`, pgTAP tests in `supabase/tests/`. The local stack runs in Docker (Docker Desktop on macOS and Windows); the first start pulls the images. It uses this project's own ports (`supabase/config.toml`; as shipped, API 55321 and database 55322). Keep them off the CLI's default `5432x` ports: another local stack there can answer instead, and database commands then reach its database.

**Check what listens first.** `db:start`, `db:reset`, `db:test`, `test:integration` and `record:sse` do not check whose database answers. Before you run them, look at what uses the ports (`lsof -nP -iTCP -sTCP:LISTEN` on macOS and Linux, `netstat -ano` on Windows, and `docker ps`): on 55321 and 55322 there should be nothing, or this project's containers. The chat preview and `db:seed-local` check this themselves (without `lsof` checks on Windows).

```sh
npm run db:start        # start the local stack
npm run db:reset        # ERASES the local database and re-applies the migrations (it uses port 55322)
npm run db:test         # the pgTAP files in supabase/tests/ (needs a clean database: db:reset first)
npm run db:seed-local   # activate the example corpus; add `-- --personal` for yours (evals recorded as skipped)
npm run db:stop         # stop the stack (data kept)
npx --no -- supabase status   # local URLs and keys (local only, never commit them)
```

Docker publishes these ports on all network interfaces, and the stack has a default password and well-known keys, so run `npm run db:stop` when you are done, above all on a network you do not trust.

- **Two clones or forks that keep `project_id = "portfolio"` count as one project** for the local preview and share its containers. To run two at once, change `project_id` and the ports in `supabase/config.toml` of one of them (keep every port off `5432x`; a test checks that).
- **Docker runtimes that forward ports over SSH** (for example Colima) are refused by the preview's port check, which accepts only Docker's own listeners.
- `pnpm db:test:concurrency` (parallel spend reservations against a running stack) is a bash script for contributors: macOS, Linux or WSL.

### Reading the active corpus

A deploy build and `eval --source active` read the view `public.active_corpus` over PostgREST with `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`. The loader runs at build time only (a `.server.ts` module), so the key stays out of the client bundle; `e2e/build-output.spec.ts` checks that. Migration `0006_revoke_anon_active_corpus.sql` leaves the view readable by `service_role` only, so `anon` reads nothing. There is no database connection string to set.

## Chat function

The chat endpoint is the Edge Function in `supabase/functions/chat/` (Deno). Its secrets (never `VITE_`-prefixed) are set by the `secrets` step, and the Deploy workflow deploys it.

- `ALLOWED_ORIGINS`: comma-separated exact origins (`https://www.example.com`), no wildcard, no trailing slash; `http://` only for `localhost`, `127.0.0.1` and `[::1]`.
- `SUPABASE_URL` and the service key are provided by the platform (the function reads `SUPABASE_SECRET_KEYS`, falling back to `SUPABASE_SERVICE_ROLE_KEY`).
- **Never set `ANTHROPIC_BASE_URL` in production** (it would redirect the paid key). Only the test harness sets it; the function accepts only loopback http URLs, refuses any non-empty value on the platform (`SB_REGION`), and treats an empty one as unset.
- A missing or invalid variable does not crash the worker: the first request gets `503 {"error":"server_misconfigured"}` and the log has `chat.startup_error` naming the variable (never its value). A missing provider key can also mean that the deployed `model.yaml` (the one on `main`) names another provider than the one whose key you set.
- `verify_jwt = false` comes from `supabase/config.toml`; the web app sends no Supabase key.

**Runtime limits** (docs, hosted): worker wall clock 150 s free / 400 s paid, request idle timeout 150 s (504), CPU 2 s per request (async I/O excluded), memory 256 MB. The turn limits (`LIMITS`: 90 s in total, 30 s without output (75 s before the first text on `openai` and `openrouter`), in-flight lock 120 s, 5 s heartbeat) sit inside them.

**Local smoke** (no model spend): `pnpm test:integration` serves the real function against a fake Anthropic server. **It erases the local database.** See [supabase/functions/chat/integration/README.md](supabase/functions/chat/integration/README.md).

### Local real-AI run

Real function, real provider key (**paid calls**), local database, web page in dev mode:

1. `npm run portfolio -- data` and write your `data/personal`.
2. Copy `.env.example` to `.env.local`. Set the chat provider's key (one for local use), `IP_HASH_SALT` and `ALLOWED_ORIGINS=http://localhost:5173`.
3. `npm run portfolio -- preview --chat --yes` (Docker must be running).

It starts the local stack if needed, checks that the database is this project's own, makes your corpus active there, writes `supabase/functions/.env`, then serves the function and the page. It never resets a database. Ctrl+C stops the page and the function; the database keeps running until `npm run db:stop`.

For this the page proxies `/functions/v1/` to a loopback `SUPABASE_URL` and adds `cf-connecting-ip` (dev only, not `build` or `preview`; code: `apps/web/dev/functionsDevProxy.ts`). With a loopback `SUPABASE_URL` the dev server must not use a non-loopback `--host`, or it fails to start. With a remote one there is no proxy. A hand-run `functions serve` answers behind a local gateway that replaces the CORS headers with `*`; the hosted one does not.

## Development

Contributor commands use `pnpm` (several scripts call it themselves). Install the version `package.json` pins:

```sh
npm install --global --allow-scripts=pnpm pnpm@12.16.1
pnpm install
pnpm test               # unit tests, `env:check --template-only`, `content:check --example`, `icons:check`
pnpm lint
pnpm typecheck
pnpm build
pnpm deno:check         # type-checks the Edge Function under Deno (needs Deno)
pnpm test:integration   # chat function end to end on the local stack with a fake Anthropic server
pnpm record:sse         # re-records apps/web/e2e/fixtures/*.sse from the real function
```

`pnpm test:integration` and `pnpm record:sse` need Docker and **erase the local database** (read "Check what listens first" above). They need no secrets and make no model calls.

Tests do not depend on your choice of provider, model, `project_id` or ports. In Vitest, the generated model config is replaced by a Claude fixture (`packages/shared/vitest.fixture-model.ts`), and temp clones get fixture files; a test about your configuration reads your file itself.

## Web app (`apps/web`)

React Router 8 in framework mode, prerendered to static HTML at build time (`ssr: false`, `prerender: ['/']`), Vite, Tailwind v4. The commands below need `pnpm` (see Development).

The build picks the corpus from where it runs (`app/content/load.server.ts`):

- **A deploy build** (`VERCEL` set: on Vercel, or `vercel build` in the Deploy workflow) reads the active corpus version from the database, so the page and the chat show the same version. It fails without one.
- **Every other build** (your machine, CI) reads `data/personal/corpus`, else the fictional `data/example/corpus`, and never the database.
- `--mode example-corpus` always uses the example (e2e and the game scripts do this); a deploy build refuses it.

The content is read once per build, so the prerendered HTML and its `.data` file come from the same version. The dev server reads it again on every request. The web app reads the root `.env.local` (`envDir`); only `VITE_*` reaches the browser, and the loader takes only `SITE_URL`, `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` from it (`apps/web/dev/rootEnv.ts`); process env wins. The site's text (`content/assistant/ui-copy.yaml`) and the fun facts come from the generated modules of `content:build`.

```sh
pnpm -F @portfolio/web dev                                   # dev server
pnpm -F @portfolio/web build --mode example-corpus           # the example site, prerendered into apps/web/build/client
pnpm -F @portfolio/web preview                               # serve that build
pnpm -F @portfolio/web size                                  # gzipped initial JS of index.html vs the 130 KB budget (after a build)
pnpm -F @portfolio/web game:measure                          # regenerate the game's layout fixtures from the built example page (game:measure:check: fail when stale)
pnpm icons                                                   # regenerate apps/web/public/icons.svg from app/ui/icons/icons.config.ts (icons:check: fail when stale; `pnpm test` runs it)
pnpm -F @portfolio/web game:report [--strict]                # the game's gap report (below)
pnpm -F @portfolio/web exec playwright install chromium      # once
pnpm e2e                                                     # builds the example site, serves it, runs Playwright + axe
```

The slime game uses the page as its level: every visible element is a platform at its ink bounds, and one collectible per content section (id `<section>:0`) floats about one jump above a platform near the top of that section. The automatic stepping stones (`ensureClimbable`) are **off** (`createGame(..., { autoStones: true })` turns them on). `pnpm -F @portfolio/web game:report` is for designing stones once the content is final: it builds the example page (or, with `--url <served page>`, uses one already served), loads it at 768, 1024 and 1440 px (and 1024/1440 with the chat panel open), builds the game's world as the game does, and prints (a) the platform count, (b) every spot where climbing back is impossible (nothing within 0.8 jump heights above: section id, element text, page y, rise to the nearest platform above), and (c) every collectible and whether real jump physics can reach it. It exits 0; with `--strict` it exits 1 when a collectible is unreachable. Logic: `app/game/gapReport.ts`.

**Chat UI.** The ask section, ask buttons and chips are prerendered and tiny; they only talk to `app/chat/openStore.ts`. The chat itself (`ChatRoot` and below: `useChat`, zod, the dialog library) is a separate chunk, loaded with `React.lazy` on first open and prefetched on hover, focus or touch of an opener; `pnpm -F @portfolio/web size` reports it separately, outside the 130 KB budget. One chat instance lives in that chunk for the whole session and stays mounted when the panel is closed. Desktop (>= 1024px) is a non-modal `<aside>` that pushes the page; below that it is a modal full-screen sheet with a `#chat` history entry so Back closes it.

**UI primitives and the `/__ui` showcase.** `app/ui/` holds the pixel-style primitives (`Button`, `Chip`, `Input`/`Textarea`, `Sheet`; styling in `app/ui/pixel.css`, config for the shadcn CLI in `components.json`). The `Sheet` is the only module that imports the dialog library (Radix); the prerendered page never imports it, so the chat UI loads it lazily on first open. `/__ui` shows every primitive in every state and is a **test route**: it exists only when `UI_SHOWCASE=1`.

```sh
UI_SHOWCASE=1 pnpm -F @portfolio/web dev --mode example-corpus   # bash or zsh; open http://localhost:5173/__ui
```

`pnpm e2e` builds twice (fake `SUPABASE_URL` `http://127.0.0.1:<port>/__fake-supabase`, whose `/functions/v1/chat` is answered with `page.route`): the production site (`build/`, port 4173, all specs except the ones below) and a showcase build (`UI_SHOWCASE=1`, `build-showcase/`, port 4174, only `e2e/ui.spec.ts` and `e2e/game.spec.ts`). It then starts the `react-router dev` server on port 4175 (**React StrictMode on**, project `dev`, only `e2e/chat-dev.spec.ts`: a chip click and a typed question each send exactly one request; production builds have no StrictMode double effects, so only this project sees that class of bug). The production build is asserted to contain no `/__ui` page or showcase code, and its dialog library only inside the lazy chat chunk. `UI_SHOT_DIR=<dir> pnpm e2e` also writes the primitive screenshots there.
