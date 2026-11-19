# Portfolio

Personal portfolio site with a chat assistant that answers questions about Tan, grounded in a versioned corpus. A pnpm monorepo.

## Licence

- **Code** is released under the [MIT License](LICENSE).
- **Personal content** is **all rights reserved** and is not covered by the MIT License. This includes my name, photo, writing, corpus content, pixel art, and the curation of the fun-fact list. Please do not republish it.

## Development

Requires Node 26 and pnpm (version pinned in `package.json`).

```sh
pnpm install
pnpm test
pnpm lint
pnpm typecheck
pnpm build
```

Copy `.env.example` to `.env.local` and fill in values locally (see "Environment variables" below). Never commit real values.

### Testing

```sh
pnpm test               # unit tests, `pnpm env:check --template-only` and `pnpm content:check --example`; the integration suite is skipped
pnpm deno:check         # type-checks the Edge Function under Deno (needs Deno installed)
pnpm test:integration   # chat function end to end on the local stack with a fake Anthropic server (~90 s)
pnpm record:sse         # re-records apps/web/e2e/fixtures/*.sse from the real function (~25 s)
```

`pnpm test:integration` and `pnpm record:sse` **wipe the local database** (`db:reset`), start the local stack if it is not running (and stop it again if they started it), and need no secrets and make no Anthropic calls. Details: `supabase/functions/chat/integration/README.md`.

## Content

Two folders hold everything that is text rather than code. `content/` is the app's text (the assistant's prompt, the site and chat copy, the game's fun facts): committed, optional to tweak, see [content/README.md](content/README.md). `data/` is about a person: your git-ignored `data/personal` (corpus and eval cases; start with `cp -r data/example data/personal`) and the committed fictional `data/example`, see [data/README.md](data/README.md).

```sh
pnpm content:build              # validate content/ and data/example, write the git-ignored generated/ modules
pnpm content:check              # check data/personal (a missing or invalid file is listed with its fix)
pnpm content:check --example    # check the committed example (run by `pnpm test`)
pnpm content:check --release    # also require data/personal/checks (run by `pnpm corpus release`)
```

`dev`, `build`, `test`, `typecheck`, `deno:check`, `e2e`, `game:measure`, `eval` and `corpus` run `content:build` first (npm pre-hooks, so `pnpm -F ... <script>` works too); the dev server also rebuilds when `content/` changes. **CI and deploy steps must run `pnpm content:build` first**: the Edge Function imports the generated prompt, and anything that calls a tool directly skips the hooks.

## Environment variables

`.env.example` (committed) is a flat list of standard names: live `NAME=` lines are required, `# NAME=` lines optional, blank is fine (the function treats an empty `ANTHROPIC_BASE_URL` as unset). Copy it to the root `.env.local` (git-ignored); the table below says what each value is. Production function secrets live in `.env.prod.local`.

```sh
cp .env.example .env.local
pnpm env:sync                   # .env.local -> supabase/functions/.env (function secrets only)
pnpm env:sync --target prod     # .env.prod.local -> supabase/functions/.env.prod
pnpm env:sync --print function  # names only, no write (add --target prod)
pnpm env:check                  # template vs code; old and browser-exposed names in your files (names only)
```

`pnpm test` runs `env:check --template-only`. Quote values containing `#`, `$` or spaces (`'postgresql://u:p#ss@host/db'`).

Prod function secrets: fill `.env.prod.local`, run `pnpm env:sync --target prod` (refuses http/localhost origins, the local salt, any `ANTHROPIC_BASE_URL`), then `pnpm supabase secrets set --env-file supabase/functions/.env.prod`. Never upload `supabase/functions/.env`.

