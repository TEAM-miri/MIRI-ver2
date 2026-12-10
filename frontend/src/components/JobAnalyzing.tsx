// The analyzing screen for a job (job-store.ts): the server works by itself, so the user may
// leave. Shows the real stage the server reports, then opens the results.

import { Redirect, router, useFocusEffect } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import { Image, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { jobStore, useJob } from '@/api/job-session';
import { isSameRequest, type JobRequest, type JobState } from '@/api/job-store';
import { toRetakeReason } from '@/api/jobs-data';
import { confirmAsync } from '@/confirm';
import { useStrings } from '@/language';
import { useScan } from '@/scan-context';
import type { Strings } from '@/strings';
import { screenPadding, spacing, text, useColors, type Palette } from '@/theme';

import { Button } from './Button';
import { ErrorView } from './ErrorView';
import { JobProgress, type JobPhase } from './status/JobProgress';

const PHASES: readonly JobPhase[] = ['preparing', 'uploading', 'queued', 'ocr', 'vocabulary', 'summary', 'indexing'];

/** @param request  a new analysis, or null to show the one that is there */
export function JobAnalyzing({ request }: { request: JobRequest | null }) {
  const strings = useStrings();
  const styles = createStyles(useColors());
  const { restoreScan } = useScan();
  const state = useJob();
  // What was there when the screen opened: another analysis isn't replaced without asking.
  const [other, setOther] = useState(() => (request === null ? null : occupiedBy(jobStore.get(), request)));

  // Nothing to show: e.g. the address was opened directly.
  const [nothing] = useState(() => request === null && jobStore.get().step === 'idle');
  // This screen starts one analysis, however the store's state changes afterwards.
  const mayStart = useRef(request !== null);

  // Starts it, and opens the results, but only while this screen is the one on top.
  useFocusEffect(
    useCallback(() => {
      if (other) return;
      if (request && mayStart.current) {
        mayStart.current = false;
        void jobStore.start(request); // does nothing when this very analysis is there
      }
      const current = jobStore.get();
      if (current.step !== 'done') return;
      restoreScan(current.info, current.result);
      // Without words there's nothing to save, so nothing to come back to.
      if (!current.result.listId) void jobStore.forget();
      router.replace('/results');
      // `state`: again whenever the analysis gets further.
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [other, request, state, restoreScan]),
  );

  if (nothing) return <Redirect href="/" />;

  if (other) {
    return (
      <SafeAreaView style={styles.screen} edges={['bottom']}>
        <View style={styles.center}>
          <Text style={styles.title}>{strings.job.otherTitle}</Text>
          <Text style={styles.message}>
            {strings.job.other(strings.results.page(other.info.bookTitle, other.info.pageNumber))}
          </Text>
          <Button
            label={strings.job.showOther}
            onPress={() => {
              mayStart.current = false;
              setOther(null);
            }}
          />
          <Button
            label={strings.job.dropOther}
            variant="secondary"
            onPress={async () => {
              const { dropTitle, dropMessage, dropConfirm, dropCancel } = strings.job;
              if (!(await confirmAsync(dropTitle, dropMessage, dropConfirm, dropCancel))) return;
              await jobStore.forget();
              setOther(null);
            }}
          />
        </View>
      </SafeAreaView>
    );
  }

  if (state.step === 'sendFailed' || state.step === 'failed' || state.step === 'loadFailed') {
    const failure = state.step === 'loadFailed' ? 'other' : state.failure;
    // Only a new photo helps; a page without a word list may work with other settings.
    const retake = failure === 'photo';
    return (
      <SafeAreaView style={styles.screen} edges={['bottom']}>
        <ErrorView
          message={messageOf(state, strings)}
          onRetry={() => void jobStore.retry()}
          onRetake={
            retake
              ? () => {
                  void jobStore.forget();
                  router.dismissTo({ pathname: '/', params: { open: 'camera' } });
                }
              : undefined
          }
          onChooseBook={
            failure === 'book'
              ? () => {
                  void jobStore.forget();
                  // Without the photo in memory (after a restart) there's nothing to choose a book for.
                  if (request) router.dismissTo('/capture');
                  else router.dismissAll();
                }
              : undefined
          }
          chooseAnotherLabel={strings.job.close}
          onChooseAnother={() => {
            void jobStore.forget();
            router.dismissAll();
          }}
        />
      </SafeAreaView>
    );
  }

  if (state.step === 'idle' || state.step === 'done') return <SafeAreaView style={styles.screen} edges={['bottom']} />;

  // Until the server has the photo, only this screen may be left, not the app.
  const uploading = state.step === 'preparing' || state.step === 'sending';
  const notes = [uploading ? strings.job.uploadNote : strings.job.leaveNote];
  if (state.step === 'running' && state.offline) notes.unshift(strings.job.offline);
  if (state.step === 'running' && state.stuck) notes.unshift(strings.job.stuck);
  return (
    <SafeAreaView style={styles.screen} edges={['bottom']}>
      <View style={styles.photoArea}>
        <Image source={{ uri: state.info.photoUri }} style={styles.photo} resizeMode="contain" />
        <View style={styles.overlay} />
      </View>
      <View style={styles.footer}>
        <JobProgress phases={PHASES} phase={phaseOf(state)} startedAt={state.info.startedAt} note={notes.join('\n')} />
        {state.step === 'running' && state.stuck ? (
          <Button label={strings.job.startAgain} onPress={() => void jobStore.retry()} />
        ) : null}
        <Button label={strings.job.leave} onPress={() => router.dismissAll()} variant="secondary" />
      </View>
    </SafeAreaView>
  );
}

// Another analysis that is still running or whose results weren't used yet.
function occupiedBy(state: JobState, request: JobRequest): Exclude<JobState, { step: 'idle' }> | null {
  // A failed one is replaced.
  if (state.step === 'idle' || state.step === 'failed' || state.step === 'sendFailed') return null;
  return isSameRequest(state.info, request) ? null : state;
}

function phaseOf(state: Exclude<JobState, { step: 'idle' | 'done' }>): JobPhase {
  switch (state.step) {
    case 'preparing':
      return 'preparing';
    case 'running':
      return state.stage;
    case 'loading':
      return 'indexing';
    default:
      return 'uploading';
  }
}

function messageOf(
  state: Extract<JobState, { step: 'sendFailed' | 'failed' | 'loadFailed' }>,
  strings: Strings,
): string {
  if (state.step === 'loadFailed') return state.error.message;
  // Found after a restart: the server never got it, and there's no other error to show.
  if (state.step === 'sendFailed') return state.error.message || strings.job.notSent;
  switch (state.failure) {
    case 'photo': {
      const reason = state.step === 'failed' ? toRetakeReason(state.code) : undefined;
      return reason ? strings.errors.retakeReasons[reason] : strings.errors.retakeMessage;
    }
    case 'words':
      return strings.job.wordsFailed;
    case 'book':
      return strings.errors.codes.BOOK_NOT_FOUND;
    default:
      return state.code === 'JOB_INTERRUPTED'
        ? strings.job.interrupted
        : state.code === 'JOB_TIMEOUT' || state.code === 'HTTP_504'
          ? strings.errors.timeout
          : strings.job.failed;
  }
}

function createStyles(c: Palette) {
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: c.background },
    center: { flex: 1, justifyContent: 'center', padding: screenPadding, gap: spacing.md },
    title: { ...text.word, color: c.text },
    message: { ...text.body, color: c.textSecondary },
    photoArea: { flex: 1, marginHorizontal: screenPadding, marginTop: spacing.md },
    photo: { flex: 1 },
    overlay: { ...StyleSheet.absoluteFill, backgroundColor: c.overlay },
    footer: { paddingHorizontal: screenPadding, paddingVertical: spacing.md, gap: spacing.md },
  });
}
