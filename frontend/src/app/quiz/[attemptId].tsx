// One saved quiz (FE-06): the server's grades and when the words come up next. Only what the
// server has saved is shown, so it's the same after a restart.

import { Redirect, Stack, router, useLocalSearchParams } from 'expo-router';
import { useCallback, useMemo } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { attemptKey, getReviewDates, getSubmission, reviewDatesKey } from '@/api/quiz';
import type { QuizGrade } from '@/api/quiz-data';
import { Button } from '@/components/Button';
import { Banner } from '@/components/status/Banner';
import { StatusView, type Status } from '@/components/status/StatusView';
import { QUIZ_READY } from '@/config';
import { formatDateTime } from '@/format-date';
import { useStrings } from '@/language';
import { hairline, screenPadding, spacing, text, useColors, type Palette } from '@/theme';
import { useResource } from '@/use-resource';
import { useTapLock } from '@/use-tap-lock';

export default function QuizResultScreen() {
  const strings = useStrings();
  const styles = createStyles(useColors());
  const once = useTapLock();
  // submittedAt: known when it was opened from the list of past quizzes.
  const { attemptId, submittedAt } = useLocalSearchParams<{ attemptId: string; submittedAt?: string }>();
  const load = useCallback((signal: AbortSignal) => getSubmission(attemptId, signal), [attemptId]);
  const { data: submission, error, reload } = useResource(attemptKey(attemptId), load);
  // The results don't include the next review dates: they're read from the user's words.
  const wordIds = useMemo(() => submission?.grades.map((grade) => grade.question.wordId) ?? [], [submission]);
  const loadDates = useCallback((signal: AbortSignal) => getReviewDates(wordIds, signal), [wordIds]);
  const dates = useResource(wordIds.length > 0 ? reviewDatesKey(attemptId) : null, loadDates);

  if (!QUIZ_READY) return <Redirect href="/" />;

  if (!submission) {
    const status: Status = !error
      ? { kind: 'loading' }
      : error.kind === 'auth'
        ? { kind: 'session_expired', message: error.message, onRetry: reload }
        : error.kind === 'notFound'
          ? { kind: 'failed', message: error.message }
          : { kind: 'failed', message: error.message, onRetry: reload };
    return (
      <SafeAreaView style={styles.screen} edges={['bottom']}>
        <StatusView status={status} />
      </SafeAreaView>
    );
  }

  const correct = submission.grades.filter((grade) => grade.isCorrect).length;
  return (
    <SafeAreaView style={styles.screen} edges={['bottom']}>
      <Stack.Screen options={{ title: strings.quiz.resultTitle }} />
      <ScrollView contentContainerStyle={styles.content}>
        {error && error.kind !== 'cancelled' ? (
          <Banner message={error.message} action={{ label: strings.errors.retry, onPress: reload }} />
        ) : null}
        <Text style={styles.score}>{strings.quiz.score(submission.grades.length, correct)}</Text>
        <Text style={styles.note}>{submittedAt ? strings.quiz.savedOn(formatDateTime(submittedAt)) : strings.quiz.saved}</Text>
        {submission.grades.map((grade) => (
          <Grade key={grade.question.id} grade={grade} nextReviewAt={dates.data?.[grade.question.wordId]} />
        ))}
        {dates.error && !dates.data ? (
          <Banner
            tone="info"
            message={strings.quiz.datesFailed}
            action={{ label: strings.errors.retry, onPress: dates.reload, disabled: dates.loading }}
          />
        ) : null}
      </ScrollView>
      <View style={styles.footer}>
        <Button label={strings.quiz.newQuiz} onPress={() => once(() => router.replace({ pathname: '/quiz', params: { bookId: submission.bookId } }))} />
        <Button
          label={strings.quiz.history}
          onPress={() => once(() => router.push('/quiz/history'))}
          variant="text"
        />
      </View>
    </SafeAreaView>
  );
}

function Grade({ grade, nextReviewAt }: { grade: QuizGrade; nextReviewAt: string | undefined }) {
  const strings = useStrings();
  const styles = createStyles(useColors());
  const textOf = (id: string) => grade.question.choices.find((choice) => choice.id === id)?.text ?? '';
  return (
    <View style={styles.grade}>
      <Text style={styles.lemma}>
        {/* A word and a symbol, so the grade doesn't depend on color. */}
        <Text style={grade.isCorrect ? styles.right : styles.wrong}>
          {grade.isCorrect ? `✓ ${strings.quiz.right}  ` : `✕ ${strings.quiz.wrong}  `}
        </Text>
        {grade.question.lemma}
      </Text>
      <Text style={styles.sentence}>{grade.question.sentence}</Text>
      <Text style={styles.answer}>
        {grade.selectedId === null ? strings.quiz.skipped : strings.quiz.yourAnswer(textOf(grade.selectedId))}
      </Text>
      {grade.isCorrect ? null : <Text style={styles.answer}>{strings.quiz.correctAnswer(textOf(grade.correctId))}</Text>}
      {nextReviewAt ? <Text style={styles.note}>{strings.quiz.nextReview(formatDateTime(nextReviewAt))}</Text> : null}
    </View>
  );
}

function createStyles(c: Palette) {
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: c.background },
    content: { padding: screenPadding, gap: spacing.md },
    score: { ...text.word, color: c.text },
    note: { ...text.caption, color: c.textSecondary },
    grade: { gap: spacing.xs, borderTopWidth: hairline, borderTopColor: c.divider, paddingTop: spacing.md },
    lemma: { ...text.body, fontWeight: '600', color: c.text },
    right: { color: c.textSecondary },
    wrong: { color: c.accent },
    sentence: { ...text.example, color: c.textSecondary },
    answer: { ...text.body, color: c.text },
    footer: { paddingHorizontal: screenPadding, paddingTop: spacing.sm, paddingBottom: spacing.md, gap: spacing.xs },
  });
}
