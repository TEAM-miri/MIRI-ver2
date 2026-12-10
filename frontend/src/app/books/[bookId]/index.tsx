// One book (FE-07): its pages with the state the server reports, asking about it (FE-04), and
// deleting a page or the whole book. Something only disappears after the server confirmed the delete.

import { Stack, router, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { FlatList, Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { pagesKey } from '@/api/book-keys';
import { deleteBook, deletePage, listPages, type BookPage } from '@/api/books';
import { useIndexStates } from '@/api/page-indexer';
import { Button } from '@/components/Button';
import { PrepareBanner } from '@/components/PrepareBanner';
import { Banner } from '@/components/status/Banner';
import { StatusView } from '@/components/status/StatusView';
import { confirmAsync } from '@/confirm';
import { useStrings } from '@/language';
import { hairline, minTouchSize, screenPadding, spacing, text, useColors, type Palette } from '@/theme';
import { useReloadOnFocus } from '@/use-reload-on-focus';
import { useResource } from '@/use-resource';
import { useTapLock } from '@/use-tap-lock';

// What is being deleted right now: one thing at a time.
type Deleting = { what: 'book' } | { what: 'page'; pageNumber: number } | null;

export default function BookScreen() {
  const strings = useStrings();
  const styles = createStyles(useColors());
  const once = useTapLock();
  const { bookId, title = '' } = useLocalSearchParams<{ bookId: string; title?: string }>();
  const load = useCallback((signal: AbortSignal) => listPages(bookId, signal), [bookId]);
  const { data: pages, error, reload } = useResource(pagesKey(bookId), load);
  useReloadOnFocus(reload);

  const preparing = useIndexStates();
  const [deleting, setDeleting] = useState<Deleting>(null);
  const [failed, setFailed] = useState<string | null>(null);
  // A second tap while the question is open, or while deleting, must do nothing.
  const busy = useRef(false);
  // A running delete is not stopped when the user leaves: stopping it can't undo it.
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);

  async function remove(next: NonNullable<Deleting>) {
    if (busy.current) return;
    busy.current = true;
    const sure =
      next.what === 'book'
        ? await confirmAsync(
            strings.books.deleteTitle(title),
            strings.books.deleteMessage(pages ? pages.length : null),
            strings.books.deleteConfirm,
            strings.books.deleteCancel,
          )
        : await confirmAsync(
            strings.books.deletePageTitle(next.pageNumber),
            strings.books.deletePageMessage,
            strings.books.deleteConfirm,
            strings.books.deleteCancel,
          );
    if (sure) {
      setDeleting(next);
      setFailed(null);
      const result = next.what === 'book' ? await deleteBook(bookId) : await deletePage(bookId, next.pageNumber);
      if (here.current) {
        setDeleting(null);
        if (!result.ok) setFailed(`${result.error.message} ${strings.books.notDeleted}`);
        else if (next.what === 'book') {
          if (router.canGoBack()) router.back();
          else router.replace('/books');
        }
      }
    }
    busy.current = false;
  }

  // The server says whether a page is ready; while it isn't, what this app is doing about it.
  function pageState(page: BookPage): string {
    if (page.indexed) return strings.books.ready;
    const step = preparing.get(page.pageId)?.step;
    if (step === 'running') return strings.books.preparing;
    if (step === 'waiting') return strings.books.prepareWaiting;
    return step === 'failed' ? strings.books.prepareFailed : strings.books.notReady;
  }

  function renderPage({ item }: { item: BookPage }) {
    const isDeleting = deleting?.what === 'page' && deleting.pageNumber === item.pageNumber;
    return (
      <View style={[styles.row, isDeleting && styles.dimmed]}>
        <Pressable
          accessibilityRole="button"
          onPress={() => once(() => router.push({ pathname: '/pages/[pageId]', params: { pageId: item.pageId } }))}
          disabled={deleting !== null}
          style={({ pressed }) => [styles.open, pressed && styles.pressed]}>
          <Text style={styles.page}>{strings.books.page(item.pageNumber)}</Text>
          <Text style={styles.state}>
            {isDeleting ? strings.books.deleting : pageState(item)}
          </Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={strings.books.deletePageLabel(item.pageNumber)}
          aria-disabled={deleting !== null}
          disabled={deleting !== null}
          onPress={() => remove({ what: 'page', pageNumber: item.pageNumber })}
          style={({ pressed }) => [styles.delete, pressed && styles.pressed]}>
          <Text style={[styles.deleteText, deleting !== null && styles.dimmed]}>{strings.books.deleteConfirm}</Text>
        </Pressable>
      </View>
    );
  }

  const header = <Stack.Screen options={{ title: title || strings.books.title }} />;

  if (!pages) {
    return (
      <SafeAreaView style={styles.screen} edges={['bottom']}>
        {header}
        <StatusView
          status={
            !error
              ? { kind: 'loading' }
              : error.kind === 'auth'
                ? { kind: 'session_expired', message: error.message, onRetry: reload }
                : error.kind === 'notFound' // deleted elsewhere: asking again can't bring it back
                  ? { kind: 'failed', message: error.message }
                  : { kind: 'failed', message: error.message, onRetry: reload }
          }
        />
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.screen} edges={['bottom']}>
      {header}
      <FlatList
        data={pages}
        keyExtractor={(page) => page.pageId}
        contentContainerStyle={styles.list}
        ListHeaderComponent={
          <>
            {error ? (
              <View style={styles.banner}>
                <Banner message={error.message} action={{ label: strings.errors.retry, onPress: reload }} />
              </View>
            ) : null}
            {pages.some((page) => !page.indexed) ? (
              <View style={styles.banner}>
                <PrepareBanner bookId={bookId} pages={pages} />
              </View>
            ) : null}
            {pages.length > 0 ? <Text style={styles.count}>{strings.books.pageCount(pages.length)}</Text> : null}
          </>
        }
        renderItem={renderPage}
        ItemSeparatorComponent={() => <View style={styles.divider} />}
        ListEmptyComponent={<StatusView status={{ kind: 'empty', message: strings.books.noPages }} />}
      />
      <View style={styles.footer}>
        {failed ? <Banner message={failed} /> : null}
        <Button
          label={strings.qa.title}
          onPress={() => once(() => router.push({ pathname: '/books/[bookId]/ask', params: { bookId, title } }))}
          disabled={deleting !== null}
        />
        <Button
          label={deleting?.what === 'book' ? strings.books.deleting : strings.books.delete}
          onPress={() => remove({ what: 'book' })}
          variant="secondary"
          disabled={deleting !== null}
        />
      </View>
    </SafeAreaView>
  );
}

function createStyles(c: Palette) {
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: c.background },
    list: { flexGrow: 1 },
    banner: { paddingHorizontal: screenPadding, paddingTop: screenPadding },
    count: { ...text.sectionLabel, color: c.textSecondary, padding: screenPadding, paddingBottom: spacing.xs },
    row: { flexDirection: 'row', alignItems: 'center' },
    open: {
      flex: 1,
      minHeight: minTouchSize + 16,
      paddingLeft: screenPadding,
      paddingVertical: spacing.sm,
      justifyContent: 'center',
      gap: spacing.xxs,
    },
    page: { ...text.body, fontWeight: '600', color: c.text },
    state: { ...text.caption, color: c.textSecondary },
    delete: {
      minHeight: minTouchSize,
      minWidth: minTouchSize,
      paddingHorizontal: screenPadding,
      justifyContent: 'center',
      alignItems: 'center',
    },
    deleteText: { ...text.caption, color: c.accent },
    pressed: { opacity: 0.6 },
    dimmed: { opacity: 0.5 },
    divider: { height: hairline, backgroundColor: c.divider, marginLeft: screenPadding },
    footer: {
      paddingHorizontal: screenPadding,
      paddingTop: spacing.sm,
      paddingBottom: spacing.md,
      borderTopWidth: hairline,
      borderTopColor: c.divider,
      gap: spacing.sm,
    },
  });
}
