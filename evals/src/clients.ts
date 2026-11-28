// The chat and the judge of an eval run, on any provider of model.yaml, each with the key of its own provider.
import { createAnthropic } from '@ai-sdk/anthropic';
import { createOpenAI } from '@ai-sdk/openai';
import { ANTHROPIC_WIRE, MODEL_CONFIG, anthropicProvider, openaiProvider, openrouterProvider } from '@portfolio/shared/chat';
import type { ChatProvider, ModelConfig, Provider } from '@portfolio/shared/chat';
import { anthropicJudge, markerJudge } from './judge';
import type { JudgeClient } from './judge';

export type EvalChat = { name: Provider; provider: ChatProvider };
export type EvalClients = { chat: EvalChat; judge: JudgeClient };

// `baseURL` is always given, as in the function: without it each SDK takes ANTHROPIC_BASE_URL or OPENAI_BASE_URL, which would send the key elsewhere
const anthropic = (apiKey: string, fetch: typeof globalThis.fetch) => createAnthropic({ authToken: apiKey, baseURL: 'https://api.anthropic.com/v1', headers: ANTHROPIC_WIRE.headers, fetch });
const openai = (apiKey: string, fetch: typeof globalThis.fetch) => createOpenAI({ apiKey, baseURL: 'https://api.openai.com/v1', fetch });
const openrouter = (apiKey: string, fetch: typeof globalThis.fetch) => createOpenAI({ apiKey, baseURL: 'https://openrouter.ai/api/v1', fetch });

function chatClient(provider: Provider, apiKey: string, fetchFn?: typeof globalThis.fetch): EvalChat {
  switch (provider) {
    case 'anthropic':
      return { name: provider, provider: anthropicProvider((model, fetch) => anthropic(apiKey, fetch)(model), fetchFn) };
    case 'openai':
      return { name: provider, provider: openaiProvider((model, fetch) => openai(apiKey, fetch).responses(model), fetchFn) };
    case 'openrouter':
      return { name: provider, provider: openrouterProvider((model, fetch) => openrouter(apiKey, fetch).chat(model), fetchFn) };
  }
}

function judgeClient(provider: Provider, apiKey: string, fetchFn?: typeof globalThis.fetch): JudgeClient {
  switch (provider) {
    case 'anthropic':
      return anthropicJudge((model, fetch) => anthropic(apiKey, fetch)(model), fetchFn);
    case 'openai':
      return markerJudge(provider, (model, fetch) => openai(apiKey, fetch).responses(model), fetchFn);
    case 'openrouter':
      return markerJudge(provider, (model, fetch) => openrouter(apiKey, fetch).chat(model), fetchFn);
  }
}

/** The judge's model alone, for work that needs no chat client. */
export const judgeFor = (apiKey: string, config: ModelConfig = MODEL_CONFIG): JudgeClient => judgeClient(config.judge.provider, apiKey);

/** The only real eval clients. A role's key is only ever given to that role's provider. `fetchFn` is for tests. */
export function evalClients(keys: { chat: string; judge: string }, config: ModelConfig = MODEL_CONFIG, fetchFn?: typeof globalThis.fetch): EvalClients {
  return { chat: chatClient(config.chat.provider, keys.chat, fetchFn), judge: judgeClient(config.judge.provider, keys.judge, fetchFn) };
}
