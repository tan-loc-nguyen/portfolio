# content/

The app's own text: how the assistant behaves, what the site and chat panel say, the game's fun facts. Committed, the same for everyone who clones the repo, and optional to tweak. Plain text only (md, yaml, json): no code lives here (`content:check` fails on a `.ts`, `.js`, `.sh` ... file).

Text about a person is not here: that is `data/` (see `data/README.md`).

`assistant/model.yaml` is yours to change: no test depends on which model you pick (tests still check that the file is valid). **Known gap:** some tests still pin the shipped prompt and UI copy, so after you edit `system-prompt.md` or `ui-copy.yaml`, `pnpm test` can fail (and with it CI) until those tests are updated.

| File | Required? | Needed when |
| --- | --- | --- |
| `assistant/system-prompt.md` | yes (committed) | the chat function, evals, the tests. `{{name}}` is the owner's first name, read from the active corpus's `profile.md` when the chat runs; no other placeholder is allowed. |
| `assistant/citation-markers.md` | yes (committed) | the chat function with provider `openai` or `openrouter`: added to the system prompt, it says how to cite with `[[slug]]` markers. Claude does not read it. `{{name}}` is the only placeholder. |
| `assistant/ui-copy.yaml` | yes (committed) | the site build. Every key is required and an unknown key is an error; each string may only use the `{{placeholders}}` listed at the top of the file. |
| `assistant/model.yaml` | yes (committed) | the chat function, evals, `corpus`. Change it with the `provider` step (the menu: Settings; `npm run portfolio -- --help` lists its flags). The chat model and the eval judge, on any of `anthropic`, `openai` and `openrouter` (all through the Vercel AI SDK): provider, model id and prices (USD per 1M tokens, which the spend cap and `--max-cost` count with); `effort` for anthropic only. Enter the highest price tier a prompt could reach (`claude-haiku-5-5` is 5x above 100,000 prompt tokens); 0 only for free models. `cacheWrite` is required for every provider (use the `input` price if your provider does not charge extra for cache writes); a left-out `cacheRead` counts as `input`. With `openrouter`, every request sets `provider.data_collection: deny` (only upstreams that do not collect user data), so some models may then have no eligible provider, and `provider.max_price` from your input and output prices, so a price that is too low stops the chat. When you change the chat provider, set its function secret (`secrets` step) BEFORE the commit is deployed. See [Chat provider and model](../guides/providers.md). |
| `assistant/checks/*.yaml` | yes, at least one file (committed) | evals and a release that runs them. Generic eval cases (attacks, off-topic, greetings) that work for any corpus; cases that name a fact of one corpus go in `data/<set>/checks/`. |
| `game/fun-facts.json` | yes (committed) | the site build (the slime game). At least 25 short facts that are not about the owner. |
| `game/fun-facts.sources.md` | yes (committed) | `content:check`: one numbered source line with a URL per fact, same order. Nothing imports it. |

## How it reaches the app

`content:build` validates these files and writes git-ignored modules: `packages/shared/src/generated/prompt.ts` (the prompt template) and `model.ts` (the model config), both for the Edge Function and the evals, and `apps/web/app/generated/ui-copy.json` and `fun-facts.json` (for the site). The `build`, `lint`, `test`, `typecheck`, `deno:check`, `e2e`, `eval` and `corpus` scripts and the web app's `dev` run it first, and the dev server rebuilds when a file here changes. **CI and deploy steps must run `content:build` first** (tools called directly, such as the function deploy, do not run the pre-hooks).

An edit to the prompt changes the assistant, and the eval fingerprint covers it. **Nothing blocks the deploy:** the CLI only warns (before a release, a rollback, a deploy and a site address change, and in `npm run portfolio -- check`), and a plain `git push` shows no warning. To evaluate the new prompt on your live corpus: `npm run corpus -- recheck --target prod` (paid; a chat key alone is enough to start it). No workflow runs evals, and the fingerprint does not cover the eval cases or the judge, so editing them raises no warning.

```sh
npm run content:check -- --example   # content/ and data/example
```
