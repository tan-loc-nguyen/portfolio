// The chat and the judge of an eval run, on any provider of model.yaml, each with the key of its own provider.
import { createOpenAI } from '@ai-sdk/openai';
import Anthropic from '@anthropic-ai/sdk';
import type { CorpusDoc } from '@portfolio/shared';
import { MODEL_CONFIG, anthropicProvider, buildMessagesRequest, openaiProvider, openrouterProvider } from '@portfolio/shared/chat';
import type { ChatConfig, ChatProvider, ModelConfig, Provider } from '@portfolio/shared/chat';
import { anthropicJudge, markerJudge } from './judge';
import type { JudgeClient } from './judge';

export type EvalChat = {
  name: Provider;
  provider: ChatProvider;
  /** The provider's free count of what the corpus adds to the prompt; absent when it has none. */
  countCorpus?: (docs: CorpusDoc[], cfg: ChatConfig, today: string) => Promise<number>;
};
export type EvalClients = { chat: EvalChat; judge: JudgeClient };

/** The count_tokens of the real chat request minus that of the same request without its document message (both free). */
function claudeChat(client: Pick<Anthropic, 'beta'>): EvalChat {
  return {
    name: 'anthropic',
    provider: anthropicProvider(client),
    async countCorpus(docs, cfg, today) {
      const request = buildMessagesRequest(docs, [], 'x', cfg, today);
      const count = async (messages: typeof request.messages) =>
        (
          await client.beta.messages.countTokens({
            model: request.model,
            ...(request.system !== undefined && { system: request.system }),
            ...(request.tools !== undefined && { tools: request.tools }),
            messages,
          })
        ).input_tokens;
      const withDocs = await count(request.messages);
      const without = await count(request.messages.slice(1)); // the first message holds only the documents
      return Math.max(0, withDocs - without);
    },
  };
}

export const claudeClients = (client: Pick<Anthropic, 'beta' | 'messages'>): EvalClients => ({ chat: claudeChat(client), judge: anthropicJudge(client) });

// Key, auth token, base URL and log level are passed, so the SDK does not take them from the environment. It always reads
// ANTHROPIC_CUSTOM_HEADERS, which can replace the key's header: removed, not refused, as shells set it for other tools.
function anthropicClient(apiKey: string, fetch?: typeof globalThis.fetch): Anthropic {
  delete process.env['ANTHROPIC_CUSTOM_HEADERS'];
  return new Anthropic({ apiKey, authToken: null, baseURL: 'https://api.anthropic.com', logLevel: 'off', ...(fetch && { fetch }) });
}

// `baseURL` is always given, as in the function: without it the SDK takes OPENAI_BASE_URL, which would send the key elsewhere
const openai = (apiKey: string, fetch: typeof globalThis.fetch) => createOpenAI({ apiKey, baseURL: 'https://api.openai.com/v1', fetch });
const openrouter = (apiKey: string, fetch: typeof globalThis.fetch) => createOpenAI({ apiKey, baseURL: 'https://openrouter.ai/api/v1', fetch });

function chatClient(provider: Provider, apiKey: string, fetchFn?: typeof globalThis.fetch): EvalChat {
  switch (provider) {
    case 'anthropic':
      return claudeChat(anthropicClient(apiKey, fetchFn));
    case 'openai':
      return { name: provider, provider: openaiProvider((model, fetch) => openai(apiKey, fetch).responses(model), fetchFn) };
    case 'openrouter':
      return { name: provider, provider: openrouterProvider((model, fetch) => openrouter(apiKey, fetch).chat(model), fetchFn) };
  }
}

function judgeClient(provider: Provider, apiKey: string, fetchFn?: typeof globalThis.fetch): JudgeClient {
  switch (provider) {
    case 'anthropic':
      return anthropicJudge(anthropicClient(apiKey, fetchFn));
    case 'openai':
      return markerJudge(provider, (model, fetch) => openai(apiKey, fetch).responses(model), fetchFn);
    case 'openrouter':
      return markerJudge(provider, (model, fetch) => openrouter(apiKey, fetch).chat(model), fetchFn);
  }
}

/** The only real eval clients. A role's key is only ever given to that role's provider. `fetchFn` is for tests. */
export function evalClients(keys: { chat: string; judge: string }, config: ModelConfig = MODEL_CONFIG, fetchFn?: typeof globalThis.fetch): EvalClients {
  return { chat: chatClient(config.chat.provider, keys.chat, fetchFn), judge: judgeClient(config.judge.provider, keys.judge, fetchFn) };
}
