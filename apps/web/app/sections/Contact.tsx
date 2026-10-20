import type { ProfileFm } from '../content/types';
import { TextLink } from './ExternalLink';
import { SectionHeading } from './SectionHeading';

export function Contact({ profile }: { profile: ProfileFm }) {
  const first = profile.name.split(/\s+/)[0] ?? profile.name;
  return (
    <section id="contact" aria-labelledby="contact-title" className="ground-top py-14 sm:py-20">
      <SectionHeading id="contact-title">contact</SectionHeading>
      <p className="mt-6 max-w-[52ch]">Email is the quickest way to reach {first}.</p>
      {/* The handoff / contact card of the chat (Task 8.x) joins here. */}
      <p className="m-0 mt-6">
        <a
          href={`mailto:${profile.email}`}
          className="px-corners inline-block break-all px-5 py-2.5 font-bold text-on-accent [--px-fill:var(--accent)] hover:text-bg hover:[--px-fill:var(--fg-strong)]"
        >
          {profile.email}
        </a>
      </p>
      <ul className="m-0 mt-6 flex list-none flex-wrap gap-x-6 gap-y-2 p-0">
        <li>
          <TextLink href={profile.links.github} external>
            GitHub
          </TextLink>
        </li>
        <li>
          <TextLink href={profile.links.linkedin} external>
            LinkedIn
          </TextLink>
        </li>
        <li>
          <TextLink href="/resume.pdf">Resume (PDF)</TextLink>
        </li>
      </ul>
    </section>
  );
}
