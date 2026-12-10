import { Pressable, StyleSheet, Text, View } from 'react-native';

import type { Language } from '@/api/response-data';
import type { VocabItem } from '@/api/scan';
import { useStrings } from '@/language';
import { minTouchSize, screenPadding, spacing, text, useColors, type Palette } from '@/theme';

import { HighlightedText } from './HighlightedText';
import { LevelPill } from './LevelPill';

type Props = {
  item: VocabItem;
  // Left out for saved lists: the app can't read the level they were made with.
  level?: string;
  // The page's language, when known: readings are only for Japanese.
  language?: Language;
  // "원문에서 보기": set when the word's page can be opened.
  onOpenSource?: () => void;
};

// One entry in the vocabulary list: word (+ reading, part of speech), meaning, example
// sentence, level tag.
export function VocabRow({ item, level, language, onOpenSource }: Props) {
  const strings = useStrings();
  const styles = createStyles(useColors());
  const reading = language === undefined || language === 'ja' ? item.reading : undefined;

  return (
    <View style={styles.row}>
      <View style={styles.header}>
        <View style={styles.wordBlock}>
          {/* Like furigana: the reading sits small above the word, only when we have one. */}
          {reading ? (
            <View style={styles.readingRow}>
              <Text style={styles.reading}>{reading}</Text>
              {item.readingUnverified ? <Text style={styles.unverified}>{strings.results.readingUnverified}</Text> : null}
            </View>
          ) : null}
          <Text style={styles.word}>{item.word}</Text>
        </View>
        {level ? <LevelPill label={level} /> : null}
      </View>

      {item.pos ? <Text style={styles.pos}>{strings.pos[item.pos]}</Text> : null}
      <Text style={styles.meaning}>{item.meaning}</Text>

      {item.example ? (
        <HighlightedText
          sentence={item.example}
          // The form on the page (e.g. 響いて) when we know it, else the word itself.
          highlight={item.surfaceForm ?? item.word}
          style={styles.example}
          highlightStyle={styles.highlight}
        />
      ) : null}

      {onOpenSource ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${item.word}: ${strings.results.openSource}`}
          onPress={onOpenSource}
          style={({ pressed }) => [styles.source, pressed && styles.pressed]}>
          <Text style={styles.sourceText}>{strings.results.openSource}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

function createStyles(c: Palette) {
  return StyleSheet.create({
    row: { paddingHorizontal: screenPadding, paddingVertical: spacing.md, gap: spacing.xs },
    header: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm },
    wordBlock: { flex: 1 }, // takes the free space so the pill stays in the corner
    readingRow: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
    reading: { ...text.reading, color: c.textSecondary },
    unverified: { ...text.reading, color: c.accent },
    pos: { ...text.caption, color: c.textSecondary },
    word: { ...text.word, color: c.text },
    meaning: { ...text.body, color: c.text },
    example: { ...text.example, color: c.textSecondary },
    highlight: { color: c.accent, fontWeight: '600' },
    source: { minHeight: minTouchSize, justifyContent: 'center', alignSelf: 'flex-start' },
    sourceText: { ...text.caption, color: c.accent },
    pressed: { opacity: 0.6 },
  });
}
