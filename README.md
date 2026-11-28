# Portfolio

A personal portfolio site with a chat assistant that answers visitors' questions about you. It answers only from documents you write, and factual answers cite the passage they come from. The site can run on free hosting plans; each chat question is a paid call to a model provider, stopped by a monthly cap (10 USD as shipped).

![The example site: the page of the fictional Alex Example, with the chat panel open on a cited answer](guides/images/example-site.png)

The screenshot shows the example content that ships with the repository (the fictional "Alex Example").

## Features

- **Grounded answers with citations.** The assistant is instructed to answer only from your documents. When they do not cover a question it says so and shows your contact options instead of guessing.
- **A setup wizard.** One script checks your tools, then walks you through the accounts, the projects, the secrets and the first deploy. Every step also runs as a single command with flags.
- **Your choice of model provider:** Anthropic, OpenAI or OpenRouter.
- **Versioned content.** Your corpus (the documents the chat answers from) goes live as a release, and you can roll back to an earlier version.
- **Tests for the answers (evals).** A release can run a set of test questions against your documents before it goes live. They are paid model calls, and you can skip them.
- **A monthly spending cap** on the chat, and limits on its use: 5 questions per chat session, 10 an hour and 20 a day per visitor.
- **A fast static page.** The site is built to static HTML. The chat's code loads only when a visitor opens the chat, and the automated checks fail if the page's JavaScript grows past a set size.
- **A small game.** A slime that uses the page as its level.

## What you need and what it costs

- Node 26 or newer, git and the GitHub CLI (`gh`; the setup says how to get it).
- Accounts on GitHub, Supabase and Vercel, and an API key for one model provider.
- Docker, only for the local database and the chat preview.

Cost: the setup uses Supabase's Free plan and Vercel's Hobby plan (check their current limits and terms for your use). Every chat question is a paid model call on your API key. The chat stops when the month's cost, as the app counts it with the prices in `content/assistant/model.yaml`, reaches `spendCapUsd` in `packages/shared/src/limits.ts` (10 USD per calendar month, UTC, as shipped). Evals and the local chat preview are paid too and do not count toward that cap (an eval run has its own `--max-cost`), so also set a spending limit at your provider.

## Make it yours

Clone the repository and run the setup script in it. You do not need GitHub's Fork button: the setup creates a new repository on your account, private or public, and keeps this one as the remote `upstream`.

```sh
./setup.sh      # macOS and Linux
./setup.ps1     # Windows, in PowerShell
```

The script checks your tools, installs the dependencies and starts the guided setup. If Windows blocks the script, or to check your tools only, see [Setup and the portfolio CLI](guides/setup.md#start-here). The setup then:

1. Tells you which accounts to create and logs you in to GitHub, Supabase and Vercel.
2. Creates your own GitHub repository, your Supabase project and your Vercel project.
3. Asks which model provider and model the chat uses.
4. Sets the secrets straight on the platforms. You keep no production value in a file.
5. Creates `data/personal`, a git-ignored copy of the example, and asks you to replace it with your own text. It can show the page while you edit.
6. Releases your corpus and deploys the site.

Finished steps are skipped, so you can stop and come back. Setup does not put `pnpm` on your PATH, so use these forms afterwards:

```sh
npm run portfolio                           # the guided setup, then the menu
npm run portfolio -- --help                 # every step, action and flag
npm run portfolio -- preview                # your page on a local server, without chat (no Docker)
npm run portfolio -- preview --chat --yes   # page and chat on a local database (Docker, paid model calls)
npm run portfolio -- check                  # what is untested, before you push
```

**GitHub plan:** on GitHub Free, a private repository has no environments (GitHub's place for deploy secrets). To deploy, make your repository public (first check that no private data or key is anywhere in its history), or use GitHub Pro or Team. See [GitHub plan](guides/setup.md#github-plan).

## Replace the personal content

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
