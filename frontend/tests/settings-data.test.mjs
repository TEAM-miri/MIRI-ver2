import assert from 'node:assert/strict';
import test from 'node:test';
import {
  defaultSettings,
  fromProfileRow,
  invalidFields,
  sameSettings,
  toProfileUpdate,
  toSettings,
  toSettingsBody,
  usableSettings,
} from '../src/api/settings-data.ts';

const valid = { studyLanguage: 'ja', meaningLanguage: 'ko', level: 'intermediate', targetWordCount: 12 };

test('valid settings have no invalid fields', () => {
  assert.deepEqual(invalidFields(valid), []);
  assert.deepEqual(invalidFields(defaultSettings('ko')), []);
});

test('each invalid value is reported, so it cannot be submitted', () => {
  assert.deepEqual(invalidFields({ ...valid, studyLanguage: 'fr' }), ['studyLanguage']);
  assert.deepEqual(invalidFields({ ...valid, meaningLanguage: '' }), ['meaningLanguage']);
  assert.deepEqual(invalidFields({ ...valid, level: '초급' }), ['level'], 'the old Korean value is not valid any more');
  for (const count of [0, 21, 2.5, Number.NaN]) {
    assert.deepEqual(invalidFields({ ...valid, targetWordCount: count }), ['targetWordCount'], String(count));
  }
  assert.deepEqual(invalidFields({ ...valid, targetWordCount: 1 }), []);
  assert.deepEqual(invalidFields({ ...valid, targetWordCount: 20 }), []);
});

test('the API body uses the exact field names and values', () => {
  assert.deepEqual(toSettingsBody(valid), { study_language: 'ja', meaning_language: 'ko', level: 'intermediate', target_word_count: 12 });
});

test('a settings answer converts back; null means never saved; a broken one is rejected', () => {
  assert.deepEqual(toSettings(toSettingsBody(valid)), { settings: valid });
  assert.deepEqual(toSettings(null), { settings: null });
  assert.equal(toSettings({ study_language: 'ja' }), undefined);
  assert.equal(toSettings([]), undefined);
  assert.equal(toSettings('x'), undefined);
});

test('values the server sends are kept as they are, so the screen can flag them', () => {
  const { settings } = toSettings({ study_language: 'ja', meaning_language: 'ko', level: 'expert', target_word_count: 40 });
  assert.deepEqual(invalidFields(settings), ['level', 'targetWordCount']);
});

test('a profile row fills unset columns with defaults and keeps the phone-side study language', () => {
  assert.deepEqual(fromProfileRow({ default_level: null, default_word_count: null, meaning_language: 'ko' }, undefined),
    { studyLanguage: 'en', meaningLanguage: 'ko', level: 'beginner', targetWordCount: 10 });
  assert.deepEqual(fromProfileRow({ default_level: 'advanced', default_word_count: 15, meaning_language: 'en' }, 'ko'),
    { studyLanguage: 'ko', meaningLanguage: 'en', level: 'advanced', targetWordCount: 15 });
  assert.equal(fromProfileRow(null, 'en'), undefined);
  assert.deepEqual(toProfileUpdate(valid), { default_level: 'intermediate', default_word_count: 12, meaning_language: 'ko', learning_language: 'ja' });
});

test('sameSettings compares every field', () => {
  assert.ok(sameSettings(valid, { ...valid }));
  assert.ok(!sameSettings(valid, { ...valid, targetWordCount: 11 }));
});

test('usableSettings swaps only the invalid fields for defaults', () => {
  const defaults = defaultSettings('ko');
  assert.equal(usableSettings(valid, defaults), valid, 'valid settings are returned as they are');
  assert.deepEqual(usableSettings({ ...valid, level: 'expert', targetWordCount: 40 }, defaults),
    { ...valid, level: 'beginner', targetWordCount: 10 });
});

test('server learning language overrides an old phone copy', () => {
  assert.equal(fromProfileRow({ learning_language: 'ja', meaning_language: 'ko' }, 'en').studyLanguage, 'ja');
});
