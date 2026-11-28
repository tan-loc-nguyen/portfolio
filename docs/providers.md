# Chat provider and model

For the site's owner: choosing or changing the model behind the chat, and its prices.

`content/assistant/model.yaml` holds the chat model, the eval judge and their prices (the spend cap counts with them). The providers are `anthropic`, `openai` and `openrouter`, all through the Vercel AI SDK. Claude cites with its native citations; the others cite with markers.

Change it with the `provider` step (menu: Settings, or `npm run portfolio -- provider` with flags). `--refresh-prices` takes today's prices from OpenRouter's public list; it never lowers a price unless you add `--allow-lower`.

**When you change the chat provider, set the new function secret BEFORE the commit is deployed**, or the live chat breaks: run the provider step, then the `secrets` step, then commit and push. Once the production secrets are set, a push to `main` that passes CI deploys by itself, so keep that order. The CLI never commits or pushes this for you. The guided setup asks you to do it when the `secrets` step has finished:

```sh
git add content/assistant/model.yaml
git commit -m "chore: choose the chat model"
git push origin HEAD:main            # the explicit target works whatever your local branch is called
```

With `openrouter`, every request sends `provider.data_collection: deny` and `provider.max_price` (your input and output prices from `model.yaml`). OpenRouter then uses no dearer upstream, so **a price that is too low, or no upstream that meets the data rule, stops the chat**.
