<div align="center">

# Portfolio

### Your portfolio, now with an AI chatbot that knows your story 🤖

[![CI](https://github.com/tan-loc-nguyen/portfolio/actions/workflows/ci.yml/badge.svg)](https://github.com/tan-loc-nguyen/portfolio/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/code-MIT-859900)](LICENSE)
![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white)
![React](https://img.shields.io/badge/React-20232A?logo=react&logoColor=61DAFB)
![Tailwind CSS](https://img.shields.io/badge/Tailwind_CSS-0F172A?logo=tailwindcss&logoColor=38BDF8)
![Supabase](https://img.shields.io/badge/Supabase-1C1C1C?logo=supabase&logoColor=3FCF8E)
![Vercel](https://img.shields.io/badge/Vercel-000000?logo=vercel&logoColor=white)

**[🌐 See mine live at tanlocnguyen.com](https://www.tanlocnguyen.com)**

[Quick start](#-quick-start) · [Features](#-features) · [Closing the gaps](#-closing-the-gaps) · [How it works](#-how-it-works) · [Costs](#-what-you-need-and-what-it-costs) · [Guides](#-guides)

<br>

<img src="docs/images/example-site.png" alt="The example site: the page of the fictional Alex Example, with the chat panel open on a cited answer" width="900">

<sub>Screenshots show the fictional "Alex Example" that ships with the repository. Yours shows you.</sub>

</div>

<br>

Visitors don't just read your portfolio, they **ask it things**. The assistant answers from documents you write, and factual answers cite the passage they come from. One script takes you from a fresh clone to your own deployed site.

## ✨ Features

|  |  |
|---|---|
| 💬 **Answers with citations** | The assistant is instructed to answer only from your documents. When they don't cover a question, it says so and shows how to contact you instead of guessing. |
| 🧙 **Guided setup** | One script checks your tools, then walks you through accounts, projects, secrets and the first deploy. Every step also runs as a single command. |
| 🔀 **Your choice of model** | Anthropic, OpenAI or OpenRouter. |
| 🔁 **Finds what it's missing** | Questions your documents may not answer are saved. Review them from the menu: AI groups them and drafts an update from your answer, with a test. Nothing changes until you approve it. [How it works](#-closing-the-gaps) |
| 🗂️ **Versioned content** | The documents the chat answers from go live as a release, and you can roll back to an earlier one. |
| 🧪 **Tests for the answers** | A release can run test questions against your documents before it goes live (evals: paid model calls, which you can skip). |
| 🛡️ **Spending limits** | A monthly cap on the chat, and limits per visitor: 5 questions per chat session, 10 an hour and 20 a day. |
| ⚡ **Fast static page** | Built to static HTML. The chat's code loads only when someone opens it, and CI fails if the page's JavaScript grows past its budget. |
| 👾 **A hidden game** | A pixel slime that uses your page as its level. |

<table>
<tr>
<td width="50%"><img src="docs/images/dark-mode.png" alt="The example site in dark mode, with suggested questions under the ask box"></td>
<td width="50%"><img src="docs/images/slime-game.png" alt="The slime game: the slime jumping across the page, with a gem to collect"></td>
</tr>
<tr>
<td align="center"><sub>🌙 Light and dark themes</sub></td>
<td align="center"><sub>👾 Psst, click the slime</sub></td>
</tr>
</table>

## 🚀 Quick start

Clone the repository and run the setup script in it:

```sh
git clone https://github.com/tan-loc-nguyen/portfolio.git
cd portfolio
./setup.sh      # macOS and Linux
./setup.ps1     # Windows, in PowerShell
```

You don't need GitHub's **Fork** button: the setup creates a new repository on your account, private or public, and keeps this one as the remote `upstream`. Finished steps are skipped, so you can stop and come back. If Windows blocks the script, or to only check your tools, see [Setup and the portfolio CLI](docs/setup.md#start-here).

<div align="center">
<img src="docs/images/setup-wizard.png" alt="The setup wizard in a terminal: eleven steps marked as already done, a box saying setup is complete, and an optional menu with corpus, review questions, status, deploy, check before push and settings" width="640">
<br>
<sub>🧙 A finished setup: run it again any time and done steps are skipped. The menu is where you release, review visitors' questions and deploy.</sub>
</div>

<br>

<details>
<summary><b>What the setup does, step by step</b></summary>

<br>

1. Tells you which accounts to create and logs you in to GitHub, Supabase and Vercel.
2. Creates your own GitHub repository, your Supabase project and your Vercel project.
3. Asks which model provider and model the chat uses.
4. Sets the secrets straight on the platforms. You keep no production value in a file.
5. Creates `data/personal`, a git-ignored copy of the example, and asks you to replace it with your own text. It can show the page while you edit.
6. Releases your content and deploys the site.

</details>

<details>
<summary><b>Everyday commands</b></summary>

<br>

Setup doesn't put `pnpm` on your PATH, so use these forms afterwards:

```sh
npm run portfolio                           # the guided setup, then the menu: release, review questions, deploy, settings
npm run portfolio -- --help                 # every step, action and flag
npm run portfolio -- preview                # your page on a local server, without chat (no Docker)
npm run portfolio -- preview --chat --yes   # page and chat on a local database (Docker, paid model calls)
npm run portfolio -- check                  # what is untested, before you push
```

</details>

> [!IMPORTANT]
> On GitHub Free, a private repository has no environments, which is where the deploy secrets live. To deploy, make your repository public (first check that no private data or key is anywhere in its history), or use GitHub Pro or Team. See [GitHub plan](docs/setup.md#github-plan).

## 🔁 Closing the gaps

Visitors show you what your documents leave out. In the menu, **Review questions** shows how many are waiting:

1. **AI groups them,** most asked first, and sets aside greetings and off-topic ones. You see the highest cost before any paid call.
2. **You answer, ignore or leave each one.** Only you know the missing facts, so the AI doesn't make them up: it turns your answer into a proposed addition to your documents, plus a test so the gap doesn't quietly return.
3. **You approve each change,** then test and publish. A question is marked answered only after that.

Saved questions are deleted 90 days after they were first asked. They are visitors' own words, so tell your visitors what you keep. See [what is saved](docs/releasing.md#review-saved-questions).

## 🧩 How it works

```mermaid
flowchart LR
    you([You]) -->|release your documents| db[(Supabase<br/>Postgres)]
    db -->|read at build time| site[Static site<br/>on Vercel]
    visitor([Visitor]) --> site
    site -->|a question| fn[Chat function<br/>Supabase Edge]
    fn <-->|documents, limits, spend| db
    fn -->|questions it may not answer| db
    db -->|saved questions to review| you
    fn <--> model[Anthropic, OpenAI<br/>or OpenRouter]
    fn -->|streamed answer with sources| site
```

| Layer | Built with |
|---|---|
| Web | React 19, React Router (prerendered), TypeScript, Tailwind CSS 4, Vite |
| Chat | Supabase Edge Function (Deno), Vercel AI SDK |
| Data | Supabase Postgres |
| Delivery | Vercel, GitHub Actions |
| Tests | Vitest, Playwright, pgTAP, evals for the answers |

## 💸 What you need and what it costs

- **Tools:** Node 26 or newer, git and the GitHub CLI (`gh`; the setup says how to get it). Docker only for the local database and the chat preview.
- **Accounts:** GitHub, Supabase and Vercel, and an API key for one model provider.

The setup uses Supabase's Free plan and Vercel's Hobby plan (check their current limits and terms for your use). **Every chat question is a paid model call on your API key.** The chat stops when the month's cost, as the app counts it with the prices in `content/assistant/model.yaml`, reaches `spendCapUsd` in `packages/shared/src/limits.ts` (10 USD per calendar month, UTC, as shipped). Evals, reviewing saved questions and the local chat preview are paid too and don't count toward that cap (an eval run has its own `--max-cost`), so **also set a spending limit at your provider**.

## 🎨 Make it yours

The code is yours to use under the MIT License. The personal content in this repository is not (see [Licence](#-licence)), so replace it with your own:

- **Your story** lives in `data/personal`, which is git-ignored and never enters the repository. The committed `data/example` is fictional. See [data/README.md](data/README.md).
- **Your link preview:** replace `apps/web/public/og.png` (1200 x 630), which carries the owner's name. Its tags are added only when the build knows the site URL (`SITE_URL`, or Vercel's).
- **The app's own words** (the assistant's prompt, the site and chat copy, the game's fun facts) are in `content/`. See [content/README.md](content/README.md).

## 📚 Guides

| Guide | What's in it |
|---|---|
| [Setup and the portfolio CLI](docs/setup.md) | The setup script, the `portfolio` commands, the GitHub plan limit, and the two content folders |
| [Releasing your corpus](docs/releasing.md) | How your text goes live, rollbacks, reviewing saved questions, what evals cost, and what the warnings before a deploy mean |
| [Chat provider and model](docs/providers.md) | Changing the provider or the model, prices, and the order to do it in |
| [Deploying](docs/deploying.md) | The GitHub Actions workflows, failed deploys, secrets and environment variables, and your site's address |
| [Development](docs/development.md) | The local database, the chat function, a local run with a real model, the web app and the tests |

## 👋 Author

Built by **Tan Loc Nguyen** · [tanlocnguyen.com](https://www.tanlocnguyen.com) · [@tan-loc-nguyen](https://github.com/tan-loc-nguyen)

If this helps you build your own, a ⭐ is appreciated.

## 📄 Licence

- **Code** is released under the [MIT License](LICENSE).
- **Personal content** is **all rights reserved** and is not covered by the MIT License. This includes my name, photo, writing, corpus content, pixel art, and the curation of the fun-fact list. Please do not republish it.
