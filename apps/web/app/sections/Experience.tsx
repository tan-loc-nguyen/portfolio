import { formatDateRange } from '../content/format';
import type { ExperienceFm } from '../content/types';
import { GroundLine } from '../ui/ground-line';
import { SectionHeading } from './SectionHeading';

export function Experience({ items }: { items: ExperienceFm[] }) {
  return (
    <section id="experience" aria-labelledby="experience-title" className="ground-top py-12 sm:py-16">
      <GroundLine />
      <SectionHeading id="experience-title">experience</SectionHeading>
      <ol className="m-0 mt-10 list-none space-y-12 p-0">
        {items.map((job) => (
          <li key={job.anchor}>
            <article id={job.anchor} className="grid gap-1 md:grid-cols-[11rem_1fr] md:gap-x-8">
              <div className="text-sm text-muted md:pt-2">
                <p className="m-0">{formatDateRange(job.start, job.end)}</p>
                {job.location !== undefined && <p className="m-0">{job.location}</p>}
              </div>
              <div>
                <h3 className="text-3xl sm:text-4xl">{job.company}</h3>
                <p className="m-0 mt-1 font-bold text-fg-strong">{job.role}</p>
                <p className="m-0 mt-3 max-w-[62ch]">{job.summary}</p>
              </div>
            </article>
          </li>
        ))}
      </ol>
    </section>
  );
}
