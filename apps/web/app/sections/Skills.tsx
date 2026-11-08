import type { SkillsFm } from '../content/types';
import { ChipList } from './ChipList';
import { GroundLine } from '../ui/ground-line';
import { SectionHeading } from './SectionHeading';

export function Skills({ skills }: { skills: SkillsFm }) {
  return (
    <section id="skills" aria-labelledby="skills-title" className="ground-top py-12 sm:py-16">
      <GroundLine />
      <SectionHeading id="skills-title">skills</SectionHeading>
      <div className="mt-10 grid gap-x-10 gap-y-9 sm:grid-cols-2">
        {skills.groups.map((group) => (
          <div key={group.name}>
            <h3 className="mb-3 text-2xl sm:text-3xl">{group.name}</h3>
            <ChipList items={group.items} label={group.name} icons />
          </div>
        ))}
      </div>
    </section>
  );
}
