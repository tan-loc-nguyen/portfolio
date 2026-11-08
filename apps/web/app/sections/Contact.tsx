import type { ProfileFm } from '../content/types';
import { contactLine } from '../copy';
import { TextLink } from './ExternalLink';
import { GroundLine } from '../ui/ground-line';
import { SayHello } from './SayHello';
import { SectionHeading } from './SectionHeading';

export function Contact({ profile }: { profile: ProfileFm }) {
  const first = profile.name.split(/\s+/)[0] ?? profile.name;
  return (
    <section id="contact" aria-labelledby="contact-title" className="ground-top py-12 sm:py-16">
      <GroundLine />
      <SectionHeading id="contact-title">contact</SectionHeading>
      <p className="mt-10 max-w-[52ch]">{contactLine(first)}</p>
      {/* The handoff / contact card of the chat (Task 8.x) joins here. */}
      <div className="mt-6">
        <SayHello email={profile.email} first={first} />
      </div>
      <ul className="m-0 mt-6 flex list-none flex-wrap gap-x-6 gap-y-2 p-0">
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
    </section>
  );
}
