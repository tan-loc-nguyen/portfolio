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
pnpm test               # unit tests (and `pnpm env:check --template-only`); the integration suite is skipped
pnpm deno:check         # type-checks the Edge Function under Deno (needs Deno installed)
pnpm test:integration   # chat function end to end on the local stack with a fake Anthropic server (~90 s)
pnpm record:sse         # re-records apps/web/e2e/fixtures/*.sse from the real function (~25 s)
```

`pnpm test:integration` and `pnpm record:sse` **wipe the local database** (`db:reset`), start the local stack if it is not running (and stop it again if they started it), and need no secrets and make no Anthropic calls. Details: `supabase/functions/chat/integration/README.md`.

## Environment variables

One documented template, `.env.example` (committed), and one real file, the root `.env.local` (git-ignored, never committed). The template is organised **by consumer** and says, per section, where each value is set locally and in prod; every variable has a one-line meaning, whether it is secret, and a local and a prod example. Secrets and optional variables are commented out (`# NAME=placeholder`): uncomment what you need.

```sh
cp .env.example .env.local   # then fill it in
pnpm env:sync                # writes supabase/functions/.env (function variables ONLY, mode 600; refuses a symlink)
pnpm env:sync --print function   # path + variable names that `supabase secrets set --env-file` would use (no values, no write)
pnpm env:check               # template vs code, plus: old names / superseded files in your .env.local (names only)
```

`pnpm env:check --template-only` is what `pnpm test` runs: it fails on a blank assignment in the template, on a variable the code reads that the template does not document (platform-provided and test-only names are allow-listed in `tools/env/src/names.ts`), and on a template variable no code uses. Every consumer gets only its own variables: the Edge Function gets the generated `supabase/functions/.env`, the web app reads `VITE_*` (browser) plus three build names, and the ops tools load `.env.local` themselves.

