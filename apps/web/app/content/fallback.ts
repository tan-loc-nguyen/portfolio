import type { ProfileFm, SiteContent } from './types';

// D29: with no active corpus the page shows only the hero and contact sections, built from this.
// TODO(owner): replace the email and both links with the real ones before launch (Phase 11 checklist). Until then
// the page links to placeholders on purpose: no real email address lives in the repo.
// TODO(owner): confirm the tagline wording.
const FALLBACK_PROFILE: ProfileFm = {
  type: 'profile',
  title: 'Tan Nguyen',
  name: 'Tan Nguyen',
  tagline: 'Software engineer building web products and the AI features inside them.',
  email: 'hello@example.com',
  links: { github: 'https://github.com/', linkedin: 'https://www.linkedin.com/' },
  // Not shown anywhere yet (the ask section, Task 8.2, uses the corpus's own questions).
  example_questions: ['What does Tan work on?', 'Which technologies does Tan use?', 'Where can I read more?'],
};

export const FALLBACK_CONTENT: SiteContent = {
  profile: FALLBACK_PROFILE,
  experience: [],
  skills: null,
  projects: [],
  versionId: null,
};
