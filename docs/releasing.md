# Releasing your corpus

For the site's owner: how your text gets to the live site and chat, what the evals cost, and what the warnings before a deploy mean.

The deployed site and the live chat use the **active corpus version** in your hosted database. `data/personal` is never committed, so your text reaches production only through a release. In the menu: **Corpus**. As single commands:

```sh
npm run portfolio -- release --evals none --yes        # publish data/personal; --evals is all, none or pick (+ --categories)
npm run portfolio -- rollback --version <versionId> --yes   # make an earlier version live; without --version it lists them
```

The release goes to the Supabase project this clone picked. The `corpus` tool does the same work in smaller steps. These commands take `--target local` (the local database, which must be running) or `--target prod` (your picked project); the target never comes from `.env.local`:

```sh
npm run corpus -- publish --target prod --evals all           # import, evaluate, confirm, activate, rebuild the site
npm run corpus -- import --target prod                        # data/personal/corpus as a new draft
npm run corpus -- release <draftId> --target prod --evals all # evaluate a draft, activate it, rebuild the site
npm run corpus -- activate <versionId> --target prod          # also the rollback; safe to run again
npm run corpus -- export <versionId> <outDir> --target prod   # back a version up as .md files
npm run corpus -- fingerprint-check --target prod             # free: is the live version fully evaluated for today's chat?
npm run corpus -- recheck --target prod                       # paid: full eval of the live version
```

`publish` needs `--evals` (at a terminal it asks). **`release` without `--evals` runs every eval.** Without a terminal, a command that writes also needs `--yes`. After a release to `prod`, the tool calls your Vercel project's deploy hook (`corpus-release`) to rebuild the site.

## Review saved questions

The chat saves questions your documents may not answer, so you can close the gaps. Run `npm run portfolio` and choose **Review questions**; the menu shows how many are new. It runs only in the menu, because it asks about every change.

1. A model (the eval judge in `content/assistant/model.yaml`, with that provider's key) groups the questions that ask the same thing and sorts out greetings and off-topic ones. You see the highest cost first, and greetings are ignored only after you agree.
2. For each group, most asked first, you **answer** it in your own words, **ignore** it or leave it for **later**. Your answer becomes a draft: text added to one document in `data/personal/corpus`, and a test in `data/personal/checks/review.yaml`. If a document already answers it, only the test is offered.
3. Nothing is written until you approve the shown change. The draft is told to use only the facts in your answer, so read it. If the content check fails afterwards, the files are put back.
4. At the end, **test and publish** runs the usual release, with its eval choices and costs. It publishes everything in `data/personal` as it is, other edits included. A question is marked answered only after that. If you publish later, choose **Review questions** again.

**What is saved, and for how long.** A question is saved when the assistant says your documents do not cover it, when it asks for a judgement about fit, or when the reply cites nothing (this also catches greetings, which the review sorts out). With it are kept the visitor's previous question, up to 2,000 characters of the reply, a count of repeats, and the corpus version. Email addresses and phone numbers are replaced before saving, as far as the pattern finds them; names and other personal details stay. Each chat session can save up to 3 sure gaps and 3 of the other two kinds. The daily maintenance job deletes a saved question 90 days after it was first asked, reviewed or not. Tell your visitors what you keep, in the way the law that applies to you asks. Grouping and drafting send the saved text and your documents to the judge's provider.

## Evals are paid

Evals are real model calls, for the chat model and for the judge. For each provider the key is taken from `<PROVIDER>_EVAL_API_KEY`, else from the chat key `<PROVIDER>_API_KEY` (`ANTHROPIC_`, `OPENAI_` or `OPENROUTER_`), in your shell or `.env.local`.

**A chat key alone starts paid evals, also with `--yes`.** An eval key (`ANTHROPIC_EVAL_API_KEY` included) is optional. Without one, evals count against the same provider limit as your live chat. The menu (Settings, Eval key) can save one.

A run stops when it passes `--max-cost` (default 3 USD). That money is spent and nothing is published. The release step shows the upper bound of each choice before it runs. `--evals none` needs no key and is recorded as skipped, never as a pass. No workflow runs evals. To run them without a release: `npm run eval -- --source example|personal|active|version:<id> --model <id priced in model.yaml>` (`active` and `version:<id>` read `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`).

## What is untested

A full eval (`--evals all` or `recheck`) is recorded with a fingerprint: the corpus content hash plus the chat provider and the request it sends (model, effort, prompt, tools, document format; `packages/shared/src/chat/fingerprint.ts`). Prices and the judge are not part of it. A `pick` run is recorded as partial, `none` as skipped.

**Nothing blocks a deploy because of evals.** The CLI warns (stale fingerprint, skipped or partial evals, CI on `main` not passing, GitHub's `main` differing from your clone) before a release, a rollback, a deploy and a site address change. `npm run portfolio -- check` shows the same warnings. A plain `git push` shows none, so run it before you push.

**Deploy ships GitHub's `main`, not your clone**, and a release or rollback rebuilds the site from it, while the evals run on your clone's files. So the CLI fetches `main` (it moves no branch or ref) and compares it with your working tree, uncommitted files included, over what shapes the chat and its evals: `content/assistant`, `packages/shared/src`, `tools/content/src`, `supabase/config.toml`, `supabase/functions`, `supabase/migrations`, `vercel.json`, `.github/workflows/deploy.yml` and `.github/actions` (tests and fixtures left out; the list is in `tools/platform/src/shipped.ts`). A difference, or a comparison that cannot be made (offline, `origin` is not your saved repo), is a warning. When the comparison can be made, a different `content/assistant/model.yaml` is more than that: **no command here starts the Deploy workflow** until `main` has your file. When it cannot be made, nothing knows whether your file differs, so there is only a warning.
