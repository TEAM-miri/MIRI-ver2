// The quiz (FE-06): one question at a time, then one submission for the whole quiz. The right
// answers are never on the phone before the server graded it.

import { Redirect, Stack, router, useLocalSearchParams } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { isComplete, type QuizAttempt, type QuizQuestion } from '@/api/quiz-data';
import { quizStore, useQuiz } from '@/api/quiz-session';
import { Button } from '@/components/Button';
import { HighlightedText } from '@/components/HighlightedText';
import { Banner } from '@/components/status/Banner';
import { JobProgress, type JobPhase } from '@/components/status/JobProgress';
import { StatusView } from '@/components/status/StatusView';
import { QUIZ_READY } from '@/config';
import { confirmAsync } from '@/confirm';
import { useStrings } from '@/language';
import { minTouchSize, radius, screenPadding, spacing, text, useColors, type Palette } from '@/theme';
import { useTapLock } from '@/use-tap-lock';

const SENDING: readonly JobPhase[] = ['submitting', 'checkingSaved'];

export default function QuizScreen() {
  const strings = useStrings();
  const styles = createStyles(useColors());
  const { bookId } = useLocalSearchParams<{ bookId?: string }>();
  const state = useQuiz();
  // Stops a tap right after the screen opens, and a second "제출".
  const once = useTapLock();

  const open = () => void quizStore.open(bookId ?? null);
  useEffect(() => {
    if (QUIZ_READY) void quizStore.open(bookId ?? null);
  }, [bookId]);

  // Saved: the result screen takes over, so "back" doesn't return to the questions.
  const doneId = state.step === 'done' ? state.submission.id : null;
  const shown = useRef<string | null>(null);
  useEffect(() => {
    if (doneId === null || shown.current === doneId) return;
    shown.current = doneId;
    router.replace({ pathname: '/quiz/[attemptId]', params: { attemptId: doneId } });
    quizStore.finish();
  }, [doneId]);

  if (!QUIZ_READY) return <Redirect href="/" />;

  // A way out when the server stays unreachable: a new quiz, never the same answers again.
  async function discard() {
    const sure = await confirmAsync(
      strings.quiz.discardTitle,
      strings.quiz.discardMessage,
      strings.quiz.discardConfirm,
      strings.quiz.discardCancel,
    );
    if (sure) await quizStore.restart();
  }

  switch (state.step) {
    case 'failed':
      return (
        <Whole
          status={
            state.error.kind === 'auth'
              ? { kind: 'session_expired', message: state.error.message, onRetry: open }
              : { kind: 'failed', message: state.error.message, onRetry: open }
          }
        />
      );
    case 'notEnough':
      return (
        <Whole
          status={{
            kind: 'empty',
            message: state.noList ? strings.quiz.noList : strings.quiz.notEnough,
            action: { label: strings.study.goScan, onPress: () => router.dismissAll() },
          }}
        />
      );
    case 'answering':
      return <Questions attempt={state.attempt} resumed={state.resumed} once={once} />;
    case 'submitting':
    case 'checking':
      return (
        <SafeAreaView style={[styles.screen, styles.center]} edges={['bottom']}>
          <JobProgress
            phases={SENDING}
            phase={state.step === 'submitting' ? 'submitting' : 'checkingSaved'}
            startedAt={state.startedAt}
            note={state.step === 'submitting' ? strings.quiz.submitNote : strings.quiz.checkNote}
          />
        </SafeAreaView>
      );
    case 'unclear':
      return (
        <Outcome
          title={strings.quiz.unclearTitle}
          message={`${state.error.message}\n${strings.quiz.unclear}`}
          action={{ label: strings.quiz.checkAgain, onPress: () => void quizStore.check() }}
          onDiscard={discard}
        />
      );
    case 'notSaved':
      return (
        <Outcome
          title={strings.quiz.notSavedTitle}
          message={strings.quiz.notSaved}
          action={{ label: strings.quiz.submitAgain, onPress: () => void quizStore.submit() }}
          onDiscard={discard}
        />
      );
    case 'refused':
      return (
        <Outcome
          title={strings.quiz.notSavedTitle}
          message={`${state.error.message}\n${state.canRetry ? strings.quiz.notSaved : strings.quiz.refused}`}
          action={
            state.canRetry
              ? { label: strings.quiz.submitAgain, onPress: () => void quizStore.submit() }
              : { label: strings.quiz.newQuiz, onPress: () => void quizStore.restart() }
          }
        />
      );
    default:
      return <Whole status={{ kind: 'loading' }} />; // idle, loading, done (on its way to the result)
  }
}

function Whole({ status }: { status: React.ComponentProps<typeof StatusView>['status'] }) {
  const styles = createStyles(useColors());
  return (
    <SafeAreaView style={styles.screen} edges={['bottom']}>
      <StatusView status={status} />
    </SafeAreaView>
  );
}

// The quiz isn't saved, or nobody knows: never looks like a finished one.
function Outcome(props: {
  title: string;
  message: string;
  action: { label: string; onPress: () => void };
  onDiscard?: () => void;
}) {
  const strings = useStrings();
  const styles = createStyles(useColors());
  return (
    <SafeAreaView style={[styles.screen, styles.center]} edges={['bottom']}>
      <View style={styles.outcome} aria-live="polite">
        <Text style={styles.outcomeTitle}>{props.title}</Text>
        <Text style={styles.outcomeText}>{props.message}</Text>
        <Button label={props.action.label} onPress={props.action.onPress} />
        {props.onDiscard ? <Button label={strings.quiz.discard} onPress={props.onDiscard} variant="text" /> : null}
      </View>
    </SafeAreaView>
  );
}

