import { describe, expect, it } from 'vitest';
import { redactPii } from './redact';

describe('redactPii: emails', () => {
  it.each([
    ['a.b+c@x.io', '[email]'],
    ['Mail me at john.doe@example.com please', 'Mail me at [email] please'],
    ['(john@example.com)', '([email])'],
    ['x@y.co.uk, z@w.org', '[email], [email]'],
    ['first_last-1@sub.domain-name.example.com.', '[email].'],
    ['JOHN@EXAMPLE.COM', '[email]'],
    ['user123456789@x.io', '[email]'],
    ['josé@exämple.com', '[email]'],
    ['张伟@例え.jp', '[email]'],
    ['mailto:a@b.io?subject=hi', 'mailto:[email]?subject=hi'],
    ['https://x.io/cb?email=a@b.io&token=abc123', 'https://x.io/cb?email=[email]&token=abc123'],
    ['a@b.io\nc@d.io', '[email]\n[email]'],
  ])('redacts %j', (input, expected) => {
    expect(redactPii(input)).toBe(expected);
  });

  it('leaves non-emails alone', () => {
    for (const s of ['@handle', 'user@localhost', 'a @ b', 'foo@', '@', '@@@', 'meet @ 5pm', 'x@y']) {
      expect(redactPii(s)).toBe(s);
    }
  });

  it('does not reuse a redacted email as the local part of another', () => {
    expect(redactPii('a@b.co@c.co')).toBe('[email]@c.co');
  });
});

describe('redactPii: phone numbers', () => {
  it.each([
    ['+84 912 345 678', '[phone]'],
    ['+84912345678', '[phone]'],
    ['(555) 123-4567', '[phone]'],
    ['(555)123-4567', '[phone]'],
    ['(555)1234567', '[phone]'],
    ['555 - 123 - 4567', '[phone]'],
    ['call 555 - 123 - 4567 now', 'call [phone] now'],
    ['555-123-4567', '[phone]'],
    ['555.123.4567', '[phone]'],
    ['555 123 4567', '[phone]'],
    ['0912 345 678', '[phone]'],
    ['0912345678', '[phone]'],
    ['+1 (555) 123-4567', '[phone]'],
    ['+44 20 7946 0958', '[phone]'],
    ['555-1234', '[phone]'],
    ['０９１２３４５６７８', '[phone]'],
    ['Call me on +84 912 345 678.', 'Call me on [phone].'],
    ['tel:0912345678;ext=1', 'tel:[phone];ext=1'],
    ['(0912) 345 678', '[phone]'],
    ['https://x.io/?phone=0912345678&token=abc', 'https://x.io/?phone=[phone]&token=abc'],
    ['1234567890123456789012345678901234567890', '[phone]'],
    ['4111 1111 1111 1111', '[phone]'],
    ['reach me: 555-123-4567, or 555-987-6543', 'reach me: [phone], or [phone]'],
    ['+84 912 345 678', '[phone]'],
  ])('redacts %j', (input, expected) => {
    expect(redactPii(input)).toBe(expected);
  });
});

describe('redactPii: false positives', () => {
  it.each([
    '2023–2024',
    '2023-2024',
    '2019 - 2023',
    '2019 - 2023 - 2024',
    '1 - 2 - 3',
    '(1)2',
    '2023 2024 2025',
    '2019-2023, 2024',
    'React 19',
    '16 months',
    'Node 22.11.0',
    'TypeScript 6.0.3',
    'In 2023 I joined, in 2024 I left',
    '2023-01-15',
    '15-01-2023',
    '15.01.2023',
    'v1.2.3.4',
    '1.2.3.4.5.6.7',
    '12 345',
    '$1,234,567',
    '1234567',
    '12345678',
    'abc1234567890def',
    'token=abc1234567890',
    'sha 0a1b2c3d4e5f67890',
    'id_123456789',
    '0912345678th',
    '10 years, 3 teams, 25 engineers',
    '+',
    '(',
    '()',
    '+()',
    '-.-.-',
  ])('leaves %j untouched', (s) => {
    expect(redactPii(s)).toBe(s);
  });
});

describe('redactPii: general', () => {
  it('handles empty input', () => {
    expect(redactPii('')).toBe('');
  });

  it('is idempotent', () => {
    const once = redactPii('a@b.io and +84 912 345 678');
    expect(once).toBe('[email] and [phone]');
    expect(redactPii(once)).toBe(once);
  });

  it('keeps surrounding unicode text and emoji intact', () => {
    expect(redactPii('Xin chào 👋 a@b.io — gọi 0912 345 678 nhé 😀')).toBe(
      'Xin chào 👋 [email] — gọi [phone] nhé 😀',
    );
  });

  it('redacts several kinds in one text', () => {
    expect(redactPii('a@b.io, +1 555 123 4567, 2023-2024, React 19')).toBe('[email], [phone], 2023-2024, React 19');
  });
});

describe('redactPii: adversarial size and backtracking', () => {
  const sizes = 100_000;
  const timed = (input: string) => {
    const t0 = performance.now();
    const out = redactPii(input);
    return { out, ms: performance.now() - t0 };
  };

  it.each([
    ['local-part chars with no @', 'a'.repeat(sizes)],
    ['local-part then @ with no domain', 'a'.repeat(sizes) + '@'],
    ['many @ signs', '@'.repeat(sizes)],
    ['alternating a@', 'a@'.repeat(sizes / 2)],
    ['domain chars after @', 'a@' + 'b.'.repeat(sizes / 2)],
    ['dots and dashes', '.-'.repeat(sizes / 2)],
    ['digits and spaces', '1 '.repeat(sizes / 2)],
    ['digit groups with hyphens', '12-'.repeat(sizes / 3)],
    ['open parens and digits', '(1'.repeat(sizes / 2)],
    ['spaced dashes', '12 - '.repeat(sizes / 5)],
    ['closed parens glued to digits', '(12)'.repeat(sizes / 4)],
    ['pluses', '+'.repeat(sizes)],
    ['one huge digit run', '7'.repeat(sizes)],
    ['digits then a letter', '1'.repeat(sizes) + 'x'],
    ['many near-miss emails', 'a@b.c '.repeat(sizes / 6)],
    ['prose with mixed pii', 'Contact a@b.io or 555-123-4567 about 2023-2024. '.repeat(Math.floor(sizes / 46))],
  ])('stays fast on %s (~100KB)', (_name, input) => {
    const { ms } = timed(input);
    expect(ms).toBeLessThan(500);
  });

  it('redacts every occurrence in a 100KB text', () => {
    const unit = 'Contact a@b.io or 555-123-4567 about 2023-2024. ';
    const { out } = timed(unit.repeat(2_000));
    expect(out).toBe('Contact [email] or [phone] about 2023-2024. '.repeat(2_000));
  });
});
