import { describe, expect, it } from 'vitest';
import { RESERVED_ANCHORS, anchorOf, validateCorpus, type CorpusDoc } from './schema';

function alexDocs(): CorpusDoc[] {
  return [
    {
      slug: 'profile',
      type: 'profile',
      title: 'Alex Example',
      url: null,
      frontmatter: {
        type: 'profile',
        title: 'Alex Example',
        name: 'Alex Example',
        tagline: 'Builds small, dependable web tools.',
        email: 'alex@example.com',
        links: { github: 'https://github.com/alex-example', linkedin: 'https://www.linkedin.com/in/alex-example' },
        example_questions: ['What does Alex do?', 'Where has Alex worked?', 'What is Alex good at?'],
      },
      body: 'Alex is a fictional engineer used for fixtures.',
    },
    {
      slug: 'experience-acme',
      type: 'experience',
      title: 'Acme',
      url: null,
      frontmatter: {
        type: 'experience',
        title: 'Acme',
        company: 'Acme',
        role: 'Software Engineer',
        start: '2023-01',
        end: null,
        anchor: 'experience-acme',
        summary: 'Built the product search feature.',
      },
      body: 'Longer detail that only the bot reads.',
    },
    {
      slug: 'skills',
      type: 'skills',
      title: 'Skills',
      url: null,
      frontmatter: {
        type: 'skills',
        title: 'Skills',
        groups: [{ name: 'Languages', items: ['TypeScript', 'SQL'] }],
      },
      body: 'Alex writes TypeScript daily.',
    },
    {
      slug: 'project-notes',
      type: 'project',
      title: 'Notes App',
      url: 'https://notes.example.com',
      frontmatter: {
        type: 'project',
        title: 'Notes App',
        summary: 'A tiny note-taking app.',
        tech: ['React', 'Supabase'],
        url: 'https://notes.example.com',
        repo: 'https://github.com/alex-example/notes',
        order: 1,
        anchor: 'project-notes',
      },
      body: 'Notes App details.',
    },
    {
      slug: 'how-i-work',
      type: 'how-i-work',
      title: 'How I work',
      url: null,
      frontmatter: { type: 'how-i-work', title: 'How I work' },
      body: 'Alex prefers small pull requests.',
    },
  ];
}

function errorsOf(docs: CorpusDoc[]) {
  const result = validateCorpus(docs);
  if (result.ok) throw new Error('expected validation to fail');
  return result.errors;
}

function mutate(docs: CorpusDoc[], slug: string, patch: Record<string, unknown>): CorpusDoc[] {
  return docs.map((d) => (d.slug === slug ? { ...d, frontmatter: { ...d.frontmatter, ...patch } as CorpusDoc['frontmatter'] } : d));
}

