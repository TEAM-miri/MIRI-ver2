// Results screen: the vocabulary list, with the original text and its summary in collapsible
// sections. The word list and the summary each show their own status (FE-03).

import { Redirect, router } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { FlatList, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { describeResults } from '@/api/results-data';
import { requestPageSummary } from '@/api/saved';
import type { ScanData } from '@/api/scan';
import { saveVocabulary, type SaveProgress } from '@/api/vocab';
import { toSaveRequest, type SaveRequest } from '@/api/vocab-data';
import { Button } from '@/components/Button';
import { ConfirmTextModal } from '@/components/ConfirmTextModal';
import { OriginalText, SummarySection } from '@/components/PageSections';
import { ResultStatus } from '@/components/ResultStatus';
import { Banner } from '@/components/status/Banner';
import { VocabRow } from '@/components/VocabRow';
import { jobStore } from '@/api/job-session';
import { REANALYZE_READY } from '@/config';
import { useScan } from '@/scan-context';
import { useLanguage, useStrings } from '@/language';
import type { Strings } from '@/strings';
import { hairline, screenPadding, spacing, text, useColors, type Palette } from '@/theme';
import { useLeaveWarning } from '@/use-leave-warning';
import { useTapLock } from '@/use-tap-lock';

export default function ResultsScreen() {
  const strings = useStrings();
  const styles = createStyles(useColors());
  const { result, resultNumber, level, wordCount, photoUri, target, edited } = useScan();
  const once = useTapLock();

  // Can happen if the app reloaded and lost its state: start over.
  if (!result) return <Redirect href="/" />;

  const { bookPage } = result;
  const view = describeResults(result, wordCount);
  const warnings = wordWarnings(result, strings);
  // The words and summary were made from a text the user has corrected since.
  const stale = edited !== null && edited.text !== result.extractedText.trim();

  // Without a book, the text is saved as confirmed_text only after the user checks it in
  // "본문 확인" (SaveButton). Check only: the confirmed text is the OCR text, so the words
  // match it. With a book the page is already stored, and checking the text is optional.
  // undefined = this result can't be saved: the server didn't send the fields the DB needs.
  const saveRequest = toSaveRequest(result, level, wordCount, result.extractedText);

  return (
    <SafeAreaView style={styles.screen} edges={['bottom']}>
      {/* FlatList only draws the rows on screen, so long lists stay fast. */}
      <FlatList
        data={result.vocabulary}
        // Words can repeat, so add the position to keep each key unique.
        keyExtractor={(item, index) => `${index}-${item.word}`}
        // The pill shows the level we asked for: the server doesn't send one per word.
        renderItem={({ item }) => (
          <VocabRow
            item={item}
            level={strings.levels[level]}
            language={result.language}
            onOpenSource={
              bookPage
                ? () =>
                    once(() =>
                      router.push({
                        pathname: '/pages/[pageId]',
                        // The page version the words were made from, also after a correction.
                        params: {
                          pageId: bookPage.pageId,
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
            {target && bookPage ? (
              <Text style={styles.page}>{strings.results.page(target.book.title, bookPage.pageNumber)}</Text>
            ) : null}
            <ResultStatus words={view.words} summary={view.summary} stale={stale} />
            {target && !bookPage ? (
              <View style={styles.banner}>
                <Banner message={strings.results.notInBook} />
              </View>
            ) : null}
            {stale ? (
              <View style={styles.banner}>
                <Banner
                  message={REANALYZE_READY ? strings.results.stale : strings.results.staleLater}
                  action={
                    REANALYZE_READY
                      ? {
                          label: strings.results.reanalyze,
                          onPress: () =>
                            once(() => router.push({ pathname: '/analyzing', params: { again: '1' } })),
                        }
                      : undefined
                  }
                />
              </View>
            ) : null}
            {view.partial ? (
              <View style={styles.banner}>
                <PartialBanner
                  key={resultNumber}
                  result={result}
                  partial={view.partial}
                  summaryMissing={view.summary === 'missing'}
                  stale={stale}
                  onRetryWords={() => once(() => router.replace('/analyzing'))}
                />
              </View>
            ) : null}
            {warnings.length > 0 ? (
              <View style={styles.banner}>
                <Banner message={warnings.map((warning) => `! ${warning}`).join('\n')} />
              </View>
            ) : null}
            <OriginalText text={edited?.text ?? result.extractedText} />
            {bookPage && result.language ? (
              <View style={styles.reviewLink}>
                <Button
                  label={strings.review.open}
                  onPress={() => once(() => router.push('/review'))}
                  variant="text"
                />
              </View>
            ) : null}
            <SummarySection summary={result.summary} missingText={strings.results.summaryUnavailable} />
            {view.words !== 'failed' ? (
              <Text style={styles.count}>{strings.results.wordTotal(result.vocabulary.length)}</Text>
            ) : null}
            {view.shortfall ? (
              <Text style={styles.shortfall}>{strings.results.shortfall(view.shortfall.asked, view.shortfall.got)}</Text>
            ) : null}
          </View>
        }
        // A failed word list is explained by the banner above: it isn't "no words".
        ListEmptyComponent={view.words === 'empty' ? <Text style={styles.empty}>{strings.results.empty}</Text> : undefined}
      />

      <View style={styles.footer}>
        {saveRequest ? (
          <SaveButton
            key={resultNumber} // a new result can be saved again
            request={saveRequest}
            // Words from the old text belong to that version of the page.
            pageId={bookPage ? (stale ? bookPage.pageId : (edited?.pageId ?? bookPage.pageId)) : undefined}
            listId={result.listId}
            onSaved={() => {
              // The analysis of this page is finished: Home has nothing to lead back to.
              const job = jobStore.get();
              const same = job.step === 'done' && job.info.bookId === bookPage?.bookId;
              if (same && job.info.pageNumber === bookPage?.pageNumber) void jobStore.forget();
            }}
            pageText={result.extractedText}
            photoUri={photoUri}
          />
        ) : null}
        {/* Close every screen above Home. */}
        <Button
          label={strings.results.scanAnother}
          onPress={() => router.dismissAll()}
          variant={saveRequest ? 'secondary' : 'primary'}
        />
      </View>
    </SafeAreaView>
  );
}

// Everything the server flagged for checking, each once.
function wordWarnings(result: ScanData, strings: Strings): string[] {
  const list: string[] = [];
  if (result.ocrReviewRequired) list.push(strings.results.review);
  const words = result.wordWarnings ?? [];
  if (words.includes('skipped')) list.push(strings.results.skipped);
  if (words.includes('refillFailed')) list.push(strings.results.refillFailed);
  if (words.includes('reading')) list.push(strings.results.checkReadings);
  // Flagged without a reason the app knows.
  if (words.includes('other') || (result.wordsNeedReview && words.length === 0)) list.push(strings.results.checkWords);
  return list;
}

type PartialProps = {
  result: ScanData;
  partial: 'wordsOnly' | 'summaryOnly';
  summaryMissing: boolean;
  stale: boolean;
  onRetryWords: () => void;
};
type RetryState = { step: 'idle' } | { step: 'loading' } | { step: 'failed'; message: string; canRetry: boolean };

// Only one of the two worked: says which, and offers to make the other one again where the
// server can. The scan already used the photo; a summary only needs the stored page.
function PartialBanner({ result, partial, summaryMissing, stale, onRetryWords }: PartialProps) {
  const strings = useStrings();
  const { language: appLanguage } = useLanguage();
  const { setSummary } = useScan();
  const [state, setState] = useState<RetryState>({ step: 'idle' });
  const controller = useRef<AbortController | null>(null);

  // Stop a running request when the user leaves the screen.
  useEffect(() => () => controller.current?.abort(), []);

  if (partial === 'summaryOnly') {
    return (
      <Banner
        message={strings.results.summaryOnly}
        action={stale ? undefined : { label: strings.results.retryWords, onPress: onRetryWords }}
      />
    );
  }

  const { bookPage, language } = result;
  const canRetry = !stale && !summaryMissing && bookPage && language && !(state.step === 'failed' && !state.canRetry);

  async function retrySummary() {
    if (!bookPage || !language || state.step === 'loading') return;
    controller.current = new AbortController();
    setState({ step: 'loading' });
    const answer = await requestPageSummary(
      bookPage.pageId,
      { text: result.extractedText, language },
      result.meaningLanguage ?? appLanguage,
      controller.current.signal,
    );
    if (answer.ok) setSummary(answer.data);
    else if (answer.error.kind !== 'cancelled') {
      const unsupported = answer.error.kind === 'notFound' || answer.error.kind === 'invalid';
      setState({ step: 'failed', message: answer.error.message, canRetry: !unsupported });
    }
  }

  const reason =
    state.step === 'failed'
      ? state.message
      : summaryMissing
        ? strings.results.summaryUnavailable
        : strings.results.summaryFailed;
  return (
    <Banner
      message={`${strings.results.wordsOnly} ${reason}`}
      action={
        canRetry
          ? {
              label: state.step === 'loading' ? strings.saved.summarizing : strings.results.retrySummary,
              onPress: retrySummary,
              disabled: state.step === 'loading',
            }
          : undefined
      }
    />
  );
}

type SaveState =
  | { step: 'idle' }
  | { step: 'saving' }
  | { step: 'saved'; title: string }
  | { step: 'failed'; message: string };

type SaveButtonProps = {
  request: SaveRequest;
  // Set when the page is already stored in a book.
  pageId?: string;
  // Set when the list is on the server already: only saving it is left.
  listId?: string;
  onSaved: () => void;
  pageText: string;
  photoUri: string | null;
};

// "단어장 저장": first "본문 확인" (the user checks the text against the photo), then creates
// the page and the list on the server and marks the list as saved. A page in a book is
// already stored, so both the check and creating it are skipped.
function SaveButton({ request, pageId, listId, onSaved, pageText, photoUri }: SaveButtonProps) {
  const strings = useStrings();
  const styles = createStyles(useColors());
  const [state, setState] = useState<SaveState>({ step: 'idle' });
  const [confirming, setConfirming] = useState(false);
  // Asked once: a retry after a failed save doesn't ask again.
  const confirmed = useRef(false);
  // Survives re-renders, so a retry continues from the step that failed.
  const progress = useRef<SaveProgress>(listId ? { pageId, listId } : {});
  const controller = useRef<AbortController | null>(null);

  // Stop a running save when the user leaves the screen.
  useEffect(() => () => controller.current?.abort(), []);
  // The words only exist on this screen until they're saved.
  // (A job's list stays on the server, and Home leads back to it.)
  useLeaveWarning(state.step === 'saved' || listId ? null : strings.goHome.losesWords);

  function onPress() {
    if (pageId || confirmed.current) save();
    else setConfirming(true);
  }

  async function save() {
    controller.current = new AbortController();
    setState({ step: 'saving' });
    if (pageId) progress.current.pageId = pageId;
    const result = await saveVocabulary(request, progress.current, controller.current.signal);
    if (result.ok) {
      setState({ step: 'saved', title: result.data.title });
      onSaved();
    }
    else if (result.error.kind !== 'cancelled') setState({ step: 'failed', message: result.error.message });
  }

  if (state.step === 'saved') {
    return (
      <View>
        <Text style={styles.saveNote}>{strings.results.saved(state.title)}</Text>
        <Button label={strings.results.openSaved} onPress={() => router.push('/saved')} variant="text" />
      </View>
    );
  }

  return (
    <View>
      {state.step === 'failed' ? <Text style={styles.saveNote}>{state.message}</Text> : null}
      {state.step === 'saving' && !listId ? (
        <Text style={styles.saveNote} aria-live="polite">
          {strings.results.savingNote}
        </Text>
      ) : null}
      <Button
        label={state.step === 'saving' ? strings.results.saving : state.step === 'failed' ? strings.errors.retry : strings.results.save}
        onPress={onPress}
        disabled={state.step === 'saving'}
      />
      <ConfirmTextModal
        visible={confirming}
        pageText={pageText}
        photoUri={photoUri}
        onConfirm={() => {
          confirmed.current = true;
          setConfirming(false);
          save();
        }}
        onRetake={() => {
          setConfirming(false);
          // Back to Home, which opens the camera (index.tsx).
          router.dismissTo({ pathname: '/', params: { open: 'camera' } });
        }}
        onCancel={() => setConfirming(false)}
      />
    </View>
  );
}

function createStyles(c: Palette) {
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: c.background },
    divider: { height: hairline, backgroundColor: c.divider, marginLeft: screenPadding },
    count: { ...text.sectionLabel, color: c.textSecondary, paddingHorizontal: screenPadding, paddingTop: spacing.lg },
    page: { ...text.sectionLabel, color: c.textSecondary, paddingHorizontal: screenPadding, paddingTop: spacing.md },
    banner: { paddingHorizontal: screenPadding, paddingTop: spacing.md },
    reviewLink: { alignItems: 'flex-start' },
    shortfall: { ...text.caption, color: c.accent, paddingHorizontal: screenPadding, paddingTop: spacing.xs },
    empty: { ...text.body, color: c.textSecondary, paddingHorizontal: screenPadding, paddingTop: spacing.md },
    footer: {
      paddingHorizontal: screenPadding,
      paddingTop: spacing.sm,
      paddingBottom: spacing.md,
      borderTopWidth: hairline,
      borderTopColor: c.divider,
      gap: spacing.sm,
    },
    saveNote: { ...text.body, color: c.textSecondary, textAlign: 'center', paddingBottom: spacing.xs },
  });
}
