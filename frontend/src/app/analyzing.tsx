// Analyzing screen: uploads the photo, waits for the server, then shows results or an error.
// With ?again=1 it analyzes the corrected text of the page shown in the results instead.
// A scan into a book is a job on the server when JOBS_READY is on (JobAnalyzing); ?job=1 shows
// the one that is already there.

import { Redirect, router, useLocalSearchParams } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import { Image, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { createAttempt } from '@/api/attempt';
import { PAGES_PREFIX } from '@/api/book-keys';
import { cache } from '@/api/cache';
import type { ApiError } from '@/api/envelope';
import { pageIndexer } from '@/api/page-indexer';
import { reanalyzePage } from '@/api/reanalyze';
import { newRequestId } from '@/api/request-id';
import { scanImage, type ScanError } from '@/api/scan';
import { Button } from '@/components/Button';
import { ErrorView } from '@/components/ErrorView';
import { JobAnalyzing } from '@/components/JobAnalyzing';
import { JobProgress, type JobPhase } from '@/components/status/JobProgress';
import { JOBS_READY } from '@/config';
import { useScan } from '@/scan-context';
import { useLanguage, useStrings } from '@/language';
import { screenPadding, spacing, useColors, type Palette } from '@/theme';
import { useLeaveWarning } from '@/use-leave-warning';

const PHOTO_PHASES: readonly JobPhase[] = ['preparing', 'sending'];
const TEXT_PHASES: readonly JobPhase[] = ['running'];

export default function AnalyzingScreen() {
  const { again, job } = useLocalSearchParams<{ again?: string; job?: string }>();
  const { photoUri, level, wordCount, target } = useScan();
  const { language: meaningLanguage } = useLanguage();
  const request = useMemo(
    () =>
      job !== '1' && photoUri && target
        ? {
            bookId: target.book.id,
            bookTitle: target.book.title,
            pageNumber: target.pageNumber,
            level,
            wordCount,
            meaningLanguage,
            photoUri,
          }
        : null,
    [job, photoUri, target, level, wordCount, meaningLanguage],
  );
  if (JOBS_READY && again !== '1' && (job === '1' || request)) return <JobAnalyzing request={request} />;
  return <DirectAnalyzing />;
}

// One request that answers at the end; leaving the screen cancels it.
function DirectAnalyzing() {
  const strings = useStrings();
  const styles = createStyles(useColors());
  const { photoUri, level, wordCount, target, result, edited, setResult } = useScan();
  const again = useLocalSearchParams<{ again?: string }>().again === '1';
  // The app language is also the language of the meanings and the summary.
  const { language: meaningLanguage } = useLanguage();
  const [error, setError] = useState<ScanError | ApiError | null>(null);
  // Bumping this number re-runs the effect below, i.e. sends the request again.
  const [attempt, setAttempt] = useState(0);
  // This screen is one "시작" tap: every retry here sends the same request ID.
  const [requestId] = useState(() => createAttempt(newRequestId));
  const [phase, setPhase] = useState<JobPhase>(again ? 'running' : 'preparing');
  const [startedAt, setStartedAt] = useState(() => Date.now());

  // Plain values, so the effect doesn't restart when an unrelated part of an object changes.
  const bookId = again ? result?.bookPage?.bookId : target?.book.id;
  const pageNumber = target?.pageNumber;
  const editedPageId = again ? edited?.pageId : undefined;

  useEffect(() => {
    if (!photoUri || (again && (!bookId || !editedPageId))) return;

    // Aborting this controller stops the request. That happens in the cleanup function
    // below, which React runs when the user leaves this screen (Cancel or the back button).
    const controller = new AbortController();

    const settings = { level, wordCount, meaningLanguage };
    const request =
      bookId && editedPageId
        ? reanalyzePage({ bookId, pageId: editedPageId, requestId: requestId.id(), ...settings }, controller.signal)
        : scanImage(
            {
              uri: photoUri,
              ...settings,
              ...(bookId && pageNumber !== undefined
                ? { book: { bookId, pageNumber, requestId: requestId.id() } }
                : {}),
            },
            controller.signal,
            () => setPhase('sending'),
          );

    request.then((answer) => {
      if (controller.signal.aborted) return; // the user already left: do nothing
      if (answer.ok) {
        setResult(answer.data);
        // Prepare the stored page for questions, in the background.
        const { bookPage } = answer.data;
        if (bookPage && !again) pageIndexer.enqueue({ bookId: bookPage.bookId, pageId: bookPage.pageId });
        // Back to the results that asked for it, or instead of this screen, so "back" from
        // Results doesn't return here.
        if (again) router.dismissTo('/results');
        else router.replace('/results');
      } else if (answer.error.kind !== 'cancelled') {
        setError(answer.error);
      }
    });

    return () => {
      controller.abort();
      // The server may have stored the page, also when the answer failed or was cancelled.
      if (bookId) cache.invalidate(PAGES_PREFIX);
    };
  }, [photoUri, level, wordCount, meaningLanguage, bookId, pageNumber, again, editedPageId, requestId, attempt, setResult]);

  // Going Home now would cancel the analysis.
  useLeaveWarning(error ? null : strings.goHome.losesAnalysis);

  // Can happen if the app reloaded and lost its state: start over. (Not after a re-analysis
  // succeeded: then `edited` is cleared while this screen is closing.)
  if (!photoUri) return <Redirect href="/" />;

  if (error) {
    return (
      <SafeAreaView style={styles.screen} edges={['bottom']}>
        <ErrorView
          message={error.message}
          onRetry={() => {
            setError(null);
            setPhase(again ? 'running' : 'preparing');
            setStartedAt(Date.now());
            setAttempt(attempt + 1);
          }}
          // A failed re-analysis keeps the results it came from; otherwise start over with
          // dismissAll(), which closes every screen above Home.
          chooseAnotherLabel={again ? strings.errors.back : undefined}
          onChooseAnother={() => (again ? router.back() : router.dismissAll())}
          // The photo itself was the problem: back to Home, which opens the camera.
          onRetake={
            error.kind === 'retake'
              ? () => router.dismissTo({ pathname: '/', params: { open: 'camera' } })
              : undefined
          }
          onChooseBook={error.kind === 'bookNotFound' ? () => router.dismissTo('/capture') : undefined}
        />
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.screen} edges={['bottom']}>
      <View style={styles.photoArea}>
        <Image source={{ uri: photoUri }} style={styles.photo} resizeMode="contain" />
        {/* A see-through layer on top of the photo dims it. */}
        <View style={styles.overlay} />
      </View>

      <View style={styles.footer}>
        <JobProgress
          phases={again ? TEXT_PHASES : PHOTO_PHASES}
          phase={phase}
          startedAt={startedAt}
          note={`${again ? strings.analyzing.again : strings.analyzing.message}\n${strings.analyzing.leaveNote}`}
        />
        {/* Leaving the screen triggers the cleanup above, which aborts the request. */}
        <Button label={strings.analyzing.cancel} onPress={() => router.back()} variant="secondary" />
      </View>
    </SafeAreaView>
  );
}

function createStyles(c: Palette) {
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: c.background },
    photoArea: { flex: 1, marginHorizontal: screenPadding, marginTop: spacing.md },
    photo: { flex: 1 },
    // StyleSheet.absoluteFill makes the layer cover its parent exactly.
    overlay: { ...StyleSheet.absoluteFill, backgroundColor: c.overlay },
    footer: { paddingHorizontal: screenPadding, paddingVertical: spacing.md, gap: spacing.md },
  });
}
