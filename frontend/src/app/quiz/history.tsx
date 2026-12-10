// Past quizzes (FE-06), as the server saved them. Tap one for its grades.

import { Redirect, router } from 'expo-router';
import { FlatList, Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { getQuizHistory, QUIZ_HISTORY_KEY } from '@/api/quiz';
import { Banner } from '@/components/status/Banner';
import { StatusView } from '@/components/status/StatusView';
import { QUIZ_READY } from '@/config';
import { formatDateTime } from '@/format-date';
import { useStrings } from '@/language';
import { hairline, minTouchSize, screenPadding, spacing, text, useColors, type Palette } from '@/theme';
import { useReloadOnFocus } from '@/use-reload-on-focus';
import { useResource } from '@/use-resource';
import { useTapLock } from '@/use-tap-lock';

export default function QuizHistoryScreen() {
  const strings = useStrings();
  const styles = createStyles(useColors());
  const once = useTapLock();
  const { data: quizzes, error, reload } = useResource(QUIZ_HISTORY_KEY, getQuizHistory);
  useReloadOnFocus(reload);

  if (!QUIZ_READY) return <Redirect href="/" />;

  if (!quizzes) {
    return (
      <SafeAreaView style={styles.screen} edges={['bottom']}>
        <StatusView
          status={
            !error
              ? { kind: 'loading' }
              : error.kind === 'auth'
                ? { kind: 'session_expired', message: error.message, onRetry: reload }
                : { kind: 'failed', message: error.message, onRetry: reload }
          }
        />
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.screen} edges={['bottom']}>
      <FlatList
        data={quizzes}
        keyExtractor={(quiz) => quiz.id}
        contentContainerStyle={styles.list}
        ListHeaderComponent={
          error ? (
            <View style={styles.banner}>
              <Banner message={error.message} action={{ label: strings.errors.retry, onPress: reload }} />
            </View>
          ) : undefined
        }
        renderItem={({ item }) => (
          <Pressable
            accessibilityRole="button"
            onPress={() =>
              once(() =>
                router.push({ pathname: '/quiz/[attemptId]', params: { attemptId: item.id, submittedAt: item.submittedAt } }),
              )
            }
            style={({ pressed }) => [styles.row, pressed && styles.pressed]}>
            <View style={styles.rowText}>
              <Text style={styles.score}>{strings.quiz.score(item.total, item.correct)}</Text>
              <Text style={styles.date}>{formatDateTime(item.submittedAt)}</Text>
            </View>
            <Text style={styles.chevron}>›</Text>
          </Pressable>
        )}
        ItemSeparatorComponent={() => <View style={styles.divider} />}
        ListEmptyComponent={<StatusView status={{ kind: 'empty', message: strings.quiz.historyEmpty }} />}
      />
    </SafeAreaView>
  );
}

function createStyles(c: Palette) {
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: c.background },
    list: { flexGrow: 1 },
    banner: { padding: screenPadding },
    row: {
      minHeight: minTouchSize + 16,
      paddingHorizontal: screenPadding,
      paddingVertical: spacing.sm,
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
    },
    rowText: { flex: 1, gap: spacing.xxs },
    score: { ...text.body, fontWeight: '600', color: c.text },
    date: { ...text.caption, color: c.textSecondary },
    chevron: { ...text.word, color: c.textSecondary },
    pressed: { opacity: 0.6 },
    divider: { height: hairline, backgroundColor: c.divider, marginLeft: screenPadding },
  });
}
