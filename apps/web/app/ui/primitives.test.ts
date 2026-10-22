import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Button } from './button';
import { Chip } from './chip';
import { Input, Textarea } from './input';

// Pure render checks (no DOM library): the markup contract the e2e and the chat UI (Task 8.2) rely on.
const html = (el: React.ReactElement) => renderToStaticMarkup(el);

describe('Button', () => {
  it('is a real <button type="button"> with the default (bordered) variant', () => {
    const out = html(h(Button, null, 'Ask'));
    expect(out).toMatch(/^<button\b/);
    expect(out).toContain('type="button"');
    expect(out).toContain('px-corners');
    expect(out).toContain('px-btn-default');
    expect(out).not.toContain('px-btn-primary');
  });

  it('primary variant, submit type and caller classes pass through', () => {
    const out = html(h(Button, { variant: 'primary', type: 'submit', className: 'w-full' }, 'Send'));
    expect(out).toContain('px-btn-primary');
    expect(out).toContain('type="submit"');
    expect(out).toContain('w-full');
  });

  it('disabled is the native attribute, so it leaves the tab order and is announced as disabled', () => {
    expect(html(h(Button, { disabled: true }, 'x'))).toMatch(/<button[^>]* disabled=""/);
  });

  it('renders an <a> when given an href (and then has no type attribute)', () => {
    const out = html(h(Button, { href: 'mailto:a@b.example', variant: 'primary' }, 'Email'));
    expect(out).toMatch(/^<a\b/);
    expect(out).toContain('href="mailto:a@b.example"');
    expect(out).not.toContain('type=');
  });

  it('icon size is square and keeps the accessible name the caller gives it', () => {
    const out = html(h(Button, { size: 'icon', 'aria-label': 'Close' }, 'x'));
    expect(out).toContain('px-btn-icon');
    expect(out).toContain('aria-label="Close"');
  });
});

describe('Chip', () => {
  it('is an interactive <button type="button"> with pixel corners, distinct from the plain tags', () => {
    const out = html(h(Chip, null, 'What has Alex built?'));
    expect(out).toMatch(/^<button\b/);
    expect(out).toContain('type="button"');
    expect(out).toContain('px-corners');
    expect(out).toContain('px-chip');
    expect(out).toContain('What has Alex built?');
  });

  it('can be disabled (a question is already being answered, D9)', () => {
    expect(html(h(Chip, { disabled: true }, 'q'))).toMatch(/ disabled=""/);
  });
});

describe('Input', () => {
  it('has no zoom-on-focus size, off autocomplete, a send enter key and the maxlength it was given', () => {
    const out = html(h(Input, { 'aria-label': 'Message', maxLength: 500 }));
    expect(out).toContain('aria-label="Message"');
    expect(out).toContain('maxLength="500"');
    expect(out).toContain('autoComplete="off"');
    expect(out).toContain('enterKeyHint="send"');
    expect(out).toContain('type="text"');
    expect(out).toContain('px-field');
    expect(out).toContain('text-base'); // 16px: iOS Safari does not zoom
    expect(out).not.toContain('px-corners'); // 7.2 e2e: px-corners is for <a>/<button> only
  });

  it('wires a counter slot to the input with aria-describedby', () => {
    const out = html(h(Input, { 'aria-label': 'Message', id: 'm', counter: '3/500' }));
    const described = /aria-describedby="([^"]+)"/.exec(out)?.[1];
    expect(described).toBeTruthy();
    expect(out).toContain(`id="${described}"`);
    expect(out).toContain('3/500');
  });

  it('lets the caller override enterKeyHint, type and autoComplete', () => {
    const out = html(h(Input, { 'aria-label': 'x', enterKeyHint: 'go', type: 'search', autoComplete: 'on' }));
    expect(out).toContain('enterKeyHint="go"');
    expect(out).toContain('type="search"');
    expect(out).toContain('autoComplete="on"');
  });
});

describe('Textarea', () => {
  it('is a <textarea> with the same field contract', () => {
    const out = html(h(Textarea, { 'aria-label': 'Message', maxLength: 500, rows: 3 }));
    expect(out).toContain('<textarea');
    expect(out).toContain('autoComplete="off"');
    expect(out).toContain('enterKeyHint="send"');
    expect(out).toContain('px-field');
    expect(out).toContain('text-base');
  });
});
