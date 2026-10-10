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
