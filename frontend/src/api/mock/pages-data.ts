// Fake page texts and vocabulary shared by every mock. The passages are original text
// written for testing.

import type { PartOfSpeech } from '../response-data';

// Written compactly here; scan.ts turns each item into the AI v11 word format.
export type RawItem = { word: string; meaning: string; example: string; reading?: string; lemma: string; surface_form: string; pos: PartOfSpeech };
export type RawPage = { language: 'en' | 'ja' | 'ko'; extracted_text: string; vocabulary: RawItem[] };

export const englishPage: RawPage = {
  language: 'en',
  extracted_text:
    'The old lighthouse keeper had grown reluctant to leave his post, even in the harshest weather.\n' +
    'Each night he would meticulously polish the lens, as if the ships still depended on him.\n' +
    'The villagers found his devotion peculiar, but they never dared to say so.',
  vocabulary: [
    {
      word: 'reluctant',
      lemma: 'reluctant',
      pos: 'adjective',
      surface_form: 'reluctant',
      meaning: '꺼리는, 마지못해 하는',
      example: 'The old lighthouse keeper had grown reluctant to leave his post, even in the harshest weather.',
    },
    {
      word: 'harsh',
      lemma: 'harsh',
      pos: 'adjective',
      surface_form: 'harshest',
      meaning: '혹독한, 가혹한',
      example: 'The old lighthouse keeper had grown reluctant to leave his post, even in the harshest weather.',
    },
    {
      word: 'meticulously',
      lemma: 'meticulously',
      pos: 'adverb',
      surface_form: 'meticulously',
      meaning: '꼼꼼하게, 세심하게',
      example: 'Each night he would meticulously polish the lens, as if the ships still depended on him.',
    },
    {
      word: 'devotion',
      lemma: 'devotion',
      pos: 'noun',
      surface_form: 'devotion',
      meaning: '헌신, 정성',
      example: 'The villagers found his devotion peculiar, but they never dared to say so.',
    },
    {
      word: 'peculiar',
      lemma: 'peculiar',
      pos: 'adjective',
      surface_form: 'peculiar',
      meaning: '이상한, 별난',
      example: 'The villagers found his devotion peculiar, but they never dared to say so.',
    },
    {
      word: 'dare',
      lemma: 'dare',
      pos: 'verb',
      surface_form: 'dared',
      meaning: '감히 ~하다',
      example: 'The villagers found his devotion peculiar, but they never dared to say so.',
    },
  ],
};

// Japanese items include `reading`, a field the backend doesn't send yet.
export const japanesePage: RawPage = {
  language: 'ja',
  extracted_text:
    '彼女は扉の前で一瞬躊躇したが、やがて静かにノックした。\n' +
    '部屋の中からは返事がなく、ただ時計の音だけが響いていた。\n' +
    '彼女は覚悟を決めて、ゆっくりと扉を開けた。',
  vocabulary: [
    {
      word: '躊躇',
      lemma: '躊躇',
      pos: 'noun',
      surface_form: '躊躇',
      reading: 'ちゅうちょ',
      meaning: '주저함, 망설임',
      example: '彼女は扉の前で一瞬躊躇したが、やがて静かにノックした。',
    },
    {
      word: '一瞬',
      lemma: '一瞬',
      pos: 'noun',
      surface_form: '一瞬',
      reading: 'いっしゅん',
      meaning: '한순간, 잠깐',
      example: '彼女は扉の前で一瞬躊躇したが、やがて静かにノックした。',
    },
    {
      word: '扉',
      lemma: '扉',
      pos: 'noun',
      surface_form: '扉',
      reading: 'とびら',
      meaning: '문, 문짝',
      example: '彼女は覚悟を決めて、ゆっくりと扉を開けた。',
    },
    {
      // Dictionary form; the sentence uses 響いて, so the highlight relies on surface_form.
      word: '響く',
      lemma: '響く',
      pos: 'verb',
      surface_form: '響いて',
      reading: 'ひびく',
      meaning: '(소리가) 울리다, 울려 퍼지다',
      example: '部屋の中からは返事がなく、ただ時計の音だけが響いていた。',
    },
    {
      word: '覚悟',
      lemma: '覚悟',
      pos: 'noun',
      surface_form: '覚悟',
      reading: 'かくご',
      meaning: '각오, 마음의 준비',
      example: '彼女は覚悟を決めて、ゆっくりと扉を開けた。',
    },
  ],
};

export const koreanPage: RawPage = {
  language: 'ko',
  extracted_text:
    '골목 끝 작은 서점은 오늘도 한산했다.\n' +
    '주인은 먼지 쌓인 책을 하나씩 정성스럽게 닦으며 손님을 기다렸다.\n' +
    '창밖으로 스치는 바람이 유난히 서늘하게 느껴졌다.',
  vocabulary: [
    {
      word: '골목',
      lemma: '골목',
      pos: 'noun',
      surface_form: '골목',
      meaning: '큰길에서 들어가 동네 안으로 이어진 좁은 길',
      example: '골목 끝 작은 서점은 오늘도 한산했다.',
    },
    {
      word: '한산하다',
      lemma: '한산하다',
      pos: 'adjective',
      surface_form: '한산했다',
      meaning: '사람이 적어 조용하고 한가하다',
      example: '골목 끝 작은 서점은 오늘도 한산했다.',
    },
    {
      word: '정성스럽다',
      lemma: '정성스럽다',
      pos: 'adjective',
      surface_form: '정성스럽게',
      meaning: '온갖 힘을 다하려는 참되고 성실한 마음이 있다',
      example: '주인은 먼지 쌓인 책을 하나씩 정성스럽게 닦으며 손님을 기다렸다.',
    },
    {
      word: '유난히',
      lemma: '유난히',
      pos: 'adverb',
      surface_form: '유난히',
      meaning: '보통과 아주 다르게',
      example: '창밖으로 스치는 바람이 유난히 서늘하게 느껴졌다.',
    },
    {
      word: '서늘하다',
      lemma: '서늘하다',
      pos: 'adjective',
      surface_form: '서늘하게',
      meaning: '물체의 온도나 공기가 조금 찬 느낌이 있다',
      example: '창밖으로 스치는 바람이 유난히 서늘하게 느껴졌다.',
    },
  ],
};

// Korean summaries of the three pages above.
export const summaries: Record<RawPage['language'], string[]> = {
  en: [
    '늙은 등대지기는 날씨가 아무리 험해도 자리를 떠나려 하지 않았다.',
    '그는 배들이 아직 자신을 필요로 하는 것처럼 매일 밤 렌즈를 꼼꼼히 닦았다.',
    '마을 사람들은 그의 헌신을 이상하게 여겼지만 아무도 입 밖에 내지 않았다.',
  ],
  ja: [
    '그녀는 문 앞에서 잠시 망설이다가 조용히 노크했다.',
    '방 안에서는 대답이 없고 시계 소리만 울렸다.',
    '그녀는 마음을 굳히고 천천히 문을 열었다.',
  ],
  ko: [
    '골목 끝의 작은 서점은 오늘도 손님 없이 한산했다.',
    '주인은 먼지 쌓인 책을 닦으며 손님을 기다렸다.',
    '창밖의 바람이 유난히 서늘하게 느껴졌다.',
  ],
};
