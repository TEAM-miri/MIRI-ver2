// "학습" (FE-05): the study streak, today's reviews and recommended words with the reasons for
// them. They load separately: one failing doesn't hide the others.

import { Redirect, router } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { BOOKS_KEY } from '@/api/book-keys';
import { listBooks, type Book } from '@/api/books';
import { lastBookId } from '@/api/last-book';
import { DUE_KEY, getDueWords, getRecommendations, recommendationsKey } from '@/api/learning';
import type { Reason } from '@/api/learning-data';
import { getStudyStreak, STREAK_KEY } from '@/api/streak';
import { Button } from '@/components/Button';
import { Banner } from '@/components/status/Banner';
import { StatusView } from '@/components/status/StatusView';
import { LEARNING_READY, QUIZ_READY } from '@/config';
import { formatDate } from '@/format-date';
import { useStrings } from '@/language';
import type { Strings } from '@/strings';
import { hairline, minTouchSize, radius, screenPadding, spacing, text, useColors, type Palette } from '@/theme';
import { useReloadOnFocus } from '@/use-reload-on-focus';
import { useResource, type Resource } from '@/use-resource';
import { useTapLock } from '@/use-tap-lock';

export default function StudyScreen() {
  const strings = useStrings();
  const styles = createStyles(useColors());
  const once = useTapLock();
  const books = useResource(BOOKS_KEY, listBooks);
  const [picked, setPicked] = useState<string | null>(null);
  // Recommendations and quizzes are about one book: first the one scanned last.
  const last = useLastBook();
  const bookId =
    books.data === undefined || last === undefined
      ? null
      : ([picked, last].find((id) => books.data?.some((book) => book.id === id)) ?? books.data[0]?.id ?? null);
  const loadRecommended = useCallback((signal: AbortSignal) => getRecommendations(bookId ?? '', signal), [bookId]);
  const recommended = useResource(bookId === null ? null : recommendationsKey(bookId), loadRecommended);
  const due = useResource(DUE_KEY, getDueWords);
  // Only quizzes count for it.
  const streak = useResource(QUIZ_READY ? STREAK_KEY : null, getStudyStreak);

  // Fresh lists every time the screen is shown, so they change after studying.
  const { reload: reloadRecommended } = recommended;
  const { reload: reloadDue } = due;
  const { reload: reloadBooks } = books;
  const { reload: reloadStreak } = streak;
  const reload = useCallback(() => {
    reloadBooks();
    reloadRecommended();
    reloadDue();
    reloadStreak();
  }, [reloadBooks, reloadRecommended, reloadDue, reloadStreak]);
  useReloadOnFocus(reload);

  // No endpoint for this yet, and Home doesn't offer it then.
  if (!LEARNING_READY) return <Redirect href="/" />;

  const open = (wordId: string, lemma: string) =>
    once(() => router.push({ pathname: '/study/[wordId]', params: { wordId, lemma, ...(bookId === null ? {} : { bookId }) } }));

  // One explanation for the whole screen instead of two.
  if (!recommended.data && !due.data) {
    const error = books.error ?? recommended.error;
    if (due.loading && (books.loading || recommended.loading)) return <Whole status={{ kind: 'loading' }} />;
    if (due.error && error) {
      return error.kind === 'auth' ? (
        <Whole status={{ kind: 'session_expired', message: error.message, onRetry: reload }} />
      ) : (
        <Whole status={{ kind: 'failed', message: error.message, onRetry: reload }} />
      );
    }
  }
  const noBooks = books.data?.length === 0;
  const noWords = recommended.data?.words.length === 0 && books.data?.length === 1; // no other book to pick
  if ((noBooks || noWords) && due.data?.length === 0) {
    return (
      <Whole
        status={{
          kind: 'empty',
          message: strings.study.noWordList,
          action: { label: strings.study.goScan, onPress: () => router.dismissAll() },
        }}
      />
    );
  }

  return (
    <SafeAreaView style={styles.screen} edges={['bottom']}>
      <ScrollView contentContainerStyle={styles.content}>
        {QUIZ_READY ? (
          <View style={styles.section}>
            <Text style={styles.title}>{strings.study.streakTitle}</Text>
            <Loaded resource={streak}>
              {({ current, longest, studiedToday }) => (
                <>
                  <Text style={styles.streak}>{strings.study.streakDays(current, longest)}</Text>
                  <Text style={styles.note}>{studiedToday ? strings.study.studiedToday : strings.study.notStudiedToday}</Text>
                </>
              )}
            </Loaded>
          </View>
        ) : null}
        <View style={styles.section}>
          <Text style={styles.title}>{strings.study.due}</Text>
          <Loaded resource={due}>
            {(words) =>
              words.length === 0 ? (
                <Text style={styles.note}>{strings.study.noneDue}</Text>
              ) : (
                words.map((word) => (
                  <Row key={word.wordId} lemma={word.lemma} onPress={() => open(word.wordId, word.lemma)}>
                    <Text style={styles.note}>{strings.study.dueOn(formatDate(word.nextReviewAt))}</Text>
                  </Row>
                ))
              )
            }
          </Loaded>
        </View>

        <View style={styles.section}>
          <Text style={styles.title}>{strings.study.recommended}</Text>
          <BookChips books={books.data ?? []} selected={bookId} onSelect={setPicked} />
          {/* Without the books there is nothing to recommend from. */}
          {noBooks ? (
            <Text style={styles.note}>{strings.study.noRecommendations}</Text>
          ) : (
            <Loaded resource={books.error && !books.data ? { ...recommended, error: books.error, reload: books.reload } : recommended}>
              {({ words, isDefault, noList }) =>
                words.length === 0 ? (
                  <Text style={styles.note}>{noList ? strings.study.noList : strings.study.noRecommendations}</Text>
                ) : (
                  <>
                    {isDefault ? <Banner tone="info" message={strings.study.isDefault} /> : null}
                    {words.map((word) => (
                      <Row key={word.wordId} lemma={word.lemma} onPress={() => open(word.wordId, word.lemma)}>
                        <View style={styles.reasons}>
                          {word.reasons.length === 0 ? (
                            <Text style={styles.note}>{strings.study.reasonUnknown}</Text>
                          ) : (
                            word.reasons.map((reason) => (
                              <View key={reason.kind} style={styles.reason}>
                                <Text style={styles.reasonText}>{reasonLabel(reason, strings)}</Text>
                              </View>
                            ))
                          )}
                        </View>
                      </Row>
                    ))}
                  </>
                )
              }
            </Loaded>
          )}
        </View>
      </ScrollView>
      {QUIZ_READY ? (
        <View style={styles.footer}>
          <Button
            label={strings.quiz.start}
            onPress={() => once(() => router.push({ pathname: '/quiz', params: bookId === null ? {} : { bookId } }))}
          />
          <Button label={strings.quiz.history} onPress={() => once(() => router.push('/quiz/history'))} variant="text" />
        </View>
      ) : null}
    </SafeAreaView>
  );
}

