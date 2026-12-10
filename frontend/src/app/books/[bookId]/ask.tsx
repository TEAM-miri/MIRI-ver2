// "책에 질문하기" (FE-04): ask about one book, see the answer with its source paragraphs, and
// the past questions the server kept. Waiting goes on when the user leaves this screen.

import { Stack, useLocalSearchParams } from 'expo-router';
import { useCallback, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { historyKey, pagesKey } from '@/api/book-keys';
import { listPages } from '@/api/books';
import type { BookPage } from '@/api/books-data';
import { isOutdated, MAX_QUESTION_LENGTH, questionProblem, type QaEntry } from '@/api/qa-data';
import { loadHistory } from '@/api/qa-history';
import { askStore, useAskState, useQuestionDraft } from '@/api/qa-session';
import { AnswerCard } from '@/components/AnswerCard';
import { Button } from '@/components/Button';
import { PrepareBanner } from '@/components/PrepareBanner';
import { Banner } from '@/components/status/Banner';
import { JobProgress, type JobPhase } from '@/components/status/JobProgress';
import { formatDate } from '@/format-date';
import { useLanguage, useStrings } from '@/language';
import { hairline, minTouchSize, radius, screenPadding, spacing, text, useColors, type Palette } from '@/theme';
import { useReloadOnFocus } from '@/use-reload-on-focus';
import { useResource } from '@/use-resource';
import { useTapLock } from '@/use-tap-lock';

const PHASES: readonly JobPhase[] = ['answering'];

export default function AskScreen() {
  const strings = useStrings();
  const { language } = useLanguage();
  const colors = useColors();
  const styles = createStyles(colors);
  const once = useTapLock();
  const { bookId, title = '' } = useLocalSearchParams<{ bookId: string; title?: string }>();

  const state = useAskState(bookId);
  const draft = useQuestionDraft(bookId);
  const problem = questionProblem(draft);
  const asking = state.step === 'asking';

  const loadPages = useCallback((signal: AbortSignal) => listPages(bookId, signal), [bookId]);
  const { data: pages, error: pagesError, reload } = useResource(pagesKey(bookId), loadPages);
  useReloadOnFocus(reload);
  const load = useCallback((signal: AbortSignal) => loadHistory(bookId, signal), [bookId]);
  const history = useResource(historyKey(bookId), load);
  useReloadOnFocus(history.reload);
  // The answer above isn't repeated in the list.
  const past = history.data?.filter((entry) => state.step !== 'answered' || entry.id !== state.entry.id);

  const noPages = pages?.length === 0;
  const canAsk = !asking && problem === undefined && !noPages;

  function ask() {
    if (canAsk) void askStore.ask(bookId, draft.trim(), language);
  }

  return (
    <SafeAreaView style={styles.screen} edges={['bottom']}>
      <Stack.Screen options={{ title: title || strings.qa.title }} />
      <ScrollView
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets>
        {noPages ? (
          <Banner tone="info" message={strings.qa.noPages} />
        ) : pages ? (
          <PrepareBanner bookId={bookId} pages={pages} />
        ) : pagesError ? (
          <Banner message={pagesError.message} action={{ label: strings.errors.retry, onPress: reload }} />
        ) : null}

        <View style={styles.form}>
          <TextInput
            value={draft}
            onChangeText={(next) => askStore.setDraft(bookId, next)}
            editable={!asking}
            multiline
            placeholder={strings.qa.placeholder}
            placeholderTextColor={colors.textSecondary}
            accessibilityLabel={strings.qa.questionLabel}
            style={styles.input}
          />
          {problem === 'tooLong' ? (
            <Text style={styles.error} accessibilityRole="alert">
              {strings.qa.tooLong(MAX_QUESTION_LENGTH)}
            </Text>
          ) : null}
          <Button label={asking ? strings.qa.asking : strings.qa.ask} onPress={ask} disabled={!canAsk} />
        </View>

        {state.step === 'asking' ? (
          <View style={styles.form}>
            <JobProgress phases={PHASES} phase="answering" startedAt={state.startedAt} note={strings.qa.waitNote} />
            <Button label={strings.qa.stop} onPress={() => askStore.stop(bookId)} variant="text" />
          </View>
        ) : null}

        {state.step === 'failed' ? (
          <Banner
            message={`${state.error.message} ${state.unclear ? strings.qa.unclear : strings.qa.keptQuestion}`}
            // The text itself can't be refused here (checked above): asking again is always
            // possible, except when the book is gone.
            action={
              state.error.kind === 'notFound'
                ? undefined
                : { label: strings.qa.askAgain, onPress: ask, disabled: !canAsk }
            }
          />
        ) : null}

        {state.step === 'answered' ? (
          <View style={styles.answer}>
            <Text style={styles.question}>{state.entry.question}</Text>
            <AnswerCard answer={state.entry.answer} pages={pages} once={once} />
            {state.kept === 'failed' ? <Text style={styles.note}>{strings.qa.notKept}</Text> : null}
          </View>
        ) : null}

        <View style={styles.history}>
          <Text style={styles.label}>{strings.qa.history}</Text>
          <Text style={styles.note}>{strings.qa.historyNote}</Text>
          {history.error ? (
            <Banner
              message={history.error.message}
              action={{ label: strings.errors.retry, onPress: history.reload }}
            />
          ) : history.data?.length === 0 ? (
            <Text style={styles.note}>{strings.qa.historyEmpty}</Text>
          ) : (
            past?.map((entry) => <HistoryRow key={entry.id} entry={entry} pages={pages} once={once} />)
          )}
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

type RowProps = { entry: QaEntry; pages: readonly BookPage[] | undefined; once: (action: () => void) => void };

// One past question; tap to show its saved answer.
function HistoryRow({ entry, pages, once }: RowProps) {
  const strings = useStrings();
  const styles = createStyles(useColors());
  const [open, setOpen] = useState(false);
  return (
    <View style={styles.row}>
      <Pressable
        accessibilityRole="button"
        aria-expanded={open}
        onPress={() => setOpen(!open)}
        style={({ pressed }) => [styles.rowHeader, pressed && styles.pressed]}>
        <View style={styles.rowText}>
          <Text style={styles.rowQuestion} numberOfLines={open ? undefined : 2}>
            {entry.question}
          </Text>
          <Text style={styles.note}>
            {formatDate(entry.askedAt)}
            {isOutdated(entry.answer, pages) ? ` · ${strings.qa.outdatedTag}` : ''}
          </Text>
        </View>
        <Text style={styles.chevron}>{open ? '▲' : '▼'}</Text>
      </Pressable>
      {open ? <AnswerCard answer={entry.answer} pages={pages} once={once} /> : null}
    </View>
  );
}

function createStyles(c: Palette) {
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: c.background },
    content: { padding: screenPadding, gap: spacing.lg },
    form: { gap: spacing.sm },
    input: {
      ...text.body,
      color: c.text,
      minHeight: 96,
      padding: spacing.md,
      borderRadius: radius.sm,
      borderWidth: 1,
      borderColor: c.divider,
      textAlignVertical: 'top',
    },
    error: { ...text.caption, color: c.accent, fontWeight: '600' },
    answer: { gap: spacing.sm },
    question: { ...text.body, fontWeight: '600', color: c.text },
    note: { ...text.caption, color: c.textSecondary },
    history: { gap: spacing.sm, borderTopWidth: hairline, borderTopColor: c.divider, paddingTop: spacing.md },
    label: { ...text.sectionLabel, color: c.textSecondary },
    row: { borderBottomWidth: hairline, borderBottomColor: c.divider, paddingBottom: spacing.sm, gap: spacing.sm },
    rowHeader: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: minTouchSize },
    rowText: { flex: 1, gap: spacing.xxs },
    rowQuestion: { ...text.body, color: c.text },
    chevron: { ...text.tag, color: c.textSecondary },
    pressed: { opacity: 0.6 },
  });
}
