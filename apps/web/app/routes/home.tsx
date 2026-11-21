import { chatEnabled } from '../chat/config';
import { ChatHost } from '../chat/ChatHost';
import { firstName } from '../chat/copy';
import { GameHost } from '../game/entry/GameHost';
import { loadSiteContent, loadSiteContentOnce, resolveSiteUrl } from '../content/load.server';
import type { Route } from './+types/home';
import { AskSection } from '../sections/AskSection';
import { Contact } from '../sections/Contact';
import { Experience } from '../sections/Experience';
import { Footer } from '../sections/Footer';
import { Header, type NavItem } from '../sections/Header';
import { Hero } from '../sections/Hero';
import { Projects } from '../sections/Projects';
import { Skills } from '../sections/Skills';

// Build-time (D21, D22): runs once while React Router prerenders `/`; nothing of it ships to the browser.
export async function loader() {
  // e2e and game scripts build with `--mode example-corpus`, so they never depend on data/personal (a mode `example` would load .env.example).
  const options = { example: import.meta.env.MODE === 'example-corpus' };
  // Once per build; in dev every request re-reads, so edited content shows up.
  const content = await (import.meta.env.DEV ? loadSiteContent(options) : loadSiteContentOnce(options));
  return { content, siteUrl: resolveSiteUrl(), year: new Date().getFullYear() };
}

export const meta: Route.MetaFunction = ({ loaderData }) => {
  const profile = loaderData?.content.profile;
  if (!profile) return []; // the loader failed: the error boundary renders, there is nothing to describe
  const title = `${profile.name}: ${profile.tagline.replace(/\.$/, '')}`;
  const siteUrl = loaderData?.siteUrl;
  const image = siteUrl ? `${siteUrl}/og.png` : null; // previews need an absolute URL
  const imageAlt = `${profile.name} in pixel letters, above a prompt that says: ask about ${firstName(profile.name)}'s work`;
  return [
    { title },
    { name: 'description', content: profile.tagline },
    { property: 'og:title', content: title },
    { property: 'og:description', content: profile.tagline },
    { property: 'og:type', content: 'website' },
    ...(siteUrl ? [{ property: 'og:url', content: siteUrl }] : []),
    ...(image
      ? [
          { property: 'og:image', content: image },
          { property: 'og:image:type', content: 'image/png' },
          { property: 'og:image:width', content: '1200' },
          { property: 'og:image:height', content: '630' },
          { property: 'og:image:alt', content: imageAlt },
          { name: 'twitter:image', content: image },
          { name: 'twitter:image:alt', content: imageAlt },
        ]
      : []),
    { name: 'twitter:card', content: image ? 'summary_large_image' : 'summary' },
    { name: 'twitter:title', content: title },
    { name: 'twitter:description', content: profile.tagline },
  ];
};

export default function Home({ loaderData }: Route.ComponentProps) {
  const { content, year } = loaderData;
  const { profile } = content;
  const hasExperience = content.experience.length > 0;
  const hasSkills = content.skills !== null;
  const hasProjects = content.projects.length > 0;
  const chat = chatEnabled();

  // Sections without content are left out, and so are their nav links (D29: hero and contact only).
  const nav: NavItem[] = [
    ...(hasExperience ? [{ href: '#experience', label: 'experience' }] : []),
    ...(hasProjects ? [{ href: '#projects', label: 'projects' }] : []),
    ...(hasSkills ? [{ href: '#skills', label: 'skills' }] : []),
    { href: '#contact', label: 'contact' },
  ];

  return (
    <>
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-20 focus:bg-fg-strong focus:px-4 focus:py-2 focus:font-bold focus:text-bg"
      >
        Skip to content
      </a>
      <Header name={profile.name} items={nav} chatEnabled={chat} />
      <main id="main" tabIndex={-1} className="mx-auto max-w-4xl px-5 outline-none sm:px-8">
        <Hero profile={profile} isEmpty={!hasExperience && !hasSkills && !hasProjects} />
        <AskSection profile={profile} chatEnabled={chat} />
        {hasExperience ? <Experience items={content.experience} /> : null}
        {hasProjects ? <Projects items={content.projects} /> : null}
        {content.skills ? <Skills skills={content.skills} /> : null}
        <Contact profile={profile} />
      </main>
      <div className="mx-auto max-w-4xl px-5 sm:px-8">
        <Footer name={profile.name} year={year} />
      </div>
      {/* The chat itself is a separate chunk, mounted on the first open (D8) and kept mounted after. */}
      {/* The game (D24): a lazy easter egg; this is only its live region and the mount point (Task 9.4). */}
      <GameHost first={firstName(profile.name)} />
      {chat ? <ChatHost info={{ first: firstName(profile.name), email: profile.email, linkedin: profile.links.linkedin }} /> : null}
    </>
  );
}
