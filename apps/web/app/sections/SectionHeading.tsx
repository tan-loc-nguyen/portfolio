/** `> name` heading in the terminal voice (D5). The prompt is decoration (aria-hidden) but visible, so it is marked as a game platform too (D33). */
export function SectionHeading({ id, children }: { id: string; children: string }) {
  return (
    <h2 id={id} className="text-4xl sm:text-5xl">
      <span className="text-accent" aria-hidden="true" data-platform>
        &gt;
      </span>{' '}
      {children}
    </h2>
  );
}