| Variable | Secret? | Local (root `.env.local`) | Prod (where set) |
| --- | --- | --- | --- |
| `ANTHROPIC_API_KEY` | secret | your own dev key | `.env.prod.local` -> `pnpm env:sync --target prod` -> `supabase secrets set --env-file supabase/functions/.env.prod` |
| `IP_HASH_SALT` | secret | any random string, 16+ chars | a different random string, same flow |
| `ALLOWED_ORIGINS` | no | `http://localhost:5173` | the exact https site origin, same flow |
| `SUPABASE_URL` | no | API URL of `pnpm supabase status`; a loopback one also makes `vite dev` proxy the functions; the chat base `<SUPABASE_URL>/functions/v1` is derived from it | Vercel env and GitHub Actions secret (functions get it from the platform) |
| `SUPABASE_SERVICE_ROLE_KEY` | secret | service-role/secret key of `pnpm supabase status` | Vercel env (build, server side only) and GitHub Actions secret (functions get it from the platform) |
| `ANTHROPIC_EVAL_API_KEY` (optional) | secret | your own key | your `.env.local` only: evals run on your machine, no workflow uses it |
| `SITE_URL` (optional) | no | unset | Vercel env (Production): the canonical origin baked into `og:url` at build time. Without it the build uses Vercel's `VERCEL_PROJECT_PRODUCTION_URL`, which is the SHORTEST custom domain, so set it whenever your primary domain is not that one (for example `www` primary with the apex redirecting). Rebuild after changing it |
| `CORPUS_SOURCE` (optional) | no | `example` | Vercel env: `active-required` from day one (CI and Vercel refuse `example`) |
| `PREVIEW_ORIGIN_PATTERN` (optional) | no | unset | `^https://<project>-[a-z0-9-]+-<team>\.vercel\.app$`, via `env:sync` |
| `VERCEL_DEPLOY_HOOK_URL` (optional) | secret | unset | your `.env.local` only: `corpus release` and `corpus activate` call it, no workflow does |
| `SUPABASE_ACCESS_TOKEN`, `SUPABASE_PROJECT_REF` (CI only, not in the template) | secret / no | not set | GitHub Actions |

- The chat base is derived from `SUPABASE_URL` at build time: the client calls `<SUPABASE_URL>/functions/v1/chat` (injected as a compile-time constant by `vite.config.ts`; nothing else of the env reaches the bundle). In `vite dev` with a loopback `SUPABASE_URL` it calls same-origin `/functions/v1/chat` through the proxy. With `SUPABASE_URL` unset the chat is off (contact card). A build with `CI` or `VERCEL` set fails unless `SUPABASE_URL` is an absolute `https://` URL, so a missing or mistyped variable cannot ship a site without the chat (there is no opt-out; locally an `http://` value is fine).
- Old names (`VITE_CHAT_ENDPOINT`, `CHAT_DEV_PROXY_TARGET`, `CORPUS_REQUIRE_ACTIVE`, `ANTHROPIC_BASE_URL`, `SUPABASE_INTEGRATION`, `LOCAL_API_URL`, `SUPABASE_PUBLISHABLE_KEY`, `VITE_FUNCTIONS_URL`, `VITE_FUNCTIONS_REGION` and the old read-only database URL of the corpus reader): `pnpm env:check` names the replacement.
- `pnpm corpus` and `pnpm eval` load the whole `.env.local`; `pnpm db:seed-local` reads none of it. `pnpm eval --source active` (CI included) and `--source version:<id>` read `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`.

## Web app (`apps/web`)

React Router 8 in framework mode, prerendered to static HTML at build time (`ssr: false`, `prerender: ['/']`), Vite, Tailwind v4. The page is built from the corpus: the build-time loader (`app/content/load.server.ts`) reads either the fictional example corpus (`data/example/corpus`) or the active corpus version, so the page and the chat bot show the same version. The site's text (`content/assistant/ui-copy.yaml`) and the game's fun facts are read from the generated modules of `pnpm content:build` (see Content).

