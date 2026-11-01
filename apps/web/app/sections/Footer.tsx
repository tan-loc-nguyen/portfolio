import { footerLine } from '../copy';
import { PlayGameLink } from '../game/entry/PlayGameLink';
import { GroundLine } from '../ui/ground-line';

export function Footer({ name, year }: { name: string; year: number }) {
  return (
    <footer className="ground-top py-8 text-sm text-muted">
      <GroundLine />
      <p className="m-0 max-w-[62ch]">
        {footerLine(name, year)}
      </p>
      <PlayGameLink />
    </footer>
  );
}
