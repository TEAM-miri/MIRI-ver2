// The study streak (GET /api/v1/study/streak). No Expo dependencies, so Node tests can run it.

import { isObject } from './envelope.ts';

// In days, in Korea time (the server counts them).
export type StudyStreak = { current: number; longest: number; studiedToday: boolean };

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

/** Undefined when the answer isn't shaped as expected, or contradicts itself. */
export function toStreak(raw: unknown): StudyStreak | undefined {
  if (!isObject(raw)) return undefined;
  const { current_streak: current, longest_streak: longest, studied_today: studiedToday } = raw;
  if (!isCount(current) || !isCount(longest) || typeof studiedToday !== 'boolean') return undefined;
  if (longest < current || (studiedToday && current === 0)) return undefined;
  return { current, longest, studiedToday };
}
