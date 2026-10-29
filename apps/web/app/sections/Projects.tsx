import type { ProjectFm } from '../content/types';
import { ChipList } from './ChipList';
import { TextLink } from './ExternalLink';
import { GroundLine } from '../ui/ground-line';
import { SectionHeading } from './SectionHeading';

export function Projects({ items }: { items: ProjectFm[] }) {
  return (
    <section id="projects" aria-labelledby="projects-title" className="ground-top py-14 sm:py-20">
      <GroundLine />
      <SectionHeading id="projects-title">projects</SectionHeading>
      <ul className="m-0 mt-10 list-none space-y-14 p-0">
        {items.map((project) => (
          <li key={project.anchor}>
            <article id={project.anchor}>
              <h3 className="text-3xl sm:text-4xl">{project.title}</h3>
              <p className="m-0 mt-3 max-w-[62ch]">{project.summary}</p>
              {project.tech.length > 0 ? (
                <div className="mt-4">
                  <ChipList items={project.tech} label={`${project.title}: technologies`} />
                </div>
              ) : null}
              {project.url || project.repo ? (
                <ul className="m-0 mt-5 flex list-none flex-wrap gap-x-6 gap-y-2 p-0">
                  {project.url ? (
                    <li>
                      <TextLink href={project.url} external>
                        Live project<span className="sr-only">: {project.title}</span>
                      </TextLink>
                    </li>
                  ) : null}
                  {project.repo ? (
                    <li>
                      <TextLink href={project.repo} external>
                        Source code<span className="sr-only">: {project.title}</span>
                      </TextLink>
                    </li>
                  ) : null}
                </ul>
              ) : null}
            </article>
          </li>
        ))}
      </ul>
    </section>
  );
}