| Variable | Used by | Secret? | Local (root `.env.local`) | Prod |
| --- | --- | --- | --- | --- |
| `ANTHROPIC_API_KEY` | chat function | secret | your own dev key | `supabase secrets set --env-file` (generated file) |
| `IP_HASH_SALT` | chat function | secret | any random string, 16+ chars | same, a different random string |
| `ALLOWED_ORIGINS` | chat function | no | `http://localhost:5173` | the exact site origin, via secrets |
| `PREVIEW_ORIGIN_PATTERN` | chat function | no (optional) | unset | `^https://<project>-[a-z0-9-]+-<team>\.vercel\.app$`, via secrets |
| `SITE_URL` | web build | no (optional) | unset | Vercel env (falls back to Vercel's host variables) |
| `VITE_FUNCTIONS_URL` | web build, browser | public by design (optional) | unset; `LOCAL_API_URL` covers local dev | Vercel env: `https://<ref>.supabase.co/functions/v1` |
| `VITE_FUNCTIONS_REGION` | web build, browser | public (optional) | unset | Vercel env: the database region, e.g. `eu-west-2` |
| `CORPUS_SOURCE` | web build | no (optional) | `fixtures` | Vercel env: `active-required` (`active` before the first release) |
| `CORPUS_READER_DATABASE_URL` | web build + ops tools | secret (optional) | the local db URL (below) | Vercel env and GitHub Actions secrets |
| `ANTHROPIC_EVAL_API_KEY` | ops tools (`pnpm eval`, `pnpm corpus release`) | secret | your own key | GitHub Actions secret |
| `SUPABASE_URL` | ops tools | no | local API URL | GitHub Actions secret |
| `SUPABASE_SERVICE_ROLE_KEY` | ops tools | secret | local service key | GitHub Actions secret |
| `VERCEL_DEPLOY_HOOK_URL` | ops tools | secret | unset | GitHub Actions secret |
| `LOCAL_API_URL` | `vite dev` only | no (optional) | `http://127.0.0.1:54321` | never set |
| `SUPABASE_ACCESS_TOKEN`, `SUPABASE_PROJECT_REF` | CI deploy only | secret / no | not set | GitHub Actions |

- `VITE_FUNCTIONS_URL` is the functions **base** URL; the chat client calls `<base>/chat` (any later function reuses the base). `VITE_FUNCTIONS_REGION`, when set, is appended as `?forceFunctionRegion=<region>` to every call so the function runs next to the database (a simple slug such as `eu-west-2`, validated; a malformed value fails the build). With neither `VITE_FUNCTIONS_URL` nor `LOCAL_API_URL` set the chat stays off: the page hides every chat entry point (ask button, chips, nav button) and shows the contact card.
- Only `VITE_*` names can reach the browser bundle; the build output is grepped for the secret names (`apps/web/e2e/build-output.spec.ts`).
- **Old names** (`VITE_CHAT_ENDPOINT`, `CHAT_DEV_PROXY_TARGET`, `CORPUS_REQUIRE_ACTIVE`, `ANTHROPIC_BASE_URL`, `SUPABASE_INTEGRATION`) are gone from the template. If your `.env.local` still has them, `pnpm env:check` names each one and the replacement. `ANTHROPIC_BASE_URL` and `SUPABASE_INTEGRATION` are set by the test harness only; the function treats an empty `ANTHROPIC_BASE_URL` as unset and keeps refusing any non-loopback value.
- The ops tools (`pnpm corpus`, `pnpm eval`) load the whole root `.env.local` through `node --env-file-if-exists`; `pnpm db:seed-local` reads none of it.

## Web app (`apps/web`)

React Router 8 in framework mode, prerendered to static HTML at build time (`ssr: false`, `prerender: ['/']`), Vite, Tailwind v4. The page is built from the corpus: the build-time loader (`app/content/load.server.ts`) reads either the fictional fixture corpus or the active corpus version, so the page and the chat bot show the same version.

```sh
pnpm -F @portfolio/web dev                                   # dev server; without a database use the fixtures:
CORPUS_SOURCE=fixtures pnpm -F @portfolio/web dev            # (or put CORPUS_SOURCE=fixtures in the root .env.local)
CORPUS_SOURCE=fixtures pnpm -F @portfolio/web build          # prerendered site in apps/web/build/client
pnpm -F @portfolio/web preview                               # serve that build
pnpm -F @portfolio/web size                                  # gzipped initial JS of index.html vs the 130 KB budget (after a build)
pnpm -F @portfolio/web game:measure                          # regenerate the game's layout fixtures from the built fixtures page (game:measure:check: fail when stale)
pnpm -F @portfolio/web game:report [--strict]                # the game's gap report (below)
pnpm exec playwright install chromium                        # once (from apps/web, or `pnpm -F @portfolio/web exec ...`)
pnpm e2e                                                     # builds with CORPUS_SOURCE=fixtures, serves it, runs Playwright + axe
```

The slime game (D33) uses the page itself as its level: every visible element is a platform at its ink bounds, and one collectible per content section floats about one jump above a platform near the top of that section (placed at runtime from the measured page, id `<section>:0`). Nothing is drawn for platforms, and the automatic stepping stones (`ensureClimbable`) are **off** (`createGame(..., { autoStones: true })` turns them on). `pnpm -F @portfolio/web game:report` is the tool for designing stones once the content is final: it builds the fixtures page (or, with `--url <served page>`, uses one that is already served), loads it at 768, 1024 and 1440 px (and 1024/1440 with the chat panel open), builds the game's world from each measurement exactly as the game does, and prints (a) the platform count, (b) every empty space where climbing back is impossible (a platform with nothing within 0.8 jump heights above it: section id, element text, page y, the rise to the nearest platform above), and (c) every collectible with whether real jump physics can reach it from the start. It exits 0 (informational); with `--strict` it exits 1 when any collectible is unreachable. The logic is `app/game/gapReport.ts` (pure, unit tested).

The web app's own variables are in the "Environment variables" section below (the `WEB BUILD` and `LOCAL DEV ONLY` parts of `.env.example`).

- `CORPUS_SOURCE` is one setting with three values: `fixtures` (the fictional corpus), `active` (the active corpus version; with no `CORPUS_READER_DATABASE_URL` or no active version the build ships the fallback page, hero and contact only, D29, with a warning) and `active-required` (like `active`, but the build **fails** in those two cases: set it on Vercel **production** once the first corpus is released, Phase 11 launch checklist). Empty or unset means `active`. The old `CORPUS_REQUIRE_ACTIVE=1` is gone: if it is still set, the build stops and names the replacement. A database error or an invalid corpus **fails the build** when `CI` or `VERCEL` is set (not `false`/`0`) or with `active-required` (a bad corpus must not ship a blank site) and falls back with a warning locally otherwise.
- The page content is read once per build (the loader result is memoised), so the prerendered HTML and its `.data` file always come from the same corpus version.
- Env files: the web app reads the **repo-root** `.env.local` (Vite `envDir`); `apps/web/.env.local` and `apps/web/.env.example` no longer exist and are ignored (`pnpm env:check` warns if they linger). Only `VITE_*` names reach the browser; the build loader gets `CORPUS_SOURCE`, `CORPUS_READER_DATABASE_URL` and `SITE_URL` from the root file by exact name (`apps/web/dev/rootEnv.ts`), and the rest of the file (service keys, Anthropic keys) is never loaded into the web process. A variable already set in the process environment (Vercel, the command line, the e2e suite) wins over the file.
- `apps/web/public/resume.pdf` is the owner's file and is not in the repo yet; the page links to `/resume.pdf` regardless.

**Chat UI (Task 8.2).** The ask section, the ask buttons and the chips are prerendered and tiny; they only talk to `app/chat/openStore.ts`. The chat itself (`ChatRoot` and below: `useChat`, zod, the dialog library) is a separate chunk, loaded with `React.lazy` on the first open and prefetched on hover, focus or touch of an opener; `pnpm size` reports it separately and does not count it in the 130 KB budget. One chat instance lives in that chunk for the whole page session and stays mounted when the panel is closed. Desktop (>= 1024px) is a non-modal `<aside>` that pushes the page; below that it is a modal full-screen sheet with a `#chat` history entry so Back closes it.

**UI primitives and the `/__ui` showcase.** `app/ui/` holds the pixel-style primitives (`Button`, `Chip`, `Input`/`Textarea`, `Sheet`; styling in `app/ui/pixel.css`, config for the shadcn CLI in `components.json`). The `Sheet` is the only module that imports the dialog library (Radix); the prerendered page never imports it, so the chat UI loads it lazily on first open. `/__ui` shows every primitive in every state and is a **test route**: it exists only when `UI_SHOWCASE=1`.

```sh
UI_SHOWCASE=1 CORPUS_SOURCE=fixtures pnpm -F @portfolio/web dev   # open http://localhost:5173/__ui
```

`pnpm e2e` builds twice (with `VITE_FUNCTIONS_URL=http://127.0.0.1:4173/__fake-functions`, a fake base the tests answer with `page.route`, and the ambient variables that change the output cleared): the production site (`build/`, port 4173, everything except `e2e/ui.spec.ts` and `e2e/chat-dev.spec.ts`) and a showcase build (`UI_SHOWCASE=1`, written to `build-showcase/`, port 4174, only `e2e/ui.spec.ts`), then starts the `react-router dev` server on port 4175 (**React StrictMode on**, same fake functions URL, project `dev`, only `e2e/chat-dev.spec.ts`: a chip click and a typed question each send exactly one request and finish; StrictMode double effects do not exist in a production build, so only this project can see that class of bug). The production build is asserted to contain no `/__ui` page and no showcase code, and its dialog library only inside the lazy chat chunk. `UI_SHOT_DIR=<dir> pnpm e2e` also writes the primitive screenshots there.

## Database (Supabase, local, no Docker)

Migrations are in `supabase/migrations/`, pgTAP tests in `supabase/tests/`. The local stack runs as native processes (no Docker) via the experimental `stack` backend (`[experimental] stack = true` in `supabase/config.toml`); it needs macOS on Apple silicon or Linux and downloads service archives on first start.

```sh
pnpm db:start   # start the local stack (first run downloads the services)
pnpm db:test    # run every pgTAP file in supabase/tests/ against it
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

To revoke access, run `alter role corpus_reader nologin` or change the password.

**Building on Vercel (IPv4 only).** Vercel's build machines have no IPv6, and Supabase's direct database host is IPv6-only unless you buy the IPv4 add-on, so use the pooler connection string from the Dashboard (Connect) for `CORPUS_READER_DATABASE_URL` there. In transaction mode (port 6543) the pooler does not support prepared statements; the loader opens the connection with `prepare: false` for that reason (session mode, port 5432, also works). The connection is TLS: if the driver refuses the handshake, append `?sslmode=require` to the URL. **Unverified:** how the pooler expects the user name of a custom role such as `corpus_reader` (usually `corpus_reader.<project-ref>`, as written above). Verify it on the first real connect (a failing build in CI or on Vercel names the error code, never the URL), and adjust the string if the pooler rejects it.

## Chat function: secrets & deploy

The chat endpoint is the Edge Function in `supabase/functions/chat/` (Deno). Its code is checked with `pnpm deno:check` (needs Deno) and tested with `pnpm test`. Nothing here is deployed by CI yet.

**Secrets** (set once per environment, no redeploy needed; never `VITE_`-prefixed, never in the web bundle). The values live in the FUNCTION RUNTIME section of the root `.env.local`; `pnpm env:sync` generates `supabase/functions/.env` from exactly that section, and the same file is what you upload:

```sh
pnpm env:sync                                              # fails and lists the missing REQUIRED names if any
pnpm supabase secrets set --env-file supabase/functions/.env
```

- `ALLOWED_ORIGINS`: comma-separated exact origins (`https://tan.dev`), no wildcard, no trailing slash; `http://` only for `localhost`, `127.0.0.1` and `[::1]`.
- `PREVIEW_ORIGIN_PATTERN` is optional (unset means no preview origins). When set it must be EXACTLY `^https://<project>-[a-z0-9-]+-<team>\.vercel\.app$` with literal lower-case slugs, e.g. `^https://myproject-[a-z0-9-]+-myteam\.vercel\.app$`. The function parses that text and rebuilds the matcher itself (the string is never compiled), so alternation, lookaheads, `.*` or a different middle part are rejected at startup (503 `server_misconfigured`).
- `SUPABASE_URL` and the service key are provided by the platform (the function reads `SUPABASE_SECRET_KEYS`, falling back to `SUPABASE_SERVICE_ROLE_KEY`); secret names cannot start with `SUPABASE_`.
- **Never set `ANTHROPIC_BASE_URL` in production**: the Anthropic SDK honours it and it would send the paid key elsewhere. Only the test harness sets it (it is not in `.env.example`); the function accepts it only when it is `http://127.0.0.1[:port]`, `http://localhost[:port]` or `http://[::1][:port]` (no credentials or path), and refuses any non-empty value on the hosted platform (`SB_REGION` present). An empty value counts as unset.
- A missing or invalid variable does not crash the worker: the first request gets `503 {"error":"server_misconfigured"}` and the log has `chat.startup_error` naming the variable (never its value).

**Deploy:** `pnpm supabase functions deploy chat` (the function's `verify_jwt = false` comes from `supabase/config.toml`; the web app sends no Supabase key).

**Region:** hosted functions run near the caller by default; to run next to the database, each request must carry `x-region: <region>` or `?forceFunctionRegion=<region>` (docs: Regional Invocations; there is no per-function region setting). The web app calls `<functions base>/chat?forceFunctionRegion=<database region>` (`VITE_FUNCTIONS_URL` + `VITE_FUNCTIONS_REGION`) (a query parameter, so no CORS header allow-listing is needed) and the response header `x-sb-edge-region` confirms where it ran. A forced region is not re-routed during that region's outage.

**Runtime limits** (docs, hosted): worker wall clock 150 s free / 400 s paid, request idle timeout 150 s (504), CPU 2 s per request (async I/O excluded), memory 256 MB. The turn limits (`LIMITS.modelTotalTimeoutMs` 90 s, in-flight lock 120 s, 5 s heartbeat) sit inside them.

**Local smoke** (no Anthropic spend): `pnpm db:start && pnpm db:reset`, import and release a corpus (the eval gate needs a passing `record_eval_pass`), then serve the function with an env file that has the variables above plus `ANTHROPIC_BASE_URL` pointing at a local fake Anthropic server (the test harness does exactly this; write that file by hand, outside the repo): `pnpm supabase functions serve chat --env-file <file outside the repo>`. The CLI supplies `SUPABASE_URL` and the keys itself. Call it with `curl -N -H 'Origin: http://localhost:5173' -H 'cf-connecting-ip: 127.0.0.1' -H 'content-type: application/json' -d '{"sessionId":"<uuid v4>","message":"..."}'` (locally there is no gateway, so the client-IP header must be added by hand). `pnpm db:start` excludes the functions service on purpose; `serve` runs the runtime separately.

### Local real-AI run

Runs the real chat function (real Anthropic key, **paid calls**) against the local database, with the web app in dev mode. The browser cannot send `cf-connecting-ip` (the function answers 400 `no_client_ip` without it; in production the gateway adds it), so `vite dev` proxies the whole `/functions/v1/` prefix to the local Supabase API and adds the header. The proxy exists only in `vite dev` (not in `build` or `preview`) and only when `LOCAL_API_URL` is set.

1. `cp .env.example .env.local`, then fill in the FUNCTION RUNTIME section (`ANTHROPIC_API_KEY`, `IP_HASH_SALT`; `ALLOWED_ORIGINS=http://localhost:5173` is already there) and set `LOCAL_API_URL` (the `API_URL` printed by `pnpm supabase status --env`, a loopback `http://127.0.0.1:<port>`). Leave `ANTHROPIC_BASE_URL` out (that variable is for the fake-Anthropic tests) and leave `VITE_FUNCTIONS_URL` unset.
2. `pnpm env:sync` (writes `supabase/functions/.env`, function variables only).
3. `pnpm db:start`, then `pnpm db:seed-local` (seed-only, no reset: makes the fictional fixture corpus the active version; idempotent; local stack only, it reads the URL and key from `supabase status`, never from `.env.local`).
   For the real corpus use `pnpm corpus import <dir>` and release it (see `tools/corpus`) instead; `pnpm db:seed-local` would archive it.
4. `pnpm supabase functions serve chat` (reads `supabase/functions/.env`).
5. `pnpm -F @portfolio/web dev` and open http://localhost:5173 (the origin must match `ALLOWED_ORIGINS`).

`LOCAL_API_URL` is the only local variable: it is not `VITE_`-prefixed (so it never reaches the bundle) and must be `http://127.0.0.1`, `http://localhost` or `http://[::1]` with an optional port; anything else stops the dev server at startup. While it is set, `vite dev` makes the client's functions base the same-origin `/functions/v1` automatically (whatever `VITE_FUNCTIONS_URL` says), forwards `/functions/v1/<function>[?query]` unchanged to `<LOCAL_API_URL>/functions/v1/...` with the original `Origin`, overwrites `cf-connecting-ip` with `127.0.0.1`, and streams the SSE response unbuffered. Code: `apps/web/dev/functionsDevProxy.ts`, `apps/web/vite.config.ts`.

**Pre-launch gate (deployed verification, do before the site points at the function):**

1. Forged-header echo: deploy a throwaway function that returns which of `cf-connecting-ip`, `x-real-ip`, `x-forwarded-for` it receives (values only in the response to your own curl, never logged); send all three forged and confirm `cf-connecting-ip` is your real address. Delete the function afterwards.
2. Repeat from a second network (phone hotspot): the observed address differs and matches that network's public IP (IPv6: expect the `/64` identity).
3. Send 21 requests within an hour while rotating forged `x-forwarded-for` / `x-real-ip` / `cf-connecting-ip` (valid Origin, fresh session ids): the 21st must be a `rate_limited` notice.
4. `curl -i` a preflight and a POST with an allowed Origin: exactly one `Access-Control-Allow-Origin`, equal to that origin (not `*`, not duplicated by the gateway); a disallowed Origin gets 403 without one.
5. Start a stream and kill the client mid-answer: the model call aborts, the partial turn is saved incomplete, `finish` ran once and the spend entry is settled.
6. `x-sb-edge-region` shows the database's region with `forceFunctionRegion`, and a stream longer than a minute is not cut by the gateway.
7. After deploying with secrets, a POST from an allowed origin must return an SSE stream (`text/event-stream`), not `503 {"error":"server_misconfigured"}`: that proves the environment is valid AND the code bundled.

**Bundling check (the function imports `@portfolio/shared/chat` from outside `supabase/functions/`).** Before the real deploy, deploy `chat` to a scratch project that has NO secrets set. The expected answer to any request is `503 {"error":"server_misconfigured"}` with a `chat.startup_error` log: it proves the whole module graph, including `@portfolio/shared/chat`, bundled and loaded. A `BOOT_ERROR`, `LOAD_FUNCTION_ERROR` or import error in the function logs means the bundle is broken. Also check the bundled size is under the 20 MB function limit (the deploy output / dashboard shows it). If the CLI cannot bundle the out-of-folder import, fall back to one of: (a) vendor the shared chat code under `supabase/functions/_shared/chat/` with a copy script and a CI step that fails when the copy differs from `packages/shared/src`, pointing `deno.json` at the copy; or (b) pre-bundle the function with `deno bundle` and deploy the single file.

