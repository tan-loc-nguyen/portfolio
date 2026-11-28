# Deploying

For the site's owner: the GitHub Actions workflows, what to do when a deploy goes wrong, and where every secret and environment variable lives.

## CI/CD (GitHub Actions)

| Workflow | When | What it does | Secrets |
| --- | --- | --- | --- |
| `ci.yml` | every PR, push to `main` | lint, typecheck, `pnpm test`, Deno check, e2e (builds the example site, no database), JS budget, a Windows job (`pnpm test`), a `forker` job (`pnpm test` again with a stand-in provider, models, `project_id` and ports, so no test depends on the shipped ones), and a `database` job (pgTAP and the chat function integration suite on a local Supabase stack) | none |
| `secret-scan.yml` | PR, push to `main`, Mondays, manual | gitleaks over the full history (`.gitleaks.toml` allows the synthetic fixtures of a few test files) | none |
| `deploy.yml` | after a green CI of the commit that is still the tip of `main`; manual | database migrations, the chat function, then (if a corpus is active) the site build and deploy with the Vercel CLI, then smoke tests | `production` environment |
| `cron.yml` | daily, manual | database maintenance: purges old chats and saved questions past their 90 days, settles stale reservations, fails if no corpus is active or the project cannot be reached (the daily traffic also helps keep a Free-plan project awake) | `production` environment |

`deploy.yml` and `cron.yml` skip, with a notice, while the secrets they need are missing, so a fresh copy stays green. **Once all the GitHub secrets and `SUPABASE_POOLER_HOST` are set, every push to `main` that passes CI deploys to production.**

`vercel.json` turns Vercel's own Git deployments off, so there are no pull request preview deployments. You set no build settings in the Vercel dashboard.

The first time, the database has no tables and no active corpus. A deploy creates the tables and the function and skips the site; then release your corpus and deploy again. The guided setup walks you through it (`npm run portfolio -- deploy --yes` starts a deploy by hand). A deploy by hand takes `main` as GitHub has it: commit and push first (see [What is untested](releasing.md#what-is-untested)).

**When a deploy goes wrong.** A red CI never starts the Deploy workflow. It does not stop a corpus release or rollback: those still rebuild the site from `main` through the deploy hook (you only get a warning, and `--yes` goes on). For a flaky CI job, use "Re-run failed jobs"; if no deploy follows, run **Deploy** by hand. A deploy run by hand skips CI on purpose. There is no automatic rollback: revert the commit and push, or run **Deploy** from an older tag. Migrations apply before the function, so keep each migration compatible with the previous function (add first, remove in a later change). A failed smoke test leaves what was already deployed in place.

Known gap: some pixel-exact e2e layout checks are skipped on CI (Linux draws 15 px classic scrollbars) and run only locally.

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
- `SITE_URL` is the canonical origin in `og:url`. Without it a Vercel build uses `VERCEL_PROJECT_PRODUCTION_URL`, then `VERCEL_URL`. To change your site's address, use the menu (Settings, Domain; as a single command, `npm run portfolio -- domain --domain <name> --yes` or `npm run portfolio -- domain --default --yes`): it updates GitHub, Vercel and the chat function together. For `www.example.com` or `example.com` it also offers the other spelling as a permanent redirect.
- `corpus` takes only the eval and chat keys from `.env.local`; `eval` loads the whole file; `db:seed-local` reads none of it.
