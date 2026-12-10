// A reopened saved list: its words, plus the page text and the summary stored for the page
// (page_text_results). The word list is never sent to the AI again; a page without a stored
// summary gets one made (and stored by the backend) the first time 요약 보기 is opened.

import { Redirect, Stack, router, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { pageKey } from '@/api/book-keys';
import { getPage } from '@/api/pages';
import type { PageSummary } from '@/api/response-data';
import { deleteSavedVocab, getSavedVocab, requestPageSummary, type SavedListDetail } from '@/api/saved';
import { Button } from '@/components/Button';
import { OriginalText, SummarySection } from '@/components/PageSections';
import { Banner } from '@/components/status/Banner';
import { VocabRow } from '@/components/VocabRow';
import { API_V1 } from '@/config';
import { confirmAsync } from '@/confirm';
import { formatDateTime } from '@/format-date';
import { useLanguage, useStrings } from '@/language';
import { hairline, screenPadding, spacing, text, useColors, type Palette } from '@/theme';
import { useResource } from '@/use-resource';
import { useTapLock } from '@/use-tap-lock';

type State = { step: 'loading' } | { step: 'failed'; message: string } | { step: 'done'; detail: SavedListDetail };

export default function SavedListScreen() {
  const strings = useStrings();
  const colors = useColors();
  const styles = createStyles(colors);
  // Passed by the "내 단어장" screen.
  const { id, pageId, savedAt } = useLocalSearchParams<{ id: string; pageId: string; savedAt: string }>();
  const [state, setState] = useState<State>({ step: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const once = useTapLock();
  // Whether the page's text was changed after this list was made (v1). Unknown while loading
  // or when it can't be checked: nothing is claimed then.
  const loadPage = useCallback((signal: AbortSignal) => getPage(pageId ?? '', signal), [pageId]);
  const page = useResource(API_V1 && pageId ? pageKey(pageId) : null, loadPage);

  useEffect(() => {
    if (!id || !pageId) return;
    const controller = new AbortController();
    getSavedVocab({ id, pageId }, controller.signal).then((result) => {
      if (result.ok) setState({ step: 'done', detail: result.data });
      else if (result.error.kind !== 'cancelled') setState({ step: 'failed', message: result.error.message });
    });
    return () => controller.abort();
  }, [id, pageId, attempt]);

  // Opened without the list's details (e.g. after a reload): back to the list.
  if (!id || !pageId) return <Redirect href="/saved" />;

  const header = <Stack.Screen options={{ title: savedAt ? formatDateTime(savedAt) : strings.saved.title }} />;

  if (state.step === 'loading') {
    return (
      <SafeAreaView style={[styles.screen, styles.center]} edges={['bottom']}>
        {header}
        <ActivityIndicator size="large" color={colors.accent} />
      </SafeAreaView>
    );
  }

  if (state.step === 'failed') {
    return (
      <SafeAreaView style={[styles.screen, styles.center]} edges={['bottom']}>
        {header}
        <Text style={styles.message}>{state.message}</Text>
        <Button
          label={strings.errors.retry}
          onPress={() => {
            setState({ step: 'loading' });
            setAttempt(attempt + 1);
          }}
          variant="text"
        />
      </SafeAreaView>
    );
  }

  const { detail } = state;
  return (
    <SafeAreaView style={styles.screen} edges={['bottom']}>
      {header}
      <FlatList
        data={detail.vocabulary}
        keyExtractor={(item, index) => `${index}-${item.word}`}
        // No level pill: the level a saved list was made with isn't readable from the app.
        renderItem={({ item }) => (
          <VocabRow
            item={item}
            language={detail.pageLanguage}
            onOpenSource={
              API_V1
                ? () =>
                    once(() =>
                      router.push({
                        pathname: '/pages/[pageId]',
                        params: {
                          pageId,
                          word: item.surfaceForm ?? item.word,
                          sentence: item.example,
                          ...(item.sourceOffset !== undefined ? { offset: String(item.sourceOffset) } : {}),
                        },
                      }),
                    )
                : undefined
            }
          />
        )}
        ItemSeparatorComponent={() => <View style={styles.divider} />}
        ListHeaderComponent={
          <View>
            {page.data && !page.data.isLatest ? (
              <View style={styles.banner}>
                <Banner message={strings.saved.stale} />
              </View>
            ) : null}
            {detail.pageText ? <OriginalText text={detail.pageText} /> : null}
            <SavedSummary pageId={pageId} detail={detail} />
            <Text style={styles.count}>{strings.saved.wordTotal(detail.vocabulary.length)}</Text>
          </View>
        }
      />
      <View style={styles.footer}>
        <DeleteButton listId={id} />
      </View>
    </SafeAreaView>
  );
}

type MadeSummary =
  | { step: 'idle' }
  | { step: 'loading' }
  | { step: 'done'; summary: PageSummary }
  | { step: 'failed'; message: string; canRetry: boolean };

// "요약 보기" for a saved list: the stored summary, normally the one saved with the scan
// (needs_review shows its warnings under the points). With none stored (e.g. lists saved
// before summaries were stored), opening the section asks the backend to make one for this
// page, in the list's language when known, otherwise the app language; the backend stores
// it, so the next reopen reads it from the DB.
function SavedSummary({ pageId, detail }: { pageId: string; detail: SavedListDetail }) {
  const strings = useStrings();
  const { language: appLanguage } = useLanguage();
  const [made, setMade] = useState<MadeSummary>({ step: 'idle' });
  const controller = useRef<AbortController | null>(null);
  const { summary, pageText, pageLanguage, listLanguage } = detail;

  // Stop a running request when the user leaves the screen.
  useEffect(() => () => controller.current?.abort(), []);

  async function request() {
    if (!pageText || !pageLanguage) return;
    // One request at a time; a backend that can't do it (404/422) isn't asked again.
    if (made.step === 'loading' || made.step === 'done' || (made.step === 'failed' && !made.canRetry)) return;
    controller.current = new AbortController();
    setMade({ step: 'loading' });
    const result = await requestPageSummary(
      pageId,
      { text: pageText, language: pageLanguage },
      listLanguage ?? appLanguage,
      controller.current.signal,
    );
    if (result.ok) setMade({ step: 'done', summary: result.data });
    else if (result.error.kind !== 'cancelled') {
      const unsupported = result.error.kind === 'notFound' || result.error.kind === 'invalid';
      setMade({ step: 'failed', message: result.error.message, canRetry: !unsupported });
    }
  }

  return (
    <SummarySection
      summary={summary ?? (made.step === 'done' ? made.summary : undefined)}
      missingText={made.step === 'failed' ? made.message : strings.saved.noSummary}
      loading={made.step === 'loading'}
      // Only pages whose text and language we know can be summarized.
      onOpenWithoutSummary={pageText && pageLanguage ? request : undefined}
    />
  );
}

type DeleteState = { step: 'idle' } | { step: 'deleting' } | { step: 'failed'; message: string };

// "단어장 삭제": asks first, deletes, then goes back to "내 단어장" (which reloads).
function DeleteButton({ listId }: { listId: string }) {
  const strings = useStrings();
  const styles = createStyles(useColors());
  const [state, setState] = useState<DeleteState>({ step: 'idle' });
  const controller = useRef<AbortController | null>(null);

  // Stop a running delete when the user leaves the screen.
  useEffect(() => () => controller.current?.abort(), []);

  async function remove() {
    const sure = await confirmAsync(
      strings.saved.deleteTitle,
      strings.saved.deleteMessage,
      strings.saved.deleteConfirm,
      strings.saved.deleteCancel,
    );
    if (!sure) return;
    controller.current = new AbortController();
    setState({ step: 'deleting' });
    const result = await deleteSavedVocab(listId, controller.current.signal);
    if (result.ok) {
      if (router.canGoBack()) router.back();
      else router.replace('/saved');
    }
    else if (result.error.kind !== 'cancelled') setState({ step: 'failed', message: result.error.message });
  }

  return (
    <View>
      {state.step === 'failed' ? <Text style={styles.note}>{state.message}</Text> : null}
      <Button
        label={state.step === 'deleting' ? strings.saved.deleting : strings.saved.delete}
        onPress={remove}
        variant="secondary"
        disabled={state.step === 'deleting'}
      />
    </View>
  );
}

function createStyles(c: Palette) {
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: c.background },
    center: { alignItems: 'center', justifyContent: 'center', paddingHorizontal: screenPadding, gap: spacing.sm },
    message: { ...text.body, color: c.textSecondary, textAlign: 'center' },
    banner: { paddingHorizontal: screenPadding, paddingTop: spacing.md },
    count: { ...text.sectionLabel, color: c.textSecondary, paddingHorizontal: screenPadding, paddingTop: spacing.lg },
    divider: { height: hairline, backgroundColor: c.divider, marginLeft: screenPadding },
    footer: {
      paddingHorizontal: screenPadding,
      paddingTop: spacing.sm,
      paddingBottom: spacing.md,
      borderTopWidth: hairline,
      borderTopColor: c.divider,
    },
    note: { ...text.body, color: c.textSecondary, textAlign: 'center', paddingBottom: spacing.sm },
  });
}
