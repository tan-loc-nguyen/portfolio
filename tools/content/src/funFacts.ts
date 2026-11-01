import { z } from 'zod';

// D25: random fun facts that are NOT about the owner; the owner reviews them before launch.
const fact = z
  .string()
  .min(20)
  .max(109)
  .refine((f) => f === f.trim(), 'must be trimmed')
  .refine((f) => !/[\r\n\t<>]/.test(f), 'must be one line without angle brackets')
  .refine((f) => f.endsWith('.'), 'must end with a full stop')
  .refine((f) => !/\b(portfolio|studies show|scientists say|some say)\b/i.test(f), 'must not be about the site or hedge ("studies show")');

export const FunFactsSchema = z
  .array(fact)
  .min(25, 'needs at least 25 facts')
  .refine((facts) => new Set(facts.map((f) => f.trim().toLowerCase())).size === facts.length, 'has a duplicate (ignoring case)');
