// One answer about a book with the paragraphs it is based on (FE-04). Tapping a source opens
// exactly that paragraph, by the IDs that came with the answer.

import { router } from 'expo-router';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import type { BookPage } from '@/api/books-data';
import { isOutdated, type QaAnswer } from '@/api/qa-data';
import { Banner } from '@/components/status/Banner';
import { useStrings } from '@/language';
import { minTouchSize, radius, spacing, text, useColors, type Palette } from '@/theme';

type Props = {
  answer: QaAnswer;
  // The book's newest pages, to mark answers whose text changed. undefined = not known.
  pages: readonly BookPage[] | undefined;
  // Runs an action that leaves the screen, once (use-tap-lock.ts).
  once: (action: () => void) => void;
};

export function AnswerCard({ answer, pages, once }: Props) {
  const strings = useStrings();
  const styles = createStyles(useColors());

  // Pages that were left out: the answer covers only part of the book.
  const missing =
    answer.pendingPages.length > 0 ? (
      <Banner tone="info" message={strings.qa.partial(answer.pendingPages.join(', '))} />
    ) : null;

  if (answer.status !== 'ok') {
    return (
      <View style={styles.card}>
        <Text style={styles.note}>
          {answer.status === 'no_evidence' ? strings.status.noEvidence : strings.status.indexing}
        </Text>
        {missing}
      </View>
    );
  }

  return (
    <View style={styles.card}>
      {isOutdated(answer, pages) ? <Banner message={strings.qa.outdated} /> : null}
      <Text selectable style={styles.answer}>
        {answer.answer}
      </Text>
      {missing}
      <Text style={styles.label}>{strings.qa.sources}</Text>
      {answer.sources.map((source, index) => {
        if ('gone' in source) {
          return (
            <View key={index} style={styles.source}>
              <Text style={styles.goneTitle}>{strings.qa.sourcePage(source.pageNumber)}</Text>
              <Text style={styles.sourceText}>{strings.qa.sourceGone}</Text>
            </View>
          );
        }
        const title =
          source.chunkIndex === null
            ? strings.qa.sourcePage(source.pageNumber)
            : strings.qa.source(source.pageNumber, source.chunkIndex + 1);
        return (
          <Pressable
            key={index}
            accessibilityRole="button"
            accessibilityLabel={`${title}: ${strings.qa.openSource}`}
            onPress={() =>
              once(() =>
                router.push({
                  pathname: '/pages/[pageId]',
                  params: { pageId: source.pageId, paragraph: source.paragraphId },
                }),
              )
            }
            style={({ pressed }) => [styles.source, pressed && styles.pressed]}>
            <Text style={styles.sourceTitle}>{title} ›</Text>
            <Text style={styles.sourceText} numberOfLines={3}>
              {source.content}
            </Text>
          </Pressable>
        );
      })}
      <Text style={styles.small}>{strings.qa.madeByAi}</Text>
    </View>
  );
}

function createStyles(c: Palette) {
  return StyleSheet.create({
    card: { gap: spacing.sm },
    answer: { ...text.body, color: c.text },
    note: { ...text.body, color: c.textSecondary },
    label: { ...text.sectionLabel, color: c.textSecondary, marginTop: spacing.xs },
    source: {
      minHeight: minTouchSize,
      borderRadius: radius.sm,
      borderWidth: 1,
      borderColor: c.divider,
      padding: spacing.sm,
      gap: spacing.xxs,
    },
    sourceTitle: { ...text.caption, color: c.accent, fontWeight: '600' },
    goneTitle: { ...text.caption, color: c.textSecondary, fontWeight: '600' },
    sourceText: { ...text.example, color: c.textSecondary },
    small: { ...text.caption, color: c.textSecondary },
    pressed: { opacity: 0.6 },
  });
}
