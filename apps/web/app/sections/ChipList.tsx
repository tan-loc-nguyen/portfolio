/** Plain list of short labels (skills, tech). Not interactive, so square corners (D7). */
export function ChipList({ items, label }: { items: readonly string[]; label: string }) {
  return (
    <ul aria-label={label} className="m-0 flex list-none flex-wrap gap-2 p-0">
      {items.map((item) => (
        <li key={item} className="border border-line px-2.5 py-0.5 text-sm text-fg-strong">
          {item}
        </li>
      ))}
    </ul>
  );
}
