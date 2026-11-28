# Portfolio

A personal portfolio site with a chat assistant that answers questions about its owner. The answers come only from the owner's own versioned content, and each one cites the passage it is based on.

![The example site: the page of the fictional Alex Example, with the chat panel open on a cited answer](guides/images/example-site.png)

The screenshot shows the example content that ships with the repository (the fictional "Alex Example").

## Features

- **Grounded answers with citations.** The assistant answers from your documents and nothing else. When they do not cover a question it says so and shows your contact options instead of guessing.
- **A setup wizard.** One script checks your tools, then walks you through the accounts, the projects, the secrets and the first deploy. Every step also runs as a single command with flags.
- **Your choice of model provider:** Anthropic, OpenAI or OpenRouter.
- **Versioned content.** Your text goes live as a release, and you can roll back to an earlier version.
- **Evals before a release.** A release can run a set of test questions against your content before it goes live. They are paid model calls, and you can skip them.
- **A monthly spending cap** on the chat, with limits per visitor and per session.
- **A fast static page.** The site is prerendered to static HTML, and CI checks its JavaScript against a size budget. The chat code is a separate chunk, loaded on first use.
- **A small game.** A slime that uses the page as its level.

## What you need and what it costs

- Node 26 or newer, git and the GitHub CLI (`gh`; the setup says how to get it).
- Accounts on GitHub, Supabase and Vercel, and an API key for one model provider.
- Docker, only for the local database and the chat preview.

Cost: for a personal site, the hosting (Vercel) and the database (Supabase) fit their free tiers. The model is pay-per-use. The chat stops when the month's model cost reaches the built-in cap: `spendCapUsd` in `packages/shared/src/limits.ts` (10 USD per calendar month as shipped), counted with the prices in `content/assistant/model.yaml`.

## Make it yours

Fork the repository, clone your fork, and run the setup script in it:

```sh
./setup.sh      # macOS and Linux
./setup.ps1     # Windows, in PowerShell
```

The script checks your tools, installs the dependencies and starts the guided setup. If Windows blocks the script, or to check your tools only, see [Setup and the portfolio CLI](guides/setup.md#start-here). The setup then:

1. Tells you which accounts to create and logs you in to GitHub, Supabase and Vercel.
2. Sets up your GitHub repository, your Supabase project and your Vercel project.
3. Asks which model provider and model the chat uses.
4. Sets the secrets straight on the platforms. You keep no production value in a file.
5. Creates `data/personal`, a git-ignored copy of the example where you write your own content.
6. Releases your content and deploys the site.

Finished steps are skipped, so you can stop and come back. Setup does not put `pnpm` on your PATH, so use these forms afterwards:

```sh
npm run portfolio                           # the guided setup, then the menu
npm run portfolio -- --help                 # every step, action and flag
npm run portfolio -- preview                # your page on a local server, without chat (no Docker)
npm run portfolio -- preview --chat --yes   # page and chat on a local database (Docker, paid model calls)
npm run portfolio -- check                  # what is untested, before you push
```

**GitHub plan:** on GitHub Free, a private repository has no environments, and the deploy secrets live in one. To deploy, make your repository public (first check that no private data or key is anywhere in its history), or use GitHub Pro or Team. See [GitHub plan](guides/setup.md#github-plan).

## Forking

The code is yours to use under the MIT License. The personal content in this repository is not (see [Licence](#licence)), so replace it with your own:

- Your text lives in `data/personal`, which is git-ignored and never enters the repository. The committed `data/example` is fictional. See [data/README.md](data/README.md).
- In your own copy, replace `apps/web/public/og.png` (1200 x 630, the link-preview image): it carries the owner's name. Its tags are added only when the build knows the site URL (`SITE_URL`, or Vercel's).
- The app's own text (the assistant's prompt, the site and chat copy, the game's fun facts) is in `content/`. See [content/README.md](content/README.md).

## Guides

- [Setup and the portfolio CLI](guides/setup.md): the setup script, the `portfolio` commands, the GitHub plan limit, and the two content folders.
- [Releasing your corpus](guides/releasing.md): how your text goes live, rollbacks, what evals cost, and what the warnings before a deploy mean.
- [Chat provider and model](guides/providers.md): changing the provider or the model, prices, and the order to do it in.
- [Deploying](guides/deploying.md): the GitHub Actions workflows, what to do when a deploy goes wrong, secrets and environment variables, and your site's address.
- [Development](guides/development.md): the local database, the chat function, a local run with a real model, the web app and the tests.

## Licence

- **Code** is released under the [MIT License](LICENSE).
- **Personal content** is **all rights reserved** and is not covered by the MIT License. This includes my name, photo, writing, corpus content, pixel art, and the curation of the fun-fact list. Please do not republish it.
