// One word (FE-05 "word study"): its meaning and sentence in each of the user's saved lists,
// found by the word's ID, with links to the list and to the page.

import { Stack, router, useLocalSearchParams } from 'expo-router';
import { useCallback } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { getWordEntries, wordKey } from '@/api/learning';
import { Button } from '@/components/Button';
import { StatusView, type Status } from '@/components/status/StatusView';
import { VocabRow } from '@/components/VocabRow';
import { API_V1, QUIZ_READY } from '@/config';
import { formatDateTime } from '@/format-date';
import { useStrings } from '@/language';
import { hairline, screenPadding, spacing, useColors, type Palette } from '@/theme';
import { useResource } from '@/use-resource';
import { useTapLock } from '@/use-tap-lock';

export default function WordScreen() {
  const strings = useStrings();
  const styles = createStyles(useColors());
  const once = useTapLock();
  const { wordId, lemma = '', bookId } = useLocalSearchParams<{ wordId: string; lemma?: string; bookId?: string }>();
  const load = useCallback((signal: AbortSignal) => getWordEntries(wordId, signal), [wordId]);
  const { data: entries, error, reload } = useResource(wordKey(wordId), load);

  // An error replaces an older answer: the list may have been deleted since.
  const status: Status | null = error
    ? error.kind === 'auth'
      ? { kind: 'session_expired', message: error.message, onRetry: reload }
      : { kind: 'failed', message: error.message, onRetry: reload }
    : !entries
      ? { kind: 'loading' }
      : entries.length === 0
        ? { kind: 'empty', message: strings.study.wordNotFound }
        : null;

  return (
    <SafeAreaView style={styles.screen} edges={['bottom']}>
      <Stack.Screen options={{ title: lemma || strings.study.title }} />
      {status ? (
        <StatusView status={status} />
      ) : (
        <ScrollView>
          {entries?.map(({ item, list }, index) => (
            <View key={`${list.id}-${index}`} style={styles.entry}>
              <VocabRow
                item={item}
                onOpenSource={
                  API_V1
                    ? () =>
                        once(() =>
                          router.push({
                            pathname: '/pages/[pageId]',
                            params: { pageId: list.pageId, word: item.surfaceForm ?? item.word, sentence: item.example },
                          }),
                        )
                    : undefined
                }
              />
              <View style={styles.link}>
                <Button
                  label={strings.study.openList(formatDateTime(list.savedAt))}
                  onPress={() =>
                    once(() =>
                      router.push({
                        pathname: '/saved/[id]',
                        params: { id: list.id, pageId: list.pageId, savedAt: list.savedAt },
                      }),
                    )
                  }
                  variant="text"
                />
              </View>
            </View>
          ))}
          {QUIZ_READY ? (
            <View style={styles.quiz}>
              <Button label={strings.quiz.start} onPress={() => once(() => router.push({ pathname: '/quiz', params: bookId ? { bookId } : {} }))} variant="secondary" />
            </View>
          ) : null}
        </ScrollView>
      )}
    </SafeAreaView>
  );
}

function createStyles(c: Palette) {
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: c.background },
    entry: { borderBottomWidth: hairline, borderBottomColor: c.divider, paddingBottom: spacing.sm },
    link: { alignItems: 'flex-start' },
    quiz: { padding: screenPadding },
  });
}
