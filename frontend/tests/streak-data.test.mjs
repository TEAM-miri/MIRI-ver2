import assert from 'node:assert/strict';
import test from 'node:test';
import { toStreak } from '../src/api/streak-data.ts';

const row = { current_streak: 2, longest_streak: 5, studied_today: true, last_study_date: '2026-11-25' };

test('the streak is read, also before the first quiz', () => {
  assert.deepEqual(toStreak(row), { current: 2, longest: 5, studiedToday: true });
  assert.deepEqual(toStreak({ current_streak: 0, longest_streak: 0, studied_today: false, last_study_date: null }),
    { current: 0, longest: 0, studiedToday: false });
});

test('a streak that is broken or contradicts itself is not shown', () => {
  for (const bad of [{ current_streak: -1 }, { current_streak: 1.5 }, { longest_streak: '5' }, { studied_today: 1 }, { longest_streak: 1 }, { current_streak: 0 }]) {
    assert.equal(toStreak({ ...row, ...bad }), undefined, JSON.stringify(bad));
  }
  for (const bad of [null, [], [row]]) assert.equal(toStreak(bad), undefined);
});