```sh
pnpm -F @portfolio/web dev                                   # dev server; without a database use the example corpus:
CORPUS_SOURCE=example pnpm -F @portfolio/web dev             # (or put CORPUS_SOURCE=example in the root .env.local)
CORPUS_SOURCE=example pnpm -F @portfolio/web build           # prerendered site in apps/web/build/client
pnpm -F @portfolio/web preview                               # serve that build
pnpm -F @portfolio/web size                                  # gzipped initial JS of index.html vs the 130 KB budget (after a build)
pnpm -F @portfolio/web game:measure                          # regenerate the game's layout fixtures from the built example page (game:measure:check: fail when stale)
pnpm icons                                                   # regenerate apps/web/public/icons.svg (the icon sprite) from app/ui/icons/icons.config.ts (icons:check: fail when stale; `pnpm test` runs it)
pnpm -F @portfolio/web game:report [--strict]                # the game's gap report (below)
pnpm exec playwright install chromium                        # once (from apps/web, or `pnpm -F @portfolio/web exec ...`)
pnpm e2e                                                     # builds with CORPUS_SOURCE=example, serves it, runs Playwright + axe
```

The slime game (D33) uses the page as its level: every visible element is a platform at its ink bounds, and one collectible per content section (id `<section>:0`) floats about one jump above a platform near the top of that section. The automatic stepping stones (`ensureClimbable`) are **off** (`createGame(..., { autoStones: true })` turns them on). `pnpm -F @portfolio/web game:report` is for designing stones once the content is final: it builds the example page (or, with `--url <served page>`, uses one already served), loads it at 768, 1024 and 1440 px (and 1024/1440 with the chat panel open), builds the game's world as the game does, and prints (a) the platform count, (b) every spot where climbing back is impossible (nothing within 0.8 jump heights above: section id, element text, page y, rise to the nearest platform above), and (c) every collectible and whether real jump physics can reach it. It exits 0; with `--strict` it exits 1 when a collectible is unreachable. Logic: `app/game/gapReport.ts`.

- `CORPUS_SOURCE`: `example` (`data/example/corpus`; `fixtures` was renamed and fails fast), `active` (no URL or version builds the fallback page with a warning: the profile of `data/personal/corpus` if it exists, else of the example) or `active-required` (that fails the build). Empty means `active`, or `active-required` on CI and Vercel, which also refuse `example` and the example-profile fallback (they never have `data/personal`). `CORPUS_REQUIRE_ACTIVE` is gone and fails fast. A database error or invalid corpus fails the build on `CI`/`VERCEL` or `active-required`.
- The page content is read once per build (the loader result is memoised), so the prerendered HTML and its `.data` file always come from the same corpus version.
- The web app reads the root `.env.local` (`envDir`); only `VITE_*` reaches the browser. The loader takes `CORPUS_SOURCE`, `SITE_URL`, `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` from it by name (`apps/web/dev/rootEnv.ts`); process env wins.
- `apps/web/public/og.png` (1200 x 630) is the link-preview image and carries the owner's name: replace it in your own copy. Its tags are added only when the build knows the site URL (`SITE_URL`, or Vercel's).
- `apps/web/public/resume.pdf` is the owner's file and is not in the repo yet; the hero's Resume link is hidden until it exists (restore it by reverting the commit that hid it).

**Chat UI.** The ask section, ask buttons and chips are prerendered and tiny; they only talk to `app/chat/openStore.ts`. The chat itself (`ChatRoot` and below: `useChat`, zod, the dialog library) is a separate chunk, loaded with `React.lazy` on first open and prefetched on hover, focus or touch of an opener; `pnpm size` reports it separately, outside the 130 KB budget. One chat instance lives in that chunk for the whole session and stays mounted when the panel is closed. Desktop (>= 1024px) is a non-modal `<aside>` that pushes the page; below that it is a modal full-screen sheet with a `#chat` history entry so Back closes it.

