// content/assistant/model.yaml: the chat and judge models and their prices. Whatever writes that file validates with this.
import { EFFORTS, PROVIDERS, type ModelConfig } from '@portfolio/shared';
import { parse } from 'yaml';
import { z } from 'zod';

const price = z.number().min(0);
const prices = z.strictObject({ input: price, output: price, cacheRead: price.optional(), cacheWrite: price.optional() });
const entry = { provider: z.enum(PROVIDERS), model: z.string().regex(/^\S+$/, 'must be a model id, without spaces'), prices };
type RawEntry = z.infer<z.ZodObject<typeof entry>>;

const NEEDS_CACHE_WRITE =
  'required: a cache write can cost more than input, so defaulting to input would make the spend cap stop late; use the input price if your provider does not charge extra for cache writes';
function checkCacheWrite({ prices }: RawEntry, ctx: z.RefinementCtx): void {
  if (prices.cacheWrite === undefined) ctx.addIssue({ code: 'custom', path: ['prices', 'cacheWrite'], message: NEEDS_CACHE_WRITE });
}

// a left-out cacheRead counts as input, which can only count too much
function withCacheDefaults<E extends RawEntry>(raw: E) {
  const { input, output, cacheRead = input, cacheWrite } = raw.prices;
  // checkCacheWrite has run: it is there
  return { ...raw, prices: { input, output, cacheRead, cacheWrite: cacheWrite as number } };
}

export const ModelConfigSchema = z.strictObject({
  chat: z
    .strictObject({ ...entry, effort: z.enum(EFFORTS).optional() })
    .refine((chat) => chat.effort === undefined || chat.provider === 'anthropic', { path: ['effort'], message: 'effort is only for provider anthropic' })
    .superRefine(checkCacheWrite)
    .transform(withCacheDefaults),
  judge: z.strictObject(entry).superRefine(checkCacheWrite).transform(withCacheDefaults),
});

/** The config in the text of a model.yaml, or what is wrong with it (without the file name). */
export function parseModelConfig(text: string): { ok: true; value: ModelConfig } | { ok: false; problems: string[] } {
  let data: unknown;
  try {
    data = parse(text);
  } catch (error) {
    return { ok: false, problems: [`invalid YAML: ${error instanceof Error ? error.message : String(error)}`] };
  }
  const parsed = ModelConfigSchema.safeParse(data);
  // the cast is exactOptionalPropertyTypes only: zod types an absent `effort` as possibly undefined
  if (parsed.success) return { ok: true, value: parsed.data as ModelConfig };
  return { ok: false, problems: parsed.error.issues.map((i) => (i.path.length > 0 ? `${i.path.join('.')}: ${i.message}` : i.message)) };
}
