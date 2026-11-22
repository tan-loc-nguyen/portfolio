import { describe, expect, it } from 'vitest';
import * as main from '../index';
import * as chat from './index';

describe('entry points', () => {
  it('the server chat entry exports the model, prompt, tool and builder', () => {
    expect(Object.keys(chat)).toEqual(expect.arrayContaining(['MODEL_CONFIG', 'CHAT_CONFIG', 'systemPrompt', 'handoffTool', 'buildMessagesRequest', 'orderDocs']));
  });

  it('the server chat entry also re-exports what the Edge Function needs (the Deno import map maps only this entry)', () => {
    expect(Object.keys(chat)).toEqual(expect.arrayContaining(['LIMITS', 'log', 'redactPii', 'ChatEventSchema', 'SERVER_NOTICES', 'costUsd', 'worstCaseUsd', 'estimateTokens', 'isDocType']));
  });

  it('the main entry (imported by the browser bundle) carries none of the prompt or request code', () => {
    for (const name of ['MODEL_CONFIG', 'CHAT_CONFIG', 'systemPrompt', 'handoffTool', 'buildMessagesRequest', 'orderDocs']) {
      expect(main).not.toHaveProperty(name);
    }
  });

  it('the main entry still has what the web app needs', () => {
    for (const name of ['ChatEventSchema', 'HANDOFF_REASONS', 'SERVER_NOTICES', 'CARD_NOTICES', 'costUsd', 'LIMITS', 'log', 'redactPii']) {
      expect(main).toHaveProperty(name);
    }
  });
});