**UI primitives and the `/__ui` showcase.** `app/ui/` holds the pixel-style primitives (`Button`, `Chip`, `Input`/`Textarea`, `Sheet`; styling in `app/ui/pixel.css`, config for the shadcn CLI in `components.json`). The `Sheet` is the only module that imports the dialog library (Radix); the prerendered page never imports it, so the chat UI loads it lazily on first open. `/__ui` shows every primitive in every state and is a **test route**: it exists only when `UI_SHOWCASE=1`.

```sh
UI_SHOWCASE=1 CORPUS_SOURCE=example pnpm -F @portfolio/web dev   # open http://localhost:5173/__ui
```

`pnpm e2e` builds twice (fake `SUPABASE_URL` `http://127.0.0.1:<port>/__fake-supabase`, whose `/functions/v1/chat` is answered with `page.route`): the production site (`build/`, port 4173, all specs except `e2e/ui.spec.ts` and `e2e/chat-dev.spec.ts`) and a showcase build (`UI_SHOWCASE=1`, `build-showcase/`, port 4174, only `e2e/ui.spec.ts`), then starts the `react-router dev` server on port 4175 (**React StrictMode on**, project `dev`, only `e2e/chat-dev.spec.ts`: a chip click and a typed question each send exactly one request; production builds have no StrictMode double effects, so only this project sees that class of bug). The production build is asserted to contain no `/__ui` page or showcase code, and its dialog library only inside the lazy chat chunk. `UI_SHOT_DIR=<dir> pnpm e2e` also writes the primitive screenshots there.

### CI/CD (GitHub Actions) and setting up your own copy

| Workflow | When | What it does | Secrets |
| --- | --- | --- | --- |
| `ci.yml` | every PR, push to `main` | lint, typecheck, `pnpm test`, Deno check, e2e (builds the example site, no database), initial JS budget, the game layout fixtures check (`game:measure:check`), and a `database` job (pgTAP and the chat function integration suite on a native local Supabase stack, no Docker) | none |
| `secret-scan.yml` | PR, push, Mondays, manual | gitleaks over the full history (`.gitleaks.toml` allows the synthetic fixtures of four test files) | none |
| `deploy.yml` | starts when `ci.yml` finishes on `main` and runs only if it was green for the commit that is still the tip of `main` (every such push, so nothing is missed when an earlier one was red); manual | `db push`, then `pnpm corpus fingerprint-check` (blocks a prompt/model change that has no passing eval), then deploys the `chat` function, then two smoke tests (a disallowed origin gets 403; with the `SITE_URL` variable set, the site origin gets the CORS header back) | production environment |
| `cron.yml` | daily, manual | `pnpm corpus maintenance`: purges chats older than the retention, settles stale reservations, fails if no corpus is active or the project is paused (also keeps a Free-plan project awake) | production environment |

No workflow runs a paid eval: evals run on your machine (`pnpm corpus release`, `pnpm corpus recheck`, see "Eval fingerprint").

**Secrets** are read from a GitHub Environment named `production` (Settings > Environments). `deploy.yml` and `cron.yml` check that they exist first and skip, with a notice, when they do not, so a fork or template copy stays green. 

| Secret | Where to get it |
| --- | --- |
| `SUPABASE_ACCESS_TOKEN` | Supabase Dashboard > Account > Access Tokens (a personal token the CLI uses to push migrations and deploy functions) |
| `SUPABASE_PROJECT_REF` | the id in the project's dashboard URL |
| `SUPABASE_DB_PASSWORD` | the database password you chose when creating the project (reset it under Project Settings > Database if lost) |
| `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` | Project Settings > API (the secret key; used by the fingerprint check and the cron) |

Two **variables** (not secrets) go in the same environment: `SITE_URL`, the exact site origin (`https://www.example.com`, no trailing slash; the second smoke test is skipped while it is unset), and `SUPABASE_POOLER_HOST`, the host of Dashboard > Connect > Session pooler (for example `aws-1-<region>.pooler.supabase.com`). GitHub's runners have no IPv6 and the direct database host is IPv6-only, and Supabase CLI v3 stores nothing on CI (`link` is frozen), so `deploy.yml` builds the IPv4 pooler URL itself from the project ref, the password and this host.

