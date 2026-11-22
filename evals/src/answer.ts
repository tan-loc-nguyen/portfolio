import { isDocIndex } from '@portfolio/shared/chat';
import type { ChatProvider, ProviderPart } from '@portfolio/shared/chat';

/** Model text cannot look like a mark: `⟦ ⟧ ⟪ ⟫` are stripped, `[12]` becomes `(12)`. */
const neutralise = (text: string): string => text.replace(/[⟦⟧⟪⟫]/g, '').replace(/\[(\d+)\]/g, '($1)');

/**
 * The answer with `⟪ ⟫` spans and `⟦n⟧` marks on cited text blocks, for the judge (D19); built from provider parts,
 * since the browser stream drops block boundaries.
 */
export function markCitations(parts: Iterable<ProviderPart>, docCount: number): string {
  const numbers = new Map<string, number>();
  let block = '';
  let cited: string[] = [];
  let neverClosed = '';
  let out = '';

  const close = (): void => {
    const text = neutralise(block);
    const body = text.trimEnd();
    if (body === '' || cited.length === 0) {
      out += text;
    } else {
      const lead = body.length - body.trimStart().length;
      out += `${body.slice(0, lead)}⟪${body.slice(lead)}⟫${cited.map((key) => `⟦${numbers.get(key)}⟧`).join('')}${text.slice(body.length)}`;
    }
    block = '';
    cited = [];
  };

  for (const part of parts) {
    if (part.type === 'text') {
      block += part.text;
    } else if (part.type === 'citation' && isDocIndex(part.docIndex, docCount)) {
      const key = `${part.docIndex}\u0000${part.citedText}`;
      if (!numbers.has(key)) numbers.set(key, numbers.size + 1);
      if (!cited.includes(key)) cited.push(key);
    } else if (part.type === 'text_start') {
      neverClosed += neutralise(block);
      block = '';
      cited = [];
    } else if (part.type === 'text_end') {
      close();
    }
  }
  // a block never closed (a cut stream): keep its text, uncited
  return out + neverClosed + neutralise(block);
}

/** Wraps `provider` so every part goes to `sink`; `errors` gets the provider errors `runChatTurn` swallows. */
export function tapProvider(provider: ChatProvider, sink: ProviderPart[], errors?: unknown[]): ChatProvider {
  return {
    requestText: (input) => provider.requestText(input),
    stream(input, signal) {
      const inner = provider.stream(input, signal);
      return (async function* () {
        try {
          for await (const part of inner) {
            sink.push(part);
            yield part;
          }
        } catch (error) {
          errors?.push(error);
          throw error;
        }
      })();
    },
  };
}
