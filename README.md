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

Copy `.env.example` to `.env.local` and fill in values locally. Never commit real values.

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