**Your own copy, in order:** create a Supabase project; create the `production` environment with its five secrets and the `SUPABASE_POOLER_HOST` variable; run the **Deploy** workflow once from the Actions tab (it applies the migrations, then stops at the eval fingerprint gate because no corpus is active yet: that is expected; it needs no `supabase link`); write `data/personal`, then `pnpm corpus import` and `pnpm corpus release <draftId>` (with `SUPABASE_URL` and the service key pointed at the hosted project) and set the function secrets (see "Chat function"); re-run **Deploy**, which now passes the gate and deploys the function; create a Vercel project from the repo: root directory = repo root, install `pnpm install`, build `pnpm content:build && pnpm -F @portfolio/web build`, output `apps/web/build/client`, framework preset Other, env `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` (Sensitive) and `CORPUS_SOURCE=active-required`; and add a Vercel deploy hook as `VERCEL_DEPLOY_HOOK_URL` in your `.env.local` so `corpus release` rebuilds the site. Pushing a prompt or model change makes the deploy fail the fingerprint check until you run `pnpm corpus recheck`; then run **Deploy** by hand.

**When a deploy goes wrong.** A red CI never deploys. A flaky CI job: use Re-run failed jobs; if no deploy follows, run **Deploy** by hand. An urgent fix: run **Deploy** by hand from the Actions tab (it skips CI on purpose). There is no automatic rollback: revert the commit and push, or run **Deploy** from an older tag. Migrations apply before the function, so keep each migration compatible with the previous function (add first, remove in a later change); a failed gate or smoke test leaves the migrations applied.

Known gaps: 8 pixel-exact e2e layout checks are skipped on CI (Linux draws 15 px classic scrollbars, macOS none) and still run locally.

## Database (Supabase, local, no Docker)

Migrations are in `supabase/migrations/`, pgTAP tests in `supabase/tests/`. The local stack runs as native processes (no Docker) via the experimental `stack` backend (`[experimental] stack = true` in `supabase/config.toml`); it needs macOS on Apple silicon or Linux and downloads service archives on first start.

```sh
pnpm db:start   # start the local stack (first run downloads the services)
pnpm db:test    # run every pgTAP file in supabase/tests/ (needs a clean DB: db:reset first, db:seed-local makes it fail)
pnpm db:reset   # drop the local database and re-apply migrations
pnpm db:stop    # stop the stack (data kept; runs on dynamic ports)
pnpm supabase status --env   # local URLs and dev keys (local only, never commit them)
```

`supabase/supabase.lock` pins the service versions and is committed; `supabase/.temp` and the native data dir (`~/.supabase/stacks/`) are not. Do not commit the lock after running `supabase link`: `link` rewrites the pins to the hosted versions and adds a `linked` block, and a local database created on older versions then refuses to start (`git checkout -- supabase/supabase.lock` undoes it).

### Reading the active corpus

The site build and `pnpm eval --source active` read the view `public.active_corpus` (`version_id`, `content_hash`, `slug`, `type`, `title`, `url`, `frontmatter`, `body` of the active version) over PostgREST with `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`. The loader runs at build time only (a `.server.ts` module), so the key stays out of the client bundle; `e2e/build-output.spec.ts` checks that. Migration `0006_revoke_anon_active_corpus.sql` revokes `anon`'s `select` on the view (granted by `0005`) and grants it to `service_role` only, so `anon` reads nothing. There is no database password and no connection string to set. Take both values from the Supabase Dashboard (Project Settings > API) for Vercel and GitHub Actions, and from `pnpm supabase status` locally.

### Eval fingerprint (what the live corpus was evaluated against)

