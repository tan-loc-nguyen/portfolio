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

`dev`, `build`, `test`, `typecheck`, `deno:check`, `e2e`, `game:measure`, `eval` and `corpus` run `content:build` first (npm pre-hooks, in the root and in each package, so `pnpm -F ... <script>` works too); the dev server also rebuilds when a file in `content/` changes. **CI and deploy steps must run `pnpm content:build` first**: the Edge Function imports the generated prompt, and anything that calls a tool directly skips the hooks.

## Environment variables

`.env.example` (committed) lists the variables in `# ====` blocks per consumer (FUNCTION RUNTIME, WEB BUILD, CI/CD, LOCAL ONLY): live `NAME=` lines are required, `# NAME=` lines optional, blank is fine (the function treats an empty `ANTHROPIC_BASE_URL` as unset). Copy it to the root `.env.local` (git-ignored); the table below says what each value is. Production function secrets live in `.env.prod.local`.

```sh
cp .env.example .env.local
pnpm env:sync                   # .env.local -> supabase/functions/.env (function variables only)
pnpm env:sync --target prod     # .env.prod.local -> supabase/functions/.env.prod
pnpm env:sync --print function  # names only, no write (add --target prod)
pnpm env:check                  # template vs code; old and browser-exposed names in your files (names only)
```

`pnpm test` runs `env:check --template-only`. Quote values containing `#`, `$` or spaces (`'postgresql://u:p#ss@host/db'`).

Prod function secrets: fill `.env.prod.local`, run `pnpm env:sync --target prod` (refuses http/localhost origins, the local salt, any `ANTHROPIC_BASE_URL`), then `pnpm supabase secrets set --env-file supabase/functions/.env.prod`. Never upload `supabase/functions/.env`.

