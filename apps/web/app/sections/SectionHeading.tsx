/** `> name` heading in the terminal voice (D5). The prompt is decoration; the heading text is the name. */
export function SectionHeading({ id, children }: { id: string; children: string }) {
  return (
    <h2 id={id} className="text-4xl sm:text-5xl">
      <span className="text-accent" aria-hidden="true">
        &gt;
      </span>{' '}
      {children}
    </h2>
  );
}