A passing eval is recorded against a fingerprint: the corpus `content_hash` plus the chat request the function sends (system prompt, tool schema, model, max tokens, effort, document formatting; `packages/shared/src/chat/fingerprint.ts`). `pnpm corpus release` records it with the pass.

- After you change the prompt, tools, chat config or model, the stored fingerprint is stale. `pnpm corpus recheck [--max-cost <usd>]` re-runs the full eval on the ACTIVE corpus and, only on a pass, records the new fingerprint (same content: no activation, no deploy hook). It needs `ANTHROPIC_EVAL_API_KEY` and costs about the same as a release.
- `pnpm corpus fingerprint-check` is free (it reads the database, makes no model call) and exits 1 unless the active version has a passing eval for today's fingerprint. The deploy workflow runs it before deploying the function.
- A pass recorded through the old 3-argument `record_eval_pass` has no fingerprint and can never satisfy the check. There is no command that records a fingerprint without running the eval.

## Chat function: secrets & deploy

The chat endpoint is the Edge Function in `supabase/functions/chat/` (Deno). Its code is checked with `pnpm deno:check` (needs Deno) and tested with `pnpm test`.

**Secrets** (never `VITE_`-prefixed): production values come from `.env.prod.local`, not the local file.

```sh
pnpm env:sync --target prod
pnpm supabase secrets set --env-file supabase/functions/.env.prod
```

- `ALLOWED_ORIGINS`: comma-separated exact origins (`https://tan.dev`), no wildcard, no trailing slash; `http://` only for `localhost`, `127.0.0.1` and `[::1]`.
- `PREVIEW_ORIGIN_PATTERN` is optional (unset means no preview origins). When set it must be EXACTLY `^https://<project>-[a-z0-9-]+-<team>\.vercel\.app$` with literal lower-case slugs, e.g. `^https://myproject-[a-z0-9-]+-myteam\.vercel\.app$`. The function parses that text and rebuilds the matcher itself (the string is never compiled), so alternation, lookaheads, `.*` or a different middle part are rejected at startup (503 `server_misconfigured`).
- `SUPABASE_URL` and the service key are provided by the platform (the function reads `SUPABASE_SECRET_KEYS`, falling back to `SUPABASE_SERVICE_ROLE_KEY`); secret names cannot start with `SUPABASE_`.
- **Never set `ANTHROPIC_BASE_URL` in production** (it would redirect the paid key). Only the test harness sets it; the function accepts only loopback http URLs, refuses any non-empty value on the platform (`SB_REGION`), and treats an empty one as unset.
- A missing or invalid variable does not crash the worker: the first request gets `503 {"error":"server_misconfigured"}` and the log has `chat.startup_error` naming the variable (never its value).

