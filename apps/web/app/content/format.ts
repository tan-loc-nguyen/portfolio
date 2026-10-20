import type { ExperienceFm, ProjectFm } from './types';

// Spelled out here (no Intl): the same text at build time and in every browser and locale.
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

/** 'YYYY-MM' (validated by the corpus schema) to 'Jan 2023'. */
export function formatMonth(month: string): string {
  const [year = '', mm = ''] = month.split('-');
  return `${MONTHS[Number(mm) - 1] ?? mm} ${year}`;
}

/** 'Jan 2023 – present' for a null end; a stint inside one month is just that month. */
export function formatDateRange(start: string, end: string | null): string {
  if (end === null) return `${formatMonth(start)} – present`;
  if (end === start) return formatMonth(start);
  return `${formatMonth(start)} – ${formatMonth(end)}`;
}

/** Newest start first; on equal starts the current role first; otherwise the input order (Array.sort is stable). */
export function sortExperience(items: readonly ExperienceFm[]): ExperienceFm[] {
  return [...items].sort((a, b) => {
    if (a.start !== b.start) return a.start < b.start ? 1 : -1;
    if ((a.end === null) !== (b.end === null)) return a.end === null ? -1 : 1;
    return 0;
  });
}

export function sortProjects(items: readonly ProjectFm[]): ProjectFm[] {
  return [...items].sort((a, b) => a.order - b.order);
}
