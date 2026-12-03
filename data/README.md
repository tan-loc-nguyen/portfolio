# data/

Everything about one person: their documents and the eval cases that go with them.

```
data/
  personal/        YOUR data. Git-ignored: it never enters the repo. You create it:  npm run portfolio -- data
    corpus/        profile.md, experience-*.md, skills.md, project-*.md, how-i-work.md
    checks/        *.yaml eval cases that name facts of your corpus
  example/         committed, fictional "Alex Example" (same shape): CI, e2e, the build when there is no personal/, `npm run eval -- --source example`, `npm run db:seed-local`
```

**Gaps visitors find** come back through the menu (`npm run portfolio`, Review questions): it adds your answers here, with a test for each in `personal/checks/review.yaml` ([how it works](../docs/releasing.md#review-saved-questions)).

Edit `data/personal`, never `data/example`. The `data` step copies the example once and never writes over your files. Replace the example text with yours and run `npm run content:check`: it lists every missing or invalid file and the fix. (After setup `pnpm` is not on your PATH, so the commands here use `npm`.)

| File | Required? | Needed when |
| --- | --- | --- |
| `personal/corpus/profile.md` | yes: `name`, `tagline`, `email`, `links.github`, `links.linkedin`, 1 to 3 `example_questions` | the site (hero, contact, chat chips, `{{name}}` in the prompt), a release, `npm run content:check` |
| `personal/corpus/` at least one more document (`experience-*`, `skills`, `project-*`, `how-i-work`) | yes | the page sections and the assistant's answers; `npm run content:check` |
| `personal/corpus/how-i-work.md` | optional | questions about weaknesses (without it the assistant says it does not have that in the notes) |
| `personal/checks/*.yaml` | warning while writing, required to run every eval | a release with `--evals all` runs `content:check --release`, then the evals with `content/assistant/checks/` + these. `--evals pick` needs a case for each picked category (a generic one counts); `--evals none` needs none |
| `example/` | yes (committed) | the tests (`content:check --example`), CI, e2e, the layout fixtures of the game |

Document format and rules: the frontmatter of each `type` is validated by `packages/shared/src/corpus/schema.ts`; look at `data/example/corpus/` for a working set. An `experience` document may carry an optional `location` (for example `Sydney, Australia`): the page shows it under the dates and the assistant reads it too. It may also carry `achievements`, a list of resume-style results ("Cut … by …"): the job then opens a pop-up with them on the page, and the assistant can cite each one. Eval case format: `tools/content/src/cases.ts` (strict: a misspelt key is an error).

How the data is used:

- **Your corpus reaches the live site and chat only through the database.** The menu (Corpus, Release) publishes `data/personal/corpus` to your Supabase project and rebuilds the site. The same in one command: `npm run corpus -- publish --target prod --evals all|none|pick` (`all` and `pick` are paid; `pick` also takes `--categories`). A hosted project refuses the example's content.
- **The page picks its corpus from where it is built.** A deploy build (on Vercel, or in the Deploy workflow) reads the active version in the database, never `data/personal` (which is not on GitHub). Every other build and the dev server read `data/personal/corpus` if it exists, else the example.
- **Local preview of your corpus:** `npm run portfolio -- preview` shows the page. `npm run portfolio -- preview --chat --yes` adds the chat: it needs Docker, makes your corpus active in the local database only (evals recorded as skipped), and chat questions cost money. This is not a release.
- **Evals** are paid: `npm run eval -- --source example|personal|active|version:<id> --model <id priced in content/assistant/model.yaml>`. Cases = `content/assistant/checks/` plus `data/example/checks/` (for `example`) or `data/personal/checks/` (for the others). A chat key alone is enough to start them: see [Evals are paid](../docs/releasing.md#evals-are-paid).
