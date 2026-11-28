# Development

For contributors, and for owners who want to run the database, the chat function or the tests on their own machine.

The repository is a pnpm monorepo: a prerendered site on Vercel, and a database and chat function on Supabase.

## Contributor commands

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

`pnpm test:integration` and `pnpm record:sse` need Docker and **erase the local database** (read [Check what listens first](#check-what-listens-first) below). They need no secrets and make no model calls.

Tests do not depend on your choice of provider, model, `project_id` or ports. In Vitest, the generated model config is replaced by a Claude fixture (`packages/shared/vitest.fixture-model.ts`), and temp clones get fixture files; a test about your configuration reads your file itself.

## Local database (Supabase in Docker)

Migrations are in `supabase/migrations/`, pgTAP tests in `supabase/tests/`. The local stack runs in Docker (Docker Desktop on macOS and Windows); the first start pulls the images. It uses this project's own ports (`supabase/config.toml`; as shipped, API 55321 and database 55322). Keep them off the CLI's default `5432x` ports: another local stack there can answer instead, and database commands then reach its database.

### Check what listens first

`db:start`, `db:reset`, `db:test`, `test:integration` and `record:sse` do not check whose database answers. Before you run them, look at what uses the ports (`lsof -nP -iTCP -sTCP:LISTEN` on macOS and Linux, `netstat -ano` on Windows, and `docker ps`): on 55321 and 55322 there should be nothing, or this project's containers. The chat preview and `db:seed-local` check this themselves (without `lsof` checks on Windows).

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

**Local smoke** (no model spend): `pnpm test:integration` serves the real function against a fake Anthropic server. **It erases the local database.** See [supabase/functions/chat/integration/README.md](../supabase/functions/chat/integration/README.md).

### Local real-AI run

Real function, real provider key (**paid calls**), local database, web page in dev mode:

1. `npm run portfolio -- data` and write your `data/personal`.
2. Copy `.env.example` to `.env.local`. Set the chat provider's key (one for local use), `IP_HASH_SALT` and `ALLOWED_ORIGINS=http://localhost:5173`.
3. `npm run portfolio -- preview --chat --yes` (Docker must be running).

It starts the local stack if needed, checks that the database is this project's own, makes your corpus active there, writes `supabase/functions/.env`, then serves the function and the page. It never resets a database. Ctrl+C stops the page and the function; the database keeps running until `npm run db:stop`.

For this the page proxies `/functions/v1/` to a loopback `SUPABASE_URL` and adds `cf-connecting-ip` (dev only, not `build` or `preview`; code: `apps/web/dev/functionsDevProxy.ts`). With a loopback `SUPABASE_URL` the dev server must not use a non-loopback `--host`, or it fails to start. With a remote one there is no proxy. A hand-run `functions serve` answers behind a local gateway that replaces the CORS headers with `*`; the hosted one does not.

## Web app (`apps/web`)

React Router 8 in framework mode, prerendered to static HTML at build time (`ssr: false`, `prerender: ['/']`), Vite, Tailwind v4. The commands below need `pnpm` (see [Contributor commands](#contributor-commands)).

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
