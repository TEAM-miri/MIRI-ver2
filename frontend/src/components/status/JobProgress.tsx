// Progress of one long AI request. The AI runs one request at a time on a local GPU, so waits
// can be long: this shows which real step is happening and how long it has taken, so the app
// never looks frozen. No percentages: nothing reports one.

import { useEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';

import { useStrings } from '@/language';
import { spacing, text, useColors, type Palette } from '@/theme';

// preparing: on the phone. sending: one request that uploads and analyzes (POST /scan answers
// only at the end, so the app can't tell the two apart). running: a request without an upload.
// answering: a question about a book. submitting / checkingSaved: a quiz.
// uploading to indexing: an analysis job, as the server reports it.
export type JobPhase = 'preparing' | 'sending' | 'running' | 'answering' | 'submitting' | 'checkingSaved'
  | 'uploading' | 'queued' | 'ocr' | 'vocabulary' | 'summary' | 'indexing';

type Props = {
  // This request's steps in order, and the one happening now.
  phases: readonly JobPhase[];
  phase: JobPhase;
  // When the request started (Date.now()), for the elapsed time.
  startedAt: number;
  note?: string;
};

export function JobProgress({ phases, phase, startedAt, note }: Props) {
  const strings = useStrings();
  const colors = useColors();
  const styles = createStyles(colors);
  const seconds = useElapsedSeconds(startedAt);
  const current = phases.indexOf(phase);
  const labels: Record<JobPhase, string> = {
    preparing: strings.job.preparing,
    sending: strings.job.sending,
    running: strings.job.running,
    answering: strings.job.answering,
    submitting: strings.job.submitting,
    checkingSaved: strings.job.checkingSaved,
    uploading: strings.job.uploading,
    queued: strings.job.queued,
    ocr: strings.job.ocr,
    vocabulary: strings.job.vocabulary,
    summary: strings.job.summary,
    indexing: strings.job.indexing,
  };

  return (
    <View style={styles.container}>
      <ActivityIndicator size="large" color={colors.accent} />
      <View style={styles.steps} aria-live="polite">
        {phases.map((step, index) => {
          const state = index < current ? 'done' : index === current ? 'current' : 'todo';
          return (
            <View key={step} style={styles.step}>
              <Text style={[styles.mark, state === 'current' && styles.currentText, state === 'todo' && styles.todoText]}>
                {state === 'done' ? '✓' : state === 'current' ? '●' : '○'}
              </Text>
              <Text style={[styles.label, state === 'current' && styles.currentText, state === 'todo' && styles.todoText]}>
                {labels[step]}
              </Text>
            </View>
          );
        })}
      </View>
      <Text style={styles.elapsed}>{strings.job.elapsed(seconds)}</Text>
      {note ? <Text style={styles.note}>{note}</Text> : null}
    </View>
  );
}

// Whole seconds since `startedAt`, updated every second.
function useElapsedSeconds(startedAt: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return Math.max(0, Math.floor((now - startedAt) / 1000));
}

function createStyles(c: Palette) {
  return StyleSheet.create({
    container: { alignItems: 'center', gap: spacing.md },
    steps: { alignSelf: 'stretch', gap: spacing.sm },
    step: { flexDirection: 'row', gap: spacing.sm, alignItems: 'flex-start' },
    mark: { ...text.body, color: c.textSecondary, width: 20, textAlign: 'center' },
    label: { ...text.body, color: c.text, flex: 1 },
    currentText: { color: c.accent, fontWeight: '600' },
    todoText: { color: c.textSecondary },
    elapsed: { ...text.caption, color: c.textSecondary },
    note: { ...text.caption, color: c.textSecondary, textAlign: 'center' },
  });
}
