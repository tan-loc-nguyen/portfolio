import { describe, expect, it } from 'vitest';
import { chatCopy, firstName } from './copy';

describe('firstName', () => {
  it('is the first word of the profile name', () => {
    expect(firstName('Tan Nguyen')).toBe('Tan');
    expect(firstName('  Alex   Example ')).toBe('Alex');
    expect(firstName('Madonna')).toBe('Madonna');
  });
  it('never returns an empty name', () => {
    expect(firstName('')).toBe('the owner');
    expect(firstName('   ')).toBe('the owner');
  });
});

describe('chatCopy: the spec strings, with the owner substituted', () => {
  const c = chatCopy('Tan');
  it('is verbatim D6/D9/D17/D30 for Tan', () => {
    expect(c.promptText).toBe("ask anything about Tan's work");
    expect(c.asideLabel).toBe("Chat with Tan's assistant");
    expect(c.expectation).toBe("Answers come only from Tan's resume and project notes, with sources.");
    expect(c.disclosure).toBe(
      'Chats are kept for 7 days and unanswered questions are saved anonymously so Tan can improve this assistant.',
    );
    expect(c.chatOpenLine).toBe('chat is open in the panel');
  });
  it('substitutes the first name everywhere it appears', () => {
    const a = chatCopy('Alex');
    expect(a.promptText).toBe("ask anything about Alex's work");
    expect(a.asideLabel).toBe("Chat with Alex's assistant");
    expect(a.expectation).toContain("Alex's resume");
    expect(a.disclosure).toContain('so Alex can improve');
    for (const v of Object.values(a)) expect(String(v)).not.toContain('Tan');
  });
});