describe('validateCorpus', () => {
  it('accepts the Alex Example fixture shape', () => {
    expect(validateCorpus(alexDocs())).toEqual({ ok: true });
  });

  it('rejects duplicate anchors and names both slugs', () => {
    const docs = mutate(alexDocs(), 'project-notes', { anchor: 'experience-acme' });
    const errors = errorsOf(docs);
    expect(errors.length).toBeGreaterThan(0);
    for (const e of errors) {
      expect(e.message).toContain("duplicate anchor 'experience-acme'");
      expect(e.message).toContain('experience-acme');
      expect(e.message).toContain('project-notes');
    }
    expect(errors.map((e) => e.slug).sort()).toEqual(['experience-acme', 'project-notes']);
  });

  it.each(RESERVED_ANCHORS)("rejects an experience anchor equal to the reserved anchor '%s'", (reserved) => {
    const errors = errorsOf(mutate(alexDocs(), 'experience-acme', { anchor: reserved }));
    expect(errors).toEqual([
      expect.objectContaining({ slug: 'experience-acme', message: expect.stringContaining('reserved') }),
    ]);
    expect(errors[0]?.message).toContain('anchor');
  });

  it.each(['Experience-Acme', 'experience_acme', 'experience acme', '-acme', 'acme-', 'acme--two', ''])(
    "rejects the non-kebab-case anchor '%s'",
    (anchor) => {
      const errors = errorsOf(mutate(alexDocs(), 'experience-acme', { anchor }));
      expect(errors).toEqual([
        expect.objectContaining({ slug: 'experience-acme', message: expect.stringContaining('anchor') }),
      ]);
    },
  );

  it('requires exactly one profile doc', () => {
    const none = errorsOf(alexDocs().filter((d) => d.type !== 'profile'));
    expect(none.some((e) => e.message.includes('exactly one profile'))).toBe(true);

    const profile = alexDocs()[0] as CorpusDoc;
    const two = errorsOf([...alexDocs(), { ...profile, slug: 'profile-2' }]);
    expect(two.some((e) => e.message.includes('exactly one profile') && e.message.includes('profile-2'))).toBe(true);
  });

  it('accepts 1 to 3 example_questions', () => {
    for (const questions of [['one'], ['one', 'two'], ['one', 'two', 'three']]) {
      expect(validateCorpus(mutate(alexDocs(), 'profile', { example_questions: questions })).ok).toBe(true);
    }
  });

  it('rejects 0 or 4 example_questions', () => {
    for (const questions of [[], ['one', 'two', 'three', 'four']]) {
      const errors = errorsOf(mutate(alexDocs(), 'profile', { example_questions: questions }));
      expect(errors).toEqual([
        expect.objectContaining({ slug: 'profile', message: expect.stringContaining('must contain 1 to 3 example questions') }),
      ]);
    }
  });

  it('rejects end before start', () => {
    const errors = errorsOf(mutate(alexDocs(), 'experience-acme', { start: '2024-05', end: '2023-01' }));
    expect(errors).toEqual([
      expect.objectContaining({
        slug: 'experience-acme',
        message: expect.stringMatching(/end \(2023-01\) is before start \(2024-05\)/),
      }),
    ]);
  });

  it('accepts an experience with or without a location, and rejects an empty one', () => {
    expect(validateCorpus(mutate(alexDocs(), 'experience-acme', { location: 'Sydney, Australia' }))).toEqual({ ok: true });
    expect(validateCorpus(alexDocs())).toEqual({ ok: true });
    for (const location of ['', '   ']) {
      expect(errorsOf(mutate(alexDocs(), 'experience-acme', { location }))).toEqual([
        expect.objectContaining({ slug: 'experience-acme', message: expect.stringContaining('location') }),
      ]);
    }
  });

  it('accepts an experience with or without achievements, and rejects an empty list or a blank one', () => {
    expect(validateCorpus(mutate(alexDocs(), 'experience-acme', { achievements: ['Cut search latency by half.'] }))).toEqual({ ok: true });
    for (const achievements of [[], ['  '], ['Shipped search.', '']]) {
      expect(errorsOf(mutate(alexDocs(), 'experience-acme', { achievements }))).toEqual([
        expect.objectContaining({ slug: 'experience-acme', message: expect.stringContaining('achievements') }),
      ]);
    }
  });

  it('rejects malformed months', () => {
    const errors = errorsOf(mutate(alexDocs(), 'experience-acme', { start: '2023-13' }));
    expect(errors[0]?.message).toContain('YYYY-MM');
  });

  it("rejects unknown type 'blog' (not in v1)", () => {
    const blog = {
      slug: 'blog-post',
      type: 'blog',
      title: 'A post',
      url: 'https://blog.example.com/a',
      frontmatter: { type: 'blog', title: 'A post' },
      body: '',
    } as unknown as CorpusDoc;
    const errors = errorsOf([...alexDocs(), blog]);
    expect(errors).toEqual([
      expect.objectContaining({ slug: 'blog-post', message: expect.stringContaining("unknown type 'blog'") }),
    ]);
  });

  it('rejects unknown frontmatter keys (typos) with the key named', () => {
    const errors = errorsOf(mutate(alexDocs(), 'experience-acme', { sumary: 'typo' }));
    expect(errors).toEqual([
      expect.objectContaining({ slug: 'experience-acme', message: expect.stringContaining('sumary') }),
    ]);
  });

  it('rejects non-http(s) links', () => {
    const errors = errorsOf(
      mutate(alexDocs(), 'profile', { links: { github: 'javascript:alert(1)', linkedin: 'https://linkedin.com/in/x' } }),
    );
    expect(errors[0]?.slug).toBe('profile');
    expect(errors[0]?.message).toContain('links.github');
  });

  it('rejects duplicate slugs', () => {
    const errors = errorsOf([...alexDocs(), ...alexDocs().filter((d) => d.type === 'how-i-work')]);
    expect(errors.some((e) => e.slug === 'how-i-work' && e.message.includes('duplicate slug'))).toBe(true);
  });
});

describe('anchorOf', () => {
  it('uses fixed anchors for profile and skills, the frontmatter anchor for experience and project, none for how-i-work', () => {
    const anchors = Object.fromEntries(alexDocs().map((d) => [d.slug, anchorOf(d)]));
    expect(anchors).toEqual({
      profile: 'top',
      'experience-acme': 'experience-acme',
      skills: 'skills',
      'project-notes': 'project-notes',
      'how-i-work': null,
    });
  });
});
