// "단어장 ✓ 완료   요약 ✕ 실패": the word list and the summary each have their own status, so a
// half-finished analysis never looks like a finished one.

import { StyleSheet, Text, View } from 'react-native';

import type { PartStatus } from '@/api/results-data';
import { useStrings } from '@/language';
import { radius, screenPadding, spacing, text, useColors, type Palette } from '@/theme';

// Different symbols as well as colors, so the states don't depend on color alone.
const SYMBOLS: Record<PartStatus | 'stale', string> = {
  done: '✓',
  review: '!',
  empty: '–',
  failed: '✕',
  missing: '✕',
  stale: '↻',
};

type Props = {
  words: PartStatus;
  // undefined = no summary was asked for: nothing is shown for it.
  summary: PartStatus | undefined;
  // The text was corrected after the analysis: what was made is outdated.
  stale: boolean;
};

export function ResultStatus({ words, summary, stale }: Props) {
  const strings = useStrings();
  const styles = createStyles(useColors());
  return (
    <View style={styles.row} aria-live="polite">
      <Part label={strings.results.wordsPart} status={words} stale={stale} />
      {summary ? <Part label={strings.results.summaryPart} status={summary} stale={stale} /> : null}
    </View>
  );
}

function Part({ label, status, stale }: { label: string; status: PartStatus; stale: boolean }) {
  const strings = useStrings();
  const styles = createStyles(useColors());
  // Only something that was made can be outdated.
  const shown = stale && (status === 'done' || status === 'review') ? 'stale' : status;
  const look = shown === 'missing' ? 'failed' : shown;
  return (
    <View style={[styles.part, styles[look]]}>
      <Text style={[styles.text, look === 'failed' && styles.failedText, look === 'empty' && styles.emptyText]}>
        {`${label} ${SYMBOLS[shown]} ${strings.results.partStatus[shown]}`}
      </Text>
    </View>
  );
}

function createStyles(c: Palette) {
  return StyleSheet.create({
    row: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, paddingHorizontal: screenPadding, paddingTop: spacing.sm },
    part: {
      borderRadius: radius.pill,
      borderWidth: 1,
      borderColor: 'transparent',
      paddingHorizontal: spacing.sm,
      paddingVertical: spacing.xs,
    },
    done: { backgroundColor: c.surface },
    review: { backgroundColor: c.accentSoft },
    stale: { backgroundColor: c.accentSoft, borderColor: c.accent },
    empty: { borderColor: c.divider },
    failed: { backgroundColor: c.accent },
    text: { ...text.caption, color: c.text },
    emptyText: { color: c.textSecondary },
    failedText: { color: c.onAccent, fontWeight: '600' },
  });
}
