// Book and page (FE-02, v1): after picking a photo, choose or create the book it belongs to and
// its page number, with a preview of the photo. Nothing is uploaded yet.
// One tap in the usual case: starts with the last used book and its next page number.

import { Redirect, router } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Image, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { BOOKS_KEY, pagesKey } from '@/api/book-keys';
import { createBook, listBooks, listPages, type Book } from '@/api/books';
import { cleanTitle, MAX_PAGE_NUMBER, MAX_TITLE_LENGTH, nextPageNumber, parsePageNumber } from '@/api/books-data';
import type { ApiError } from '@/api/envelope';
import { lastBookId, rememberBook } from '@/api/last-book';
import { Button } from '@/components/Button';
import { Banner } from '@/components/status/Banner';
import { StatusView } from '@/components/status/StatusView';
import { confirmAsync } from '@/confirm';
import { useStrings } from '@/language';
import { useScan } from '@/scan-context';
import { minTouchSize, radius, screenPadding, spacing, text, useColors, type Palette } from '@/theme';
import { useReloadOnFocus } from '@/use-reload-on-focus';
import { useResource } from '@/use-resource';
import { useTapLock } from '@/use-tap-lock';

export default function CaptureScreen() {
  const strings = useStrings();
  const styles = createStyles(useColors());
  const { photoUri, target, setTarget } = useScan();
  const once = useTapLock();

  const books = useResource(BOOKS_KEY, listBooks);
  const [pickedId, setPickedId] = useState<string | null>(target?.book.id ?? null);
  const [creating, setCreating] = useState(false);
  // Made on this screen: shown right away, before the reloaded list has it.
  const [made, setMade] = useState<Book | null>(null);
  // undefined = still reading it from the phone.
  const [lastId, setLastId] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    lastBookId().then(setLastId);
  }, []);

  const list = books.data && made && !books.data.some((book) => book.id === made.id) ? [made, ...books.data] : books.data;
  const find = (id: string | null | undefined) => list?.find((book) => book.id === id);
  const selected = lastId === undefined ? undefined : (find(pickedId) ?? find(lastId) ?? list?.[0]);

  const bookId = selected?.id ?? null;
  const loadPages = useCallback((signal: AbortSignal) => listPages(bookId ?? '', signal), [bookId]);
  const pages = useResource(bookId === null ? null : pagesKey(bookId), loadPages);

  // What the user typed, for one book. Until then the next page number is offered.
  const [typed, setTyped] = useState<{ bookId: string; page: string } | null>(
    target ? { bookId: target.book.id, page: String(target.pageNumber) } : null,
  );
  const pageInput =
    typed !== null && typed.bookId === bookId ? typed.page : pages.data ? String(nextPageNumber(pages.data)) : '';
  const pageNumber = parsePageNumber(pageInput);
  const exists = pageNumber !== undefined && pages.data?.some((page) => page.pageNumber === pageNumber) === true;

  // Fresh lists when coming back here (e.g. after a cancelled analysis).
  const { reload: reloadBooks } = books;
  const { reload: reloadPages } = pages;
  useReloadOnFocus(
    useCallback(() => {
      reloadBooks();
      reloadPages();
    }, [reloadBooks, reloadPages]),
  );

  // Can happen if the app reloaded and lost the photo: start over.
  if (!photoUri) return <Redirect href="/" />;

  // Waiting for the page list first: it decides whether the number replaces a page.
  const canContinue = selected !== undefined && pageNumber !== undefined && !(pages.loading && !pages.data);

  function onNext() {
    once(async () => {
      if (!selected || pageNumber === undefined) return false;
      if (exists) {
        const replace = await confirmAsync(
          strings.capture.replaceTitle(pageNumber),
          strings.capture.replaceMessage(pageNumber),
          strings.capture.replaceConfirm,
          strings.capture.replaceCancel,
        );
        if (!replace) return false;
      }
      setTyped({ bookId: selected.id, page: String(pageNumber) }); // coming back shows this choice
      setPickedId(selected.id);
      setTarget({ book: selected, pageNumber });
      rememberBook(selected.id);
      router.push('/settings');
    });
  }

  return (
    <SafeAreaView style={styles.screen} edges={['bottom']}>
      <ScrollView
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets>
        <View>
          <Image
            source={{ uri: photoUri }}
            style={styles.photo}
            resizeMode="contain"
            accessibilityLabel={strings.capture.photoLabel}
          />
          <Button label={strings.capture.changePhoto} onPress={() => router.dismissAll()} variant="text" />
        </View>

        <View style={styles.field}>
          <Text style={styles.label}>{strings.capture.bookLabel}</Text>
          {list === undefined ? (
            books.error ? (
              <StatusView
                status={
                  books.error.kind === 'auth'
                    ? { kind: 'session_expired', message: books.error.message, onRetry: books.reload }
                    : { kind: 'failed', message: books.error.message, onRetry: books.reload }
                }
              />
            ) : (
              <StatusView status={{ kind: 'loading' }} />
            )
          ) : (
            <>
              {books.error ? (
                <Banner message={books.error.message} action={{ label: strings.errors.retry, onPress: books.reload }} />
              ) : null}
              {list.length === 0 ? <Text style={styles.hint}>{strings.capture.noBooks}</Text> : null}
              <View accessibilityRole="radiogroup" accessibilityLabel={strings.capture.bookLabel} style={styles.books}>
                {list.map((book) => {
                  const isSelected = book.id === bookId;
                  return (
                    <Pressable
                      key={book.id}
                      accessibilityRole="radio"
                      aria-checked={isSelected}
                      onPress={() => setPickedId(book.id)}
                      style={[styles.book, isSelected && styles.bookSelected]}>
                      <Text style={[styles.bookTitle, isSelected && styles.bookTitleSelected]} numberOfLines={2}>
                        {book.title}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
              {creating || list.length === 0 ? (
                <NewBook
                  known={list}
                  onCreated={(book) => {
                    setMade(book);
                    setPickedId(book.id);
                    setCreating(false);
                  }}
                  onCancel={list.length === 0 ? undefined : () => setCreating(false)}
                />
              ) : (
                <Button label={strings.capture.newBook} onPress={() => setCreating(true)} variant="text" />
              )}
            </>
          )}
        </View>

        {selected ? (
          <View style={styles.field}>
            <Text style={styles.label}>{strings.capture.pageLabel}</Text>
            {pages.error ? (
              <Banner
                message={
                  pages.error.kind === 'auth' || pages.error.kind === 'notFound'
                    ? pages.error.message
                    : strings.capture.pagesFailed
                }
                action={{ label: strings.errors.retry, onPress: pages.reload }}
              />
            ) : null}
            <TextInput
              value={pageInput}
              onChangeText={(page) => setTyped({ bookId: selected.id, page })}
              keyboardType="number-pad"
              inputMode="numeric"
              maxLength={6}
              accessibilityLabel={strings.capture.pageLabel}
              style={styles.input}
            />
            {pages.loading && !pages.data ? (
              <Text style={styles.hint}>{strings.capture.pagesLoading}</Text>
            ) : pageInput !== '' && pageNumber === undefined ? (
              <Text style={styles.error} accessibilityRole="alert">
                {strings.capture.pageInvalid(MAX_PAGE_NUMBER)}
              </Text>
            ) : exists && pageNumber !== undefined ? (
              <Text style={styles.error} aria-live="polite">
                {strings.capture.pageExists(pageNumber)}
              </Text>
            ) : null}
          </View>
        ) : null}
      </ScrollView>

      <View style={styles.footer}>
        <Button label={strings.capture.next} onPress={onNext} disabled={!canContinue} />
      </View>
    </SafeAreaView>
  );
}

type NewBookProps = { known: readonly Book[]; onCreated: (book: Book) => void; onCancel?: () => void };
type CreateState = { step: 'idle' } | { step: 'creating' } | { step: 'failed'; error: ApiError };

function NewBook({ known, onCreated, onCancel }: NewBookProps) {
  const strings = useStrings();
  const colors = useColors();
  const styles = createStyles(colors);
  const [input, setInput] = useState('');
  const [state, setState] = useState<CreateState>({ step: 'idle' });
  // The books that existed before the first try, so a retry can tell whether that try worked.
  const before = useRef<{ title: string; known: readonly Book[] } | null>(null);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);

  const title = cleanTitle(input);
  const canCreate = title !== undefined && state.step !== 'creating';

  async function create() {
    if (title === undefined || state.step === 'creating') return;
    const isRetry = before.current?.title === title;
    if (!isRetry) before.current = { title, known };
    const current = new AbortController();
    controller.current = current;
    setState({ step: 'creating' });
    const result = await createBook(title, before.current?.known ?? known, isRetry, current.signal);
    if (current.signal.aborted) return;
    if (result.ok) onCreated(result.data);
    else setState({ step: 'failed', error: result.error });
  }

  return (
    <View style={styles.newBook}>
      <TextInput
        value={input}
        onChangeText={(next) => {
          setInput(next);
          if (state.step === 'failed') setState({ step: 'idle' });
        }}
        placeholder={strings.capture.bookTitle}
        placeholderTextColor={colors.textSecondary}
        accessibilityLabel={strings.capture.bookTitle}
        maxLength={MAX_TITLE_LENGTH}
        editable={state.step !== 'creating'}
        onSubmitEditing={create}
        returnKeyType="done"
        style={styles.input}
      />
      {state.step === 'failed' ? <Banner message={`${state.error.message} ${strings.capture.keptTitle}`} /> : null}
      <Button
        label={
          state.step === 'creating'
            ? strings.capture.creating
            : state.step === 'failed'
              ? strings.errors.retry
              : strings.capture.create
        }
        onPress={create}
        disabled={!canCreate}
        variant="secondary"
      />
      {onCancel && state.step !== 'creating' ? (
        <Button label={strings.capture.cancelNew} onPress={onCancel} variant="text" />
      ) : null}
    </View>
  );
}

function createStyles(c: Palette) {
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: c.background },
    content: { padding: screenPadding, gap: spacing.lg },
    photo: { width: '100%', height: 200, borderRadius: radius.md, backgroundColor: c.surface },
    field: { gap: spacing.sm },
    label: { ...text.sectionLabel, color: c.textSecondary },
    hint: { ...text.caption, color: c.textSecondary },
    error: { ...text.caption, color: c.accent, fontWeight: '600' },
    books: { gap: spacing.xs },
    book: {
      minHeight: minTouchSize,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm,
      justifyContent: 'center',
      borderRadius: radius.sm,
      borderWidth: 1,
      borderColor: c.divider,
    },
    bookSelected: { borderColor: c.accent, backgroundColor: c.accentSoft },
    bookTitle: { ...text.body, color: c.text },
    bookTitleSelected: { color: c.accent, fontWeight: '600' },
    newBook: { gap: spacing.sm },
    input: {
      ...text.body,
      color: c.text,
      minHeight: minTouchSize,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm,
      borderRadius: radius.sm,
      borderWidth: 1,
      borderColor: c.divider,
    },
    footer: { paddingHorizontal: screenPadding, paddingTop: spacing.sm, paddingBottom: spacing.md },
  });
}
