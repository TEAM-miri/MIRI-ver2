import assert from 'node:assert/strict';
import test from 'node:test';
import { currentStrings, setCurrentLanguage, translations } from '../src/strings.ts';

const LANGUAGES = ['ko', 'en', 'ja'];

// Every entry as "path → value", e.g. "home.camera" → '카메라'.
function flatten(object, prefix = '') {
  return Object.entries(object).flatMap(([key, value]) =>
    value && typeof value === 'object' ? flatten(value, `${prefix}${key}.`) : [[`${prefix}${key}`, value]],
  );
}

test('the app has Korean, English and Japanese text', () => {
  assert.deepEqual(Object.keys(translations).sort(), [...LANGUAGES].sort());
});

test('every language has every entry, of the same kind', () => {
  const korean = new Map(flatten(translations.ko));
  for (const language of LANGUAGES) {
    const entries = new Map(flatten(translations[language]));
    assert.deepEqual([...entries.keys()].sort(), [...korean.keys()].sort(), `${language} entries`);
    for (const [path, value] of entries) {
      const original = korean.get(path);
      assert.equal(typeof value, typeof original, `${language}: ${path}`);
      if (typeof value === 'function') assert.equal(value.length, original.length, `${language}: ${path} arguments`);
    }
  }
});

test('no entry is empty, including the ones made from values', () => {
  for (const language of LANGUAGES) {
    for (const [path, value] of flatten(translations[language])) {
      const shown = typeof value === 'function' ? value(...Array.from({ length: value.length }, () => 3)) : value;
      assert.equal(typeof shown, 'string', `${language}: ${path}`);
      assert.ok(shown.trim().length > 0, `${language}: ${path} is empty`);
    }
  }
});

test('code outside screens follows the chosen language', () => {
  setCurrentLanguage('ja');
  assert.equal(currentStrings(), translations.ja);
  setCurrentLanguage('en');
  assert.equal(currentStrings(), translations.en);
  setCurrentLanguage('ko');
});