// The book scanned last: undefined while it's being read, null when there is none.
function useLastBook(): string | null | undefined {
  const [last, setLast] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    let gone = false;
    lastBookId().then((id) => {
      if (!gone) setLast(id);
    });
    return () => {
      gone = true;
    };
  }, []);
  return last;
}

// Which book to study. One book needs no choice.
function BookChips(props: { books: Book[]; selected: string | null; onSelect: (bookId: string) => void }) {
  const strings = useStrings();
  const styles = createStyles(useColors());
  if (props.books.length < 2) return null;
  return (
    <View style={styles.reasons} accessibilityRole="radiogroup" accessibilityLabel={strings.study.book}>
      {props.books.map((book) => {
        const isSelected = book.id === props.selected;
        return (
          <Pressable
            key={book.id}
            accessibilityRole="radio"
            aria-checked={isSelected}
            onPress={() => props.onSelect(book.id)}
            style={[styles.book, isSelected && styles.bookSelected]}>
            <Text style={[styles.bookText, isSelected && styles.bookTextSelected]} numberOfLines={1}>
              {book.title}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

function reasonLabel(reason: Reason, strings: Strings): string {
  if (reason.kind === 'wrong_answer' && reason.wrong !== undefined && reason.total !== undefined) {
    return strings.study.wrongCount(reason.wrong, reason.total);
  }
  return strings.study.reasons[reason.kind];
}

function Whole({ status }: { status: React.ComponentProps<typeof StatusView>['status'] }) {
  const styles = createStyles(useColors());
  return (
    <SafeAreaView style={styles.screen} edges={['bottom']}>
      <StatusView status={status} />
    </SafeAreaView>
  );
}

// One list: loading, failed (keeping the last answer, if any), or its content.
function Loaded<T>({ resource, children }: { resource: Resource<T>; children: (data: T) => React.ReactNode }) {
  const strings = useStrings();
  const colors = useColors();
  return (
    <>
      {resource.error ? (
        <Banner
          message={resource.error.message}
          action={{ label: strings.errors.retry, onPress: resource.reload, disabled: resource.loading }}
        />
      ) : null}
      {resource.data !== undefined ? (
        children(resource.data)
      ) : resource.error ? null : (
        <ActivityIndicator color={colors.accent} accessibilityLabel={strings.status.loading} />
      )}
    </>
  );
}

function Row({ lemma, onPress, children }: { lemma: string; onPress: () => void; children: React.ReactNode }) {
  const styles = createStyles(useColors());
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => [styles.row, pressed && styles.pressed]}>
      <View style={styles.rowText}>
        <Text style={styles.lemma}>{lemma}</Text>
        {children}
      </View>
      <Text style={styles.chevron}>›</Text>
    </Pressable>
  );
}

function createStyles(c: Palette) {
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: c.background },
    content: { padding: screenPadding, gap: spacing.xl },
    section: { gap: spacing.sm },
    footer: { paddingHorizontal: screenPadding, paddingTop: spacing.sm, paddingBottom: spacing.md, gap: spacing.xs },
    title: { ...text.sectionLabel, color: c.textSecondary },
    note: { ...text.caption, color: c.textSecondary },
    streak: { ...text.body, fontWeight: '600', color: c.text },
    row: {
      minHeight: minTouchSize + 16,
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
      paddingVertical: spacing.sm,
      borderBottomWidth: hairline,
      borderBottomColor: c.divider,
    },
    rowText: { flex: 1, gap: spacing.xs },
    lemma: { ...text.body, fontWeight: '600', color: c.text },
    reasons: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs },
    reason: {
      borderRadius: radius.pill,
      backgroundColor: c.surface,
      paddingHorizontal: spacing.sm,
      paddingVertical: spacing.xxs,
    },
    book: {
      minHeight: minTouchSize,
      maxWidth: '100%',
      justifyContent: 'center',
      paddingHorizontal: spacing.md,
      borderRadius: radius.pill,
      borderWidth: 1,
      borderColor: c.divider,
    },
    bookSelected: { borderColor: c.accent, backgroundColor: c.accentSoft },
    bookText: { ...text.body, color: c.text },
    bookTextSelected: { color: c.accent, fontWeight: '600' },
    reasonText: { ...text.caption, color: c.text },
    chevron: { ...text.word, color: c.textSecondary },
    pressed: { opacity: 0.6 },
  });
}
