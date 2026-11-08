# data/

Everything about one person: their documents and the eval cases that go with them.

```
data/
  personal/        YOUR data. Git-ignored: it never enters the repo. You create it:  cp -r data/example data/personal
    corpus/        profile.md, experience-*.md, skills.md, project-*.md, how-i-work.md
    checks/        *.yaml eval cases that name facts of your corpus
  example/         committed, fictional "Alex Example" (same shape): CI, e2e, `CORPUS_SOURCE=example`, `pnpm eval --source example`, `pnpm db:seed-local`
```

Edit `data/personal`, never `data/example`. After copying, replace the example text with yours and run `pnpm content:check`: it lists every missing or invalid file and the fix.

| File | Required? | Needed when |
| --- | --- | --- |
| `personal/corpus/profile.md` | yes: `name`, `tagline`, `email`, `links.github`, `links.linkedin`, 1 to 3 `example_questions` | the site (hero, contact, chat chips, `{{name}}` in the prompt), `pnpm corpus import` and `release`, `pnpm content:check` |
| `personal/corpus/` at least one more document (`experience-*`, `skills`, `project-*`, `how-i-work`) | yes | the page sections and the assistant's answers; `pnpm content:check` |
| `personal/corpus/how-i-work.md` | optional | questions about weaknesses (without it the assistant says it does not have that in the notes) |
| `personal/checks/*.yaml` | warning while writing, required for `pnpm corpus release` | the release gate (`pnpm corpus release <draftId>` runs `pnpm content:check --release`, then the evals with `content/assistant/checks/` + these) |
| `example/` | yes (committed) | `pnpm test` (`content:check --example`), CI, e2e, the layout fixtures of the game |

Document format and rules: the frontmatter of each `type` is validated by `packages/shared/src/corpus/schema.ts`; look at `data/example/corpus/` for a working set. An `experience` document may carry an optional `location` (for example `Sydney, Australia`): the page shows it under the dates and the assistant reads it too. Eval case format: `tools/content/src/cases.ts` (strict: a misspelt key is an error).

How the data is used:

- **Your corpus reaches production only through the database:** `pnpm corpus import` (no argument: reads `data/personal/corpus`) then `pnpm corpus release <draftId>`. The deployed site builds from the active version in the database, never from `data/personal` (which is not in CI).
- **Local dev without a database:** `CORPUS_SOURCE=example pnpm -F @portfolio/web dev` shows the example. With `CORPUS_SOURCE=active` and no database the fallback page (hero and contact) is built from `data/personal/corpus/profile.md`, else from the example's.
- **Local preview of your corpus:** `pnpm db:seed-local --personal` activates `data/personal/corpus` in the local Supabase stack only, with a fake eval report; it is not a release.
- **Evals:** `pnpm eval --source example|personal|active|version:<id> --model <id>`. Cases = `content/assistant/checks/` plus `data/example/checks/` (for `example`) or `data/personal/checks/` (for the others).
