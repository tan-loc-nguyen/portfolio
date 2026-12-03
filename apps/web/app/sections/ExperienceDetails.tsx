import { useIsDesktop } from '../chat/useIsDesktop';
import { formatDateRange } from '../content/format';
import type { ExperienceFm } from '../content/types';
import { UI } from '../copy';
import { Sheet, SheetContent } from '../ui/sheet';
import { useBackToClose } from '../ui/useBackToClose';

/** A job's achievements in a modal: a centred box from 1024px, full screen below, where the Back gesture closes it. */
export default function ExperienceDetails({ job, open, opener, onClose }: { job: ExperienceFm; open: boolean; opener: HTMLElement; onClose: () => void }) {
  const isDesktop = useIsDesktop();
  const requestClose = useBackToClose({ push: open && !isDesktop, hash: '#details', marker: 'detailsOpen', close: onClose });

  return (
    <Sheet open={open} onOpenChange={(next) => !next && requestClose()}>
      <SheetContent
        side="center"
        className="experience-details"
        title={job.company}
        closeLabel={UI.experience.closeLabel}
        description={
          <>
            <span className="block font-bold text-fg-strong">{job.role}</span>
            <span className="block text-muted">{[formatDateRange(job.start, job.end), job.location].filter(Boolean).join(' · ')}</span>
          </>
        }
        // no Radix trigger: the entry's button gets the focus back
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          if (opener.isConnected) opener.focus();
        }}
      >
        <ul className="experience-achievements">
          {job.achievements?.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
      </SheetContent>
    </Sheet>
  );
}
