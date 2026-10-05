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
