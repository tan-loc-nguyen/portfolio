import type { ProfileFm } from '../content/types';
import { contactLine } from '../copy';
import { Button } from '../ui/button';
import { TextLink } from './ExternalLink';
import { GroundLine } from '../ui/ground-line';
import { SectionHeading } from './SectionHeading';

export function Contact({ profile }: { profile: ProfileFm }) {
  const first = profile.name.split(/\s+/)[0] ?? profile.name;
  return (
    <section id="contact" aria-labelledby="contact-title" className="ground-top py-12 sm:py-16">
      <GroundLine />
      <SectionHeading id="contact-title">contact</SectionHeading>
      <p className="mt-10 max-w-[52ch]">{contactLine(first)}</p>
      {/* The handoff / contact card of the chat (Task 8.x) joins here. */}
      <p className="m-0 mt-6">
        <Button href={`mailto:${profile.email}`} variant="primary" className="break-all">
          {profile.email}
        </Button>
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
          <TextLink href="/resume.pdf">Resume<span className="sr-only"> (PDF)</span></TextLink>
        </li>
      </ul>
    </section>
  );
}
