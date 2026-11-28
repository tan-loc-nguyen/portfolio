# Setup and the portfolio CLI

For someone who has forked the repository and wants their own site: the setup script, the `portfolio` commands and where your text goes.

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

## GitHub plan

On GitHub Free, a private repository has no environments, and the deploy secrets live in one. To deploy, make your repository public (first check that no private data or key is anywhere in its history), or use GitHub Pro or Team.

## Content

Two folders hold everything that is text rather than code. `content/` is the app's text (the assistant's prompt, the model choice, the site and chat copy, the game's fun facts): committed and optional to tweak, see [content/README.md](../content/README.md). `data/` is about a person: your git-ignored `data/personal` (corpus and eval cases, made by `npm run portfolio -- data`) and the committed fictional `data/example`, see [data/README.md](../data/README.md).

```sh
npm run content:build                 # validate content/ and data/example, write the git-ignored generated/ modules
npm run content:check                 # check data/personal (a missing or invalid file is listed with its fix)
npm run content:check -- --example    # check the committed example
npm run content:check -- --release    # also require data/personal/checks (needed to run every eval)
```

The `build`, `lint`, `test`, `typecheck`, `deno:check`, `e2e`, `eval` and `corpus` scripts run `content:build` first (pre-hooks), the portfolio CLI runs it itself, and the web dev server rebuilds when `content/` changes. **CI and deploy steps must run `content:build` first**: the Edge Function imports the generated prompt, and a tool called directly skips the hooks.
