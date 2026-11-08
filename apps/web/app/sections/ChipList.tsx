/** Plain list of short labels (skills, tech). Not interactive: the chip's stepped corners on a 1px border, nothing to press. */
export function ChipList({ items, label }: { items: readonly string[]; label: string }) {
  return (
    <ul aria-label={label} className="m-0 flex list-none flex-wrap gap-2 p-0">
      {items.map((item) => (
        <li key={item} className="px-corners px-tag text-sm text-fg-strong">
          {item}
        </li>
      ))}
    </ul>
  );
}
