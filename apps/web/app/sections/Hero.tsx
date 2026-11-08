import type { ProfileFm } from '../content/types';
import { UI } from '../copy';
import { TextLink } from './ExternalLink';

/** D6: name with blinking cursor, one-line summary, plain links. The ask section (Task 8.2) goes right after this. */
export function Hero({ profile, isEmpty }: { profile: ProfileFm; isEmpty: boolean }) {
  const cut = profile.name.lastIndexOf(' ') + 1;
  const lead = profile.name.slice(0, cut);
  const last = profile.name.slice(cut);
  return (
    <section id="top" aria-labelledby="hero-title" className="pb-12 pt-14 sm:pb-16 sm:pt-24">
      <h1
        id="hero-title"
        className="break-words text-[clamp(3.25rem,15.5vw,8.5rem)] leading-[0.9] [text-shadow:0_0_0.1em_var(--glow)]"
      >
        {lead}
        {/* The last word and the cursor wrap together, so the cursor never sits alone on a line. */}
        <span className="whitespace-nowrap">
          {last}
          <span className="cursor" aria-hidden="true" />
        </span>
      </h1>
      <p className="mt-6 max-w-[34ch] text-xl text-fg-strong sm:text-2xl">{profile.tagline}</p>
      <ul className="m-0 mt-8 flex list-none flex-wrap gap-x-6 gap-y-3 p-0">
        <li>
          <TextLink href="/resume.pdf" icon="file-text">Resume<span className="sr-only"> (PDF)</span></TextLink>
        </li>
        <li>
          <TextLink href={profile.links.github} external icon="github">
            GitHub
          </TextLink>
        </li>
        <li>
          <TextLink href={profile.links.linkedin} external icon="linkedin-2">
            LinkedIn
          </TextLink>
        </li>
        <li>
          <TextLink href={`mailto:${profile.email}`} icon="mail">Email</TextLink>
        </li>
      </ul>
      {isEmpty ? (
        <p className="mt-10 max-w-[52ch] text-muted">
          {UI.site.emptyProfile}
        </p>
      ) : null}
    </section>
  );
}
