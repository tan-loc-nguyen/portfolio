import { lazy, Suspense, useCallback, useState } from 'react';
import { formatDateRange } from '../content/format';
import type { ExperienceFm } from '../content/types';
import { UI } from '../copy';
import { cn } from '../ui/cn';
import { GroundLine } from '../ui/ground-line';
import { loadDetails, prefetchDetailsProps } from './detailsLoader';
import { SectionHeading } from './SectionHeading';

const ExperienceDetails = lazy(loadDetails);

type Shown = { job: ExperienceFm; open: boolean; opener: HTMLElement };

export function Experience({ items }: { items: ExperienceFm[] }) {
  // kept after closing, so the pop-up can play its closing animation
  const [shown, setShown] = useState<Shown | null>(null);
  const close = useCallback(() => setShown((s) => (s ? { ...s, open: false } : s)), []);

  return (
    <section id="experience" aria-labelledby="experience-title" className="ground-top py-12 sm:py-16">
      <GroundLine />
      <SectionHeading id="experience-title">experience</SectionHeading>
      <ol className="m-0 mt-10 list-none space-y-12 p-0">
        {items.map((job) => (
          <li key={job.anchor}>
            <article id={job.anchor} className={cn('grid gap-1 md:grid-cols-[11rem_1fr] md:gap-x-8', job.achievements && 'experience-entry')}>
              <div className="text-sm text-muted md:pt-2">
                <p className="m-0">{formatDateRange(job.start, job.end)}</p>
                {job.location !== undefined && <p className="m-0">{job.location}</p>}
              </div>
              <div>
                <h3 className="text-3xl sm:text-4xl">{job.company}</h3>
                <p className="m-0 mt-1 font-bold text-fg-strong">{job.role}</p>
                <p className="m-0 mt-3 max-w-[62ch]">{job.summary}</p>
                {job.achievements ? (
                  <p className="experience-cue" data-experience-cue="" aria-hidden="true">
                    {`› ${UI.experience.seeDetails}`}
                  </p>
                ) : null}
              </div>
              {job.achievements ? (
                // covers the whole entry; not a game platform, so the level stays as it was
                <button
                  type="button"
                  className="experience-open"
                  aria-label={`${job.company}: ${UI.experience.seeDetails}`}
                  data-no-platform=""
                  onClick={(e) => setShown({ job, open: true, opener: e.currentTarget })}
                  {...prefetchDetailsProps}
                />
              ) : null}
            </article>
          </li>
        ))}
      </ol>
      {shown ? (
        <Suspense fallback={null}>
          <ExperienceDetails job={shown.job} open={shown.open} opener={shown.opener} onClose={close} />
        </Suspense>
      ) : null}
    </section>
  );
}
