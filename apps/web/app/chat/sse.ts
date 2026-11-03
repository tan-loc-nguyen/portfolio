// Server-Sent Events parser for the chat stream (D12). Pure: no React, no fetch. It turns a byte stream into
// validated ChatEvents. Import ChatEventClientSchema from the MAIN entry of @portfolio/shared only (D28).
import { ChatEventClientSchema, type ChatEvent } from '@portfolio/shared';

// A frame the server can legitimately produce is a few KB (a cited passage). Past this, the stream is not ours.
export const MAX_FRAME_CHARS = 64 * 1024;

export class SseFrameTooLargeError extends Error {
  constructor() {
    super('SSE frame over the size cap');
    this.name = 'SseFrameTooLargeError';
  }
}

export type SseOptions = {
  /** Called with the byte length of every chunk read, before parsing: comment-only chunks (pings) included. */
  onChunk?: (byteLength: number) => void;
  /** Called for a frame that was skipped: not JSON, or JSON that is not a ChatEvent. */
  onInvalid?: (reason: 'json' | 'schema') => void;
  /** Aborting ends the iteration cleanly (the pending read is cancelled), whatever the fetch implementation does. */
  signal?: AbortSignal;
};

/** Index and length of the next line terminator (LF, CRLF or CR) at or after `from`; null when more bytes are needed. */
function nextEol(buffer: string, from: number): { at: number; len: number } | null {
  for (let i = from; i < buffer.length; i++) {
    const c = buffer.charCodeAt(i);
    if (c === 10) return { at: i, len: 1 };
    if (c === 13) {
      if (i + 1 >= buffer.length) return null; // a CR at the very end may be half of a CRLF: wait for the next chunk
      return { at: i, len: buffer.charCodeAt(i + 1) === 10 ? 2 : 1 };
    }
  }
  return null;
}

function decodeFrame(data: string, onInvalid: SseOptions['onInvalid']): ChatEvent | null {
  let json: unknown;
  try {
    json = JSON.parse(data);
  } catch {
    onInvalid?.('json');
    return null;
  }
  const parsed = ChatEventClientSchema.safeParse(json);
  if (!parsed.success) {
    onInvalid?.('schema');
    return null;
  }
  return parsed.data;
}

export async function* parseSse(body: ReadableStream<Uint8Array>, options: SseOptions = {}): AsyncGenerator<ChatEvent> {
  const { onChunk, onInvalid, signal } = options;
  const reader = body.getReader();
  const decoder = new TextDecoder(); // UTF-8; a leading BOM is dropped; { stream: true } keeps a split multi-byte character
  const cancel = () => void reader.cancel().catch(() => {});
  signal?.addEventListener('abort', cancel, { once: true });
  if (signal?.aborted) cancel();

  let buffer = '';
  let dataLines: string[] = [];
  let dataChars = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        buffer += decoder.decode();
        if (!buffer.endsWith('\r')) return; // an event without its terminating blank line is discarded (SSE spec)
        buffer += '\n'; // a lone CR at the end of the stream is a complete line terminator
      } else {
        onChunk?.(value.byteLength);
        buffer += decoder.decode(value, { stream: true });
      }

      let pos = 0;
      for (let eol = nextEol(buffer, pos); eol; eol = nextEol(buffer, pos)) {
        const line = buffer.slice(pos, eol.at);
        pos = eol.at + eol.len;
        if (line === '') {
          // Blank line: dispatch the event, if it carried any data.
          if (dataLines.length > 0) {
            const event = decodeFrame(dataLines.join('\n'), onInvalid);
            dataLines = [];
            dataChars = 0;
            if (event) yield event;
          }
        } else if (line.charCodeAt(0) !== 58 /* ':' comment */) {
          const colon = line.indexOf(':');
          const field = colon === -1 ? line : line.slice(0, colon);
          if (field === 'data') {
            let v = colon === -1 ? '' : line.slice(colon + 1);
            if (v.startsWith(' ')) v = v.slice(1);
            dataChars += v.length + 1;
            if (dataChars > MAX_FRAME_CHARS) throw new SseFrameTooLargeError();
            dataLines.push(v);
          } // event:, id:, retry: and unknown fields are ignored
        }
      }
      if (done) return;
      buffer = buffer.slice(pos);
      if (buffer.length > MAX_FRAME_CHARS) throw new SseFrameTooLargeError();
    }
  } finally {
    signal?.removeEventListener('abort', cancel);
    cancel();
  }
}