type QuestionsProps = { attempt: QuizAttempt; resumed: boolean; once: ReturnType<typeof useTapLock> };

function Questions({ attempt, resumed, once }: QuestionsProps) {
  const strings = useStrings();
  const styles = createStyles(useColors());
  const { questions, answers } = attempt;
  const firstOpen = questions.findIndex((question) => answers[question.id] === undefined);
  // Continues at the first question without an answer.
  const [index, setIndex] = useState(firstOpen === -1 ? questions.length - 1 : firstOpen);
  // A resumed quiz says so until the user goes on.
  const [hadAnswers] = useState(Object.keys(answers).length > 0);
  const [dismissed, setDismissed] = useState(false);
  const note = resumed && hadAnswers && !dismissed;

  const question = questions[Math.min(index, questions.length - 1)];
  const isLast = index >= questions.length - 1;
  const complete = isComplete(attempt);
  const open = questions.filter((item) => answers[item.id] === undefined).length;

  function go(next: number) {
    setDismissed(true);
    setIndex(next);
  }

  return (
    <SafeAreaView style={styles.screen} edges={['bottom']}>
      <Stack.Screen options={{ title: strings.quiz.title }} />
      <ScrollView contentContainerStyle={styles.content}>
        {note ? (
          <Banner
            tone="info"
            message={strings.quiz.resumed}
            action={{
              label: strings.quiz.newQuiz,
              onPress: () => {
                void quizStore.restart();
              },
            }}
          />
        ) : null}
        <Text style={styles.progress} aria-live="polite">
          {strings.quiz.progress(index + 1, questions.length)}
        </Text>
        <View style={styles.bar}>
          <View style={[styles.barFill, { width: `${((questions.length - open) / questions.length) * 100}%` }]} />
        </View>
        <QuestionCard question={question} selected={answers[question.id]} />
      </ScrollView>

      <View style={styles.footer}>
        {isLast && !complete ? <Text style={styles.note}>{strings.quiz.unanswered(open)}</Text> : null}
        <View style={styles.buttons}>
          <View style={styles.button}>
            <Button
              label={strings.quiz.previous}
              onPress={() => go(index - 1)}
              variant="secondary"
              disabled={index === 0}
            />
          </View>
          <View style={styles.button}>
            {isLast ? (
              <Button
                label={strings.quiz.submit}
                onPress={() =>
                  once(() => {
                    void quizStore.submit(); // sends once, however often it's called
                    return false; // the screen stays: the next quiz must be submittable, too
                  })
                }
                disabled={!complete}
              />
            ) : (
              <Button label={strings.quiz.next} onPress={() => go(index + 1)} />
            )}
          </View>
        </View>
      </View>
    </SafeAreaView>
  );
}

function QuestionCard({ question, selected }: { question: QuizQuestion; selected: string | undefined }) {
  const strings = useStrings();
  const styles = createStyles(useColors());
  return (
    <View style={styles.card}>
      <Text style={styles.lemma}>{question.lemma}</Text>
      <HighlightedText
        sentence={question.sentence}
        highlight={question.lemma}
        style={styles.sentence}
        highlightStyle={styles.highlight}
      />
      <Text style={styles.note}>{strings.quiz.prompt}</Text>
      <View accessibilityRole="radiogroup" accessibilityLabel={question.lemma} style={styles.choices}>
        {question.choices.map((choice) => {
          const isSelected = choice.id === selected;
          return (
            <Pressable
              key={choice.id}
              accessibilityRole="radio"
              aria-checked={isSelected}
              onPress={() => quizStore.answer(question.id, choice.id)}
              style={[styles.choice, isSelected && styles.choiceSelected]}>
              <Text style={[styles.choiceText, isSelected && styles.choiceTextSelected]}>{choice.text}</Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

function createStyles(c: Palette) {
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: c.background },
    center: { justifyContent: 'center', padding: screenPadding },
    content: { padding: screenPadding, gap: spacing.md },
    progress: { ...text.sectionLabel, color: c.textSecondary },
    bar: { height: 6, borderRadius: radius.pill, backgroundColor: c.surface, overflow: 'hidden' },
    barFill: { height: 6, backgroundColor: c.accent },
    card: { gap: spacing.sm },
    lemma: { ...text.word, color: c.text },
    sentence: { ...text.body, color: c.textSecondary },
    highlight: { color: c.accent, fontWeight: '600' },
    note: { ...text.caption, color: c.textSecondary, textAlign: 'center' },
    choices: { gap: spacing.sm },
    choice: {
      minHeight: minTouchSize + 8,
      justifyContent: 'center',
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm,
      borderRadius: radius.sm,
      borderWidth: 1,
      borderColor: c.divider,
    },
    choiceSelected: { borderColor: c.accent, backgroundColor: c.accentSoft },
    choiceText: { ...text.body, color: c.text },
    choiceTextSelected: { color: c.accent, fontWeight: '600' },
    footer: { paddingHorizontal: screenPadding, paddingTop: spacing.sm, paddingBottom: spacing.md, gap: spacing.sm },
    buttons: { flexDirection: 'row', gap: spacing.sm },
    button: { flex: 1 },
    outcome: { gap: spacing.md },
    outcomeTitle: { ...text.word, color: c.text },
    outcomeText: { ...text.body, color: c.textSecondary },
  });
}