| Variable | Used by | Secret? | Local (root `.env.local`) | Prod |
| --- | --- | --- | --- | --- |
| `ANTHROPIC_API_KEY` | chat function | secret | your own dev key | `.env.prod.local` -> `pnpm env:sync --target prod` -> `supabase secrets set --env-file supabase/functions/.env.prod` |
| `IP_HASH_SALT` | chat function | secret | any random string, 16+ chars | a different random string, same flow |
| `ALLOWED_ORIGINS` | chat function | no | `http://localhost:5173` | the exact https site origin, same flow |
| `PREVIEW_ORIGIN_PATTERN` | chat function | no (optional) | unset | `^https://<project>-[a-z0-9-]+-<team>\.vercel\.app$`, same flow |
| `SITE_URL` | web build | no (optional) | unset | Vercel env (falls back to Vercel's host variables) |
| `VITE_FUNCTIONS_URL` | web build, browser | public by design (optional locally, required on CI/Vercel) | unset; `LOCAL_API_URL` covers local dev | Vercel env: `https://<ref>.supabase.co/functions/v1` |
| `VITE_FUNCTIONS_REGION` | web build, browser | public (optional) | unset | Vercel env: the database region, e.g. `eu-west-2` |
| `CORPUS_SOURCE` | web build | no (optional) | `example` | Vercel env: `active-required` from day one (CI and Vercel refuse `example`) |
| `CORPUS_READER_DATABASE_URL` | web build + CI/CD | secret (optional) | the local db URL (below) | Vercel env and GitHub Actions secrets |
| `ANTHROPIC_EVAL_API_KEY` | CI/CD (`pnpm eval`, `pnpm corpus release`) | secret | your own key | GitHub Actions secret |
| `SUPABASE_URL` | CI/CD | no | local API URL | GitHub Actions secret |
| `SUPABASE_SERVICE_ROLE_KEY` | CI/CD | secret | local service key | GitHub Actions secret |
| `VERCEL_DEPLOY_HOOK_URL` | CI/CD | secret | unset | GitHub Actions secret |
| `LOCAL_API_URL` | LOCAL ONLY (`vite dev`) | no (optional) | `http://127.0.0.1:54321` | never set |
| `SUPABASE_ACCESS_TOKEN`, `SUPABASE_PROJECT_REF` | CI/CD (deploy) | secret / no | not set | GitHub Actions |

- `VITE_FUNCTIONS_URL` is the functions base; the client calls `<base>/chat`, plus `?forceFunctionRegion=<VITE_FUNCTIONS_REGION>` when set. With neither it nor `LOCAL_API_URL` set, the chat is off (contact card). A build with `CI` or `VERCEL` set fails unless it is an absolute `https://` URL, so a missing or mistyped variable cannot ship a site without the chat (there is no opt-out; locally a relative or `http://` value is fine).
- Old names (`VITE_CHAT_ENDPOINT`, `CHAT_DEV_PROXY_TARGET`, `CORPUS_REQUIRE_ACTIVE`, `ANTHROPIC_BASE_URL`, `SUPABASE_INTEGRATION`): `pnpm env:check` names the replacement.
- `pnpm corpus` and `pnpm eval` load the whole `.env.local`; `pnpm db:seed-local` reads none of it.

## Web app (`apps/web`)

React Router 8 in framework mode, prerendered to static HTML at build time (`ssr: false`, `prerender: ['/']`), Vite, Tailwind v4. The page is built from the corpus: the build-time loader (`app/content/load.server.ts`) reads either the fictional example corpus (`data/example/corpus`) or the active corpus version, so the page and the chat bot show the same version. The site's text (`content/assistant/ui-copy.yaml`) and the game's fun facts are read from the generated modules of `pnpm content:build` (see Content).

```sh
pnpm -F @portfolio/web dev                                   # dev server; without a database use the example corpus:
CORPUS_SOURCE=example pnpm -F @portfolio/web dev             # (or put CORPUS_SOURCE=example in the root .env.local)
CORPUS_SOURCE=example pnpm -F @portfolio/web build           # prerendered site in apps/web/build/client
pnpm -F @portfolio/web preview                               # serve that build
pnpm -F @portfolio/web size                                  # gzipped initial JS of index.html vs the 130 KB budget (after a build)
pnpm -F @portfolio/web game:measure                          # regenerate the game's layout fixtures from the built example page (game:measure:check: fail when stale)
pnpm -F @portfolio/web game:report [--strict]                # the game's gap report (below)
pnpm exec playwright install chromium                        # once (from apps/web, or `pnpm -F @portfolio/web exec ...`)
pnpm e2e                                                     # builds with CORPUS_SOURCE=example, serves it, runs Playwright + axe
```

The slime game (D33) uses the page itself as its level: every visible element is a platform at its ink bounds, and one collectible per content section floats about one jump above a platform near the top of that section (placed at runtime from the measured page, id `<section>:0`). Nothing is drawn for platforms, and the automatic stepping stones (`ensureClimbable`) are **off** (`createGame(..., { autoStones: true })` turns them on). `pnpm -F @portfolio/web game:report` is the tool for designing stones once the content is final: it builds the example page (or, with `--url <served page>`, uses one that is already served), loads it at 768, 1024 and 1440 px (and 1024/1440 with the chat panel open), builds the game's world from each measurement exactly as the game does, and prints (a) the platform count, (b) every empty space where climbing back is impossible (a platform with nothing within 0.8 jump heights above it: section id, element text, page y, the rise to the nearest platform above), and (c) every collectible with whether real jump physics can reach it from the start. It exits 0 (informational); with `--strict` it exits 1 when any collectible is unreachable. The logic is `app/game/gapReport.ts` (pure, unit tested).

- `CORPUS_SOURCE`: `example` (`data/example/corpus`; `fixtures` was renamed and fails fast), `active` (no URL or version builds the fallback page with a warning: the profile of `data/personal/corpus` if it exists, else of the example) or `active-required` (that fails the build). Empty means `active`, or `active-required` on CI and Vercel, which also refuse `example` and the example-profile fallback (they never have `data/personal`). `CORPUS_REQUIRE_ACTIVE` is gone and fails fast. A database error or invalid corpus fails the build on `CI`/`VERCEL` or `active-required`.
- The page content is read once per build (the loader result is memoised), so the prerendered HTML and its `.data` file always come from the same corpus version.
- The web app reads the root `.env.local` (`envDir`); only `VITE_*` reaches the browser. The loader takes `CORPUS_SOURCE`, `CORPUS_READER_DATABASE_URL` and `SITE_URL` from it by name (`apps/web/dev/rootEnv.ts`); process env wins.
- `apps/web/public/resume.pdf` is the owner's file and is not in the repo yet; the page links to `/resume.pdf` regardless.

**Chat UI (Task 8.2).** The ask section, the ask buttons and the chips are prerendered and tiny; they only talk to `app/chat/openStore.ts`. The chat itself (`ChatRoot` and below: `useChat`, zod, the dialog library) is a separate chunk, loaded with `React.lazy` on the first open and prefetched on hover, focus or touch of an opener; `pnpm size` reports it separately and does not count it in the 130 KB budget. One chat instance lives in that chunk for the whole page session and stays mounted when the panel is closed. Desktop (>= 1024px) is a non-modal `<aside>` that pushes the page; below that it is a modal full-screen sheet with a `#chat` history entry so Back closes it.

**UI primitives and the `/__ui` showcase.** `app/ui/` holds the pixel-style primitives (`Button`, `Chip`, `Input`/`Textarea`, `Sheet`; styling in `app/ui/pixel.css`, config for the shadcn CLI in `components.json`). The `Sheet` is the only module that imports the dialog library (Radix); the prerendered page never imports it, so the chat UI loads it lazily on first open. `/__ui` shows every primitive in every state and is a **test route**: it exists only when `UI_SHOWCASE=1`.

```sh
UI_SHOWCASE=1 CORPUS_SOURCE=example pnpm -F @portfolio/web dev   # open http://localhost:5173/__ui
```

`pnpm e2e` builds twice (fake `VITE_FUNCTIONS_URL`, answered with `page.route`): the production site (`build/`, port 4173, everything except `e2e/ui.spec.ts` and `e2e/chat-dev.spec.ts`) and a showcase build (`UI_SHOWCASE=1`, written to `build-showcase/`, port 4174, only `e2e/ui.spec.ts`), then starts the `react-router dev` server on port 4175 (**React StrictMode on**, same fake functions URL, project `dev`, only `e2e/chat-dev.spec.ts`: a chip click and a typed question each send exactly one request and finish; StrictMode double effects do not exist in a production build, so only this project can see that class of bug). The production build is asserted to contain no `/__ui` page and no showcase code, and its dialog library only inside the lazy chat chunk. `UI_SHOT_DIR=<dir> pnpm e2e` also writes the primitive screenshots there.

### Phase 10 notes (deploy and CI, not configured yet)

- Vercel project: root directory = repo root (the build reads `content/` and `data/`), install `pnpm install`, build `pnpm content:build && pnpm -F @portfolio/web build`, output `apps/web/build/client`. Env: `CORPUS_SOURCE=active-required`, `CORPUS_READER_DATABASE_URL`, `VITE_FUNCTIONS_URL`, `VITE_FUNCTIONS_REGION`, `SITE_URL`.
- Function deploy: `pnpm content:build && pnpm supabase functions deploy chat` (the generated prompt is git-ignored).
- Schedule `select public.daily_maintenance(7, 10)` once a day (`LIMITS.retentionDays`, `LIMITS.staleReservationMinutes`): without it the 7-day chat retention and the stale-reservation sweep never run, and nothing keeps the free project from pausing.
- gitleaks allowlist: the synthetic secrets in `tools/env/src/*.test.ts`, `apps/web/dev/rootEnv.test.ts`, `apps/web/app/content/load.server.test.ts`, `supabase/functions/chat/env.test.ts` and the fake deploy-hook fixture.

## Database (Supabase, local, no Docker)

Migrations are in `supabase/migrations/`, pgTAP tests in `supabase/tests/`. The local stack runs as native processes (no Docker) via the experimental `stack` backend (`[experimental] stack = true` in `supabase/config.toml`); it needs macOS on Apple silicon or Linux and downloads service archives on first start.

```sh
pnpm db:start   # start the local stack (first run downloads the services)
pnpm db:test    # run every pgTAP file in supabase/tests/ (needs a clean DB: db:reset first, db:seed-local makes it fail)
pnpm db:reset   # drop the local database and re-apply migrations
pnpm db:stop    # stop the stack (data kept; runs on dynamic ports)
pnpm supabase status --env   # local URLs and dev keys (local only, never commit them)
```

`supabase/supabase.lock` pins the service versions and is committed; `supabase/.temp` and the native data dir (`~/.supabase/stacks/`) are not.

### Corpus reader role

The site build and the eval job read the active corpus over a read-only Postgres connection (`CORPUS_READER_DATABASE_URL`), never with the service key. Migration `0004_reader.sql` creates the role `corpus_reader` as `NOLOGIN`, with `select` on the view `public.active_corpus` (`version_id`, `content_hash`, `slug`, `type`, `title`, `url`, `frontmatter`, `body` of the active version) and nothing else. The password is **not** in the repo; set it once per environment, out of band, as the database owner (SQL editor or `psql` as `postgres`):

```sql
alter role corpus_reader login password '<generate a long random password>';
```

Then build the connection string by taking the one from the Supabase Dashboard (Connect) and replacing the user with `corpus_reader` (through the pooler the user is `corpus_reader.<project-ref>`) and the password with the one you set; store it only in the platform secret stores (Vercel, GitHub Actions) and `.env.local`. Locally, with the stack running (the port is dynamic, see `pnpm supabase status`):

```
CORPUS_READER_DATABASE_URL=postgresql://corpus_reader:<local password>@127.0.0.1:<db port>/postgres
```

`pnpm db:reset` re-runs migration 0004, which sets the role back to `nologin`: run the `alter role ... login password` statement again after every reset. To revoke access, run `alter role corpus_reader nologin` or change the password.

**Building on Vercel (IPv4 only).** Vercel's build machines have no IPv6, and Supabase's direct database host is IPv6-only unless you buy the IPv4 add-on, so use the session-mode pooler connection string (port 5432) from the Dashboard (Connect) for `CORPUS_READER_DATABASE_URL` there, with the user `corpus_reader.<project-ref>`. Transaction mode (port 6543) also works: the pooler does not support prepared statements there, and the loader opens the connection with `prepare: false` for that reason. The connection is TLS: if the driver refuses the handshake, append `?sslmode=require` to the URL. **Unverified:** how the pooler expects the user name of a custom role such as `corpus_reader` (usually `corpus_reader.<project-ref>`, as written above). Verify it on the first real connect (a failing build in CI or on Vercel names the error code, never the URL), and adjust the string if the pooler rejects it.

## Chat function: secrets & deploy

The chat endpoint is the Edge Function in `supabase/functions/chat/` (Deno). Its code is checked with `pnpm deno:check` (needs Deno) and tested with `pnpm test`. Nothing here is deployed by CI yet.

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

**Region:** hosted functions run near the caller by default; to run next to the database, each request must carry `x-region: <region>` or `?forceFunctionRegion=<region>` (docs: Regional Invocations; there is no per-function region setting). The web app calls `<functions base>/chat?forceFunctionRegion=<database region>` (`VITE_FUNCTIONS_URL` + `VITE_FUNCTIONS_REGION`) (a query parameter, so no CORS header allow-listing is needed) and the response header `x-sb-edge-region` confirms where it ran. A forced region is not re-routed during that region's outage.

**Runtime limits** (docs, hosted): worker wall clock 150 s free / 400 s paid, request idle timeout 150 s (504), CPU 2 s per request (async I/O excluded), memory 256 MB. The turn limits (`LIMITS.modelTotalTimeoutMs` 90 s, in-flight lock 120 s, 5 s heartbeat) sit inside them.

**Local smoke** (no Anthropic spend): `pnpm db:start && pnpm db:reset`, import and release a corpus (the eval gate needs a passing `record_eval_pass`), then serve the function with an env file that has the variables above plus `ANTHROPIC_BASE_URL` pointing at a local fake Anthropic server (write it by hand, outside the repo): `pnpm supabase functions serve chat --env-file <file outside the repo>`. The CLI supplies `SUPABASE_URL` and the keys itself. Call it with `curl -N -H 'Origin: http://localhost:5173' -H 'cf-connecting-ip: 127.0.0.1' -H 'content-type: application/json' -d '{"sessionId":"<uuid v4>","message":"..."}'` (locally there is no gateway, so the client-IP header must be added by hand). `pnpm db:start` excludes the functions service on purpose; `serve` runs the runtime separately.

### Local real-AI run

Real function, real Anthropic key (**paid calls**), local database, web app in dev mode. `vite dev` proxies `/functions/v1/` to the local API and adds `cf-connecting-ip` (dev only, not `build` or `preview`).

1. `cp .env.example .env.local`; set `ANTHROPIC_API_KEY`, `IP_HASH_SALT` and `LOCAL_API_URL` (`API_URL` of `pnpm supabase status --env`).
2. `pnpm env:sync`
3. `pnpm db:start`, then `pnpm db:seed-local` (the example corpus, `data/example/corpus`; for your own use `pnpm corpus import`, which reads `data/personal/corpus`).
4. `pnpm supabase functions serve chat`
5. `pnpm -F @portfolio/web dev`, open http://localhost:5173.

`LOCAL_API_URL` must be a loopback http origin, and the dev server must not use `--host`; otherwise startup fails. Code: `apps/web/dev/functionsDevProxy.ts`.

**Pre-launch gate (deployed verification, do before the site points at the function):**

1. Forged-header echo: deploy a throwaway function that returns which of `cf-connecting-ip`, `x-real-ip`, `x-forwarded-for` it receives (values only in the response to your own curl, never logged); send all three forged and confirm `cf-connecting-ip` is your real address. Delete the function afterwards.
2. Repeat from a second network (phone hotspot): the observed address differs and matches that network's public IP (IPv6: expect the `/64` identity).
3. Send 21 requests within an hour while rotating forged `x-forwarded-for` / `x-real-ip` / `cf-connecting-ip` (valid Origin, fresh session ids): the 21st must be a `rate_limited` notice.
4. `curl -i` a preflight and a POST with an allowed Origin: exactly one `Access-Control-Allow-Origin`, equal to that origin (not `*`, not duplicated by the gateway); a disallowed Origin gets 403 without one.
5. Start a stream and kill the client mid-answer: the model call aborts, the partial turn is saved incomplete, `finish` ran once and the spend entry is settled.
6. `x-sb-edge-region` shows the database's region with `forceFunctionRegion`, and a stream longer than a minute is not cut by the gateway.
7. Confirm `daily_maintenance(7, 10)` is scheduled and ran once (its JSON result has `purged` and `stale_settled`).
8. After deploying with secrets, a POST from an allowed origin must return an SSE stream (`text/event-stream`), not `503 {"error":"server_misconfigured"}`: that proves the environment is valid AND the code bundled.

**Bundling check (the function imports `@portfolio/shared/chat` from outside `supabase/functions/`, and that imports the generated prompt `packages/shared/src/generated/prompt.ts`, which is git-ignored: run `pnpm content:build` before every deploy, and in CI before the deploy step).** Before the real deploy, deploy `chat` to a scratch project that has NO secrets set. The expected answer to any request is `503 {"error":"server_misconfigured"}` with a `chat.startup_error` log: it proves the whole module graph, including `@portfolio/shared/chat` and the generated prompt, bundled and loaded (a missing generated file shows up as an import error). A `BOOT_ERROR`, `LOAD_FUNCTION_ERROR` or import error in the function logs means the bundle is broken. Also check the bundled size is under the 20 MB function limit (the deploy output / dashboard shows it). If the CLI cannot bundle the out-of-folder import, fall back to one of: (a) vendor the shared chat code under `supabase/functions/_shared/chat/` with a copy script (it must include `generated/prompt.ts`, so run `pnpm content:build` before copying) and a CI step that fails when the copy differs from `packages/shared/src`, pointing `deno.json` at the copy; or (b) pre-bundle the function with `deno bundle` and deploy the single file.

