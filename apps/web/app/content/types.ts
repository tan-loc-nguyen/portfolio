import type { Frontmatter } from '@portfolio/shared';

// The shared schema exports one `Frontmatter` union; the page works with its members by name.
export type ProfileFm = Extract<Frontmatter, { type: 'profile' }>;
export type ExperienceFm = Extract<Frontmatter, { type: 'experience' }>;
export type SkillsFm = Extract<Frontmatter, { type: 'skills' }>;
export type ProjectFm = Extract<Frontmatter, { type: 'project' }>;

/** What the page renders (D21): the structured frontmatter of the active corpus version, nothing else. */
export type SiteContent = {
  profile: ProfileFm | null;
  experience: ExperienceFm[];
  skills: SkillsFm | null;
  projects: ProjectFm[];
  versionId: string | null;
};
