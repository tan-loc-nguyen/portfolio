import { describe, expect, it } from 'vitest';
import type { ExperienceFm, ProjectFm } from './types';
import { formatDateRange, formatMonth, sortExperience, sortProjects } from './format';

const exp = (start: string, end: string | null, anchor: string): ExperienceFm => ({
  type: 'experience',
  title: anchor,
  company: anchor,
  role: 'Engineer',
  start,
  end,
  anchor,
  summary: 'x',
});

const proj = (order: number, anchor: string): ProjectFm => ({
  type: 'project',
  title: anchor,
  summary: 'x',
  tech: [],
  order,
  anchor,
});

describe('formatMonth', () => {
  it('spells the month in English without Intl or locale', () => {
    expect(formatMonth('2023-01')).toBe('Jan 2023');
    expect(formatMonth('2019-03')).toBe('Mar 2019');
    expect(formatMonth('2022-12')).toBe('Dec 2022');
  });
});

describe('formatDateRange', () => {
  it('shows "present" for a null end', () => {
    expect(formatDateRange('2023-01', null)).toBe('Jan 2023 – present');
  });
  it('shows both ends otherwise', () => {
    expect(formatDateRange('2019-03', '2022-12')).toBe('Mar 2019 – Dec 2022');
  });
  it('collapses a one-month stint to a single month', () => {
    expect(formatDateRange('2020-05', '2020-05')).toBe('May 2020');
  });
});

describe('sortExperience', () => {
  it('sorts by start, newest first, without mutating the input', () => {
    const input = [exp('2019-03', '2022-12', 'a'), exp('2023-01', null, 'b'), exp('2021-06', '2021-09', 'c')];
    const sorted = sortExperience(input);
    expect(sorted.map((e) => e.anchor)).toEqual(['b', 'c', 'a']);
    expect(input.map((e) => e.anchor)).toEqual(['a', 'b', 'c']);
  });
  it('puts current roles first, even when they started earlier, then the rest newest first', () => {
    const sorted = sortExperience([exp('2025-05', '2026-09', 'ended-later'), exp('2024-07', null, 'current'), exp('2024-02', '2024-08', 'older')]);
    expect(sorted.map((e) => e.anchor)).toEqual(['current', 'ended-later', 'older']);
  });
  it('orders several current roles by start, newest first', () => {
    const sorted = sortExperience([exp('2021-01', null, 'old-current'), exp('2023-01', null, 'new-current'), exp('2024-01', '2024-06', 'ended')]);
    expect(sorted.map((e) => e.anchor)).toEqual(['new-current', 'old-current', 'ended']);
  });
  it('puts the current role first on equal starts, then keeps the input order (stable)', () => {
    const sorted = sortExperience([exp('2020-01', '2021-01', 'x'), exp('2020-01', null, 'y'), exp('2020-01', '2021-01', 'z')]);
    expect(sorted.map((e) => e.anchor)).toEqual(['y', 'x', 'z']);
  });
});

describe('sortProjects', () => {
  it('sorts by order ascending and is stable on ties', () => {
    const sorted = sortProjects([proj(2, 'b'), proj(1, 'a'), proj(2, 'c'), proj(1, 'd')]);
    expect(sorted.map((p) => p.anchor)).toEqual(['a', 'd', 'b', 'c']);
  });
});
