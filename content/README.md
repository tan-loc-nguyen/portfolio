# content/

The app's own text: how the assistant behaves, what the site and chat panel say, the game's fun facts. Committed, the same for everyone who clones the repo, and optional to tweak. Plain text only (md, yaml, json): no code lives here (`pnpm content:check` fails on a `.ts`, `.js`, `.sh` ... file).

Text about a person is not here: that is `data/` (see `data/README.md`).

| File | Required? | Needed when |
| --- | --- | --- |
| `assistant/system-prompt.md` | yes (committed) | the chat function, evals, `pnpm test`. `{{name}}` is the owner's first name, read from the active corpus's `profile.md` when the chat runs; no other placeholder is allowed. |
| `assistant/citation-markers.md` | yes (committed) | the chat function with provider `openai` or `openrouter`: added to the system prompt, it says how to cite with `[[slug]]` markers. Claude does not read it. `{{name}}` is the only placeholder. |
| `assistant/ui-copy.yaml` | yes (committed) | the site build. Every key is required and an unknown key is an error; each string may only use the `{{placeholders}}` listed at the top of the file. |
| `assistant/model.yaml` | yes (committed) | the chat function, evals, `pnpm corpus`. The chat model and the eval judge: provider, model id and prices (USD per 1M tokens, which the spend cap and `--max-cost` count with); `effort` for anthropic only. Enter the highest price tier a prompt could reach (`claude-haiku-5-5` is 5x above 100,000 prompt tokens); 0 only for free models. `cacheWrite` is required for every provider (use the `input` price if your provider does not charge extra for cache writes); a left-out `cacheRead` counts as `input`. With `openrouter`, every request sets `provider.data_collection: deny` (only upstreams that do not collect user data), so some models may then have no eligible provider. |
| `assistant/checks/*.yaml` | yes, at least one file (committed) | evals and `pnpm corpus release`. Generic eval cases (attacks, off-topic, greetings) that work for any corpus; cases that name a fact of one corpus go in `data/<set>/checks/`. |
| `game/fun-facts.json` | yes (committed) | the site build (the slime game). At least 25 short facts that are not about the owner. |
| `game/fun-facts.sources.md` | yes (committed) | `pnpm content:check`: one numbered source line with a URL per fact, same order. Nothing imports it. |

## How it reaches the app

`pnpm content:build` validates these files and writes git-ignored modules: `packages/shared/src/generated/prompt.ts` (the prompt template) and `model.ts` (the model config), both for the Edge Function and the evals, and `apps/web/app/generated/ui-copy.json` and `fun-facts.json` (for the site). `pnpm dev`, `build`, `test`, `typecheck`, `deno:check`, `e2e` and the other scripts run it first, and the dev server rebuilds when a file here changes. **CI and deploy steps must run `pnpm content:build` first** (tools called directly, such as the function deploy, do not run the pre-hooks).

An edit to the prompt changes the assistant, and the eval fingerprint covers it: Deploy's `pnpm corpus fingerprint-check` fails until you re-run the paid eval on your machine with `pnpm corpus recheck`. No workflow runs evals, and an edit to the generic checks is not gated at all.

```sh
pnpm content:check --example   # content/ and data/example (what `pnpm test` runs)
```