**Deploy:** `pnpm supabase functions deploy chat` (the function's `verify_jwt = false` comes from `supabase/config.toml`; the web app sends no Supabase key).


**Runtime limits** (docs, hosted): worker wall clock 150 s free / 400 s paid, request idle timeout 150 s (504), CPU 2 s per request (async I/O excluded), memory 256 MB. The turn limits (`LIMITS.modelTotalTimeoutMs` 90 s, in-flight lock 120 s, 5 s heartbeat) sit inside them.

**Local smoke** (no Anthropic spend): `pnpm db:start && pnpm db:reset`, import and release a corpus (the eval gate needs a passing `record_eval_pass`), then serve the function with an env file (outside the repo) holding the variables above plus `ANTHROPIC_BASE_URL` pointing at a local fake Anthropic server: `pnpm supabase functions serve chat --env-file <file outside the repo>` (the CLI supplies `SUPABASE_URL` and the keys). Call it with `curl -N -H 'Origin: http://localhost:5173' -H 'cf-connecting-ip: 127.0.0.1' -H 'content-type: application/json' -d '{"sessionId":"<uuid v4>","message":"..."}'` (no gateway locally, so add the client-IP header by hand). `pnpm db:start` excludes the functions service on purpose.

### Local real-AI run

Real function, real Anthropic key (**paid calls**), local database, web app in dev mode. When `SUPABASE_URL` is a loopback http origin, `vite dev` proxies `/functions/v1/` to it and adds `cf-connecting-ip` (dev only, not `build` or `preview`).

1. `cp .env.example .env.local`; set `ANTHROPIC_API_KEY`, `IP_HASH_SALT`, `ALLOWED_ORIGINS`, `SUPABASE_URL` (the API URL of `pnpm supabase status`) and `SUPABASE_SERVICE_ROLE_KEY` (its service-role/secret key), so the page also reads the local active corpus.
2. `pnpm env:sync`
3. `pnpm db:start`, then `pnpm db:seed-local` (the example corpus, `data/example/corpus`) or `pnpm db:seed-local --personal` (your `data/personal/corpus`, to preview your own content; local only, production still needs `pnpm corpus release`).
4. `pnpm supabase functions serve chat`
5. `pnpm -F @portfolio/web dev`, open http://localhost:5173.

The dev server must not use `--host` with a loopback `SUPABASE_URL`; otherwise startup fails. A remote `SUPABASE_URL` in dev starts no proxy (the chat calls `<SUPABASE_URL>/functions/v1/chat` directly). Code: `apps/web/dev/functionsDevProxy.ts`.

**Pre-launch gate (deployed verification, do before the site points at the function):**

1. Forged-header echo: deploy a throwaway function that returns which of `cf-connecting-ip`, `x-real-ip`, `x-forwarded-for` it receives (values only in the response to your own curl, never logged); send all three forged and confirm `cf-connecting-ip` is your real address. Delete the function afterwards.
2. Repeat from a second network (phone hotspot): the observed address differs and matches that network's public IP (IPv6: expect the `/64` identity).
3. Send 11 requests within an hour while rotating forged `x-forwarded-for` / `x-real-ip` / `cf-connecting-ip` (valid Origin, fresh session ids): the 11th must be a `rate_limited` notice (`LIMITS.ipPerHour` is 10).
4. `curl -i` a preflight and a POST with an allowed Origin: exactly one `Access-Control-Allow-Origin`, equal to that origin (not `*`, not duplicated by the gateway); a disallowed Origin gets 403 without one.
5. Start a stream and kill the client mid-answer: the model call aborts, the partial turn is saved incomplete, `finish` ran once and the spend entry is settled.
6. A stream longer than a minute is not cut by the gateway.
7. Confirm `daily_maintenance(7, 10)` is scheduled and ran once (its JSON result has `purged` and `stale_settled`).
8. After deploying with secrets, a POST from an allowed origin must return an SSE stream (`text/event-stream`), not `503 {"error":"server_misconfigured"}`: that proves the environment is valid AND the code bundled.

**Bundling check (the function imports `@portfolio/shared/chat` from outside `supabase/functions/`, which imports the git-ignored generated prompt `packages/shared/src/generated/prompt.ts`: run `pnpm content:build` before every deploy, and in CI before the deploy step).** Before the real deploy, deploy `chat` to a scratch project with NO secrets set. Any request must answer `503 {"error":"server_misconfigured"}` with a `chat.startup_error` log: that proves the module graph, including the generated prompt, bundled and loaded (a missing generated file shows as an import error). A `BOOT_ERROR`, `LOAD_FUNCTION_ERROR` or import error in the logs means the bundle is broken. Also check the bundled size is under the 20 MB function limit. If the CLI cannot bundle the out-of-folder import, fall back to: (a) vendoring the shared chat code under `supabase/functions/_shared/chat/` with a copy script (include `generated/prompt.ts`, so run `pnpm content:build` first) and a CI step that fails when the copy differs from `packages/shared/src`, pointing `deno.json` at the copy; or (b) pre-bundling with `deno bundle` and deploying the single file.

