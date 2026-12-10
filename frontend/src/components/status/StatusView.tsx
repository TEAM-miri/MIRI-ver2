// A whole-area state, shown instead of content: loading, empty, failed, session expired, and
// the Q&A states (still indexing, no evidence). Spec §6. Empty, indexing and no_evidence are
// neutral messages, never shown as errors.

import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';

import { Button } from '@/components/Button';
import { useStrings } from '@/language';
import { screenPadding, spacing, text, useColors, type Palette } from '@/theme';

type Action = { label: string; onPress: () => void };

export type Status =
  | { kind: 'loading'; message?: string }
  | { kind: 'empty'; message: string; action?: Action }
  // `onRetry` only where sending again is safe (spec §6 "failed").
  | { kind: 'failed'; message: string; onRetry?: () => void; action?: Action }
  // Anonymous sign-in couldn't be restored: retrying checks it again (no login screen).
  | { kind: 'session_expired'; message: string; onRetry: () => void }
  | { kind: 'indexing'; message?: string; onRetry?: () => void }
  | { kind: 'no_evidence'; message?: string };

export function StatusView({ status }: { status: Status }) {
  const strings = useStrings();
  const colors = useColors();
  const styles = createStyles(colors);

  if (status.kind === 'loading') {
    return (
      <View style={styles.container} aria-live="polite">
        <ActivityIndicator size="large" color={colors.accent} />
        <Text style={styles.message}>{status.message ?? strings.status.loading}</Text>
      </View>
    );
  }

  const title =
    status.kind === 'failed'
      ? strings.errors.title
      : status.kind === 'session_expired'
        ? strings.status.sessionExpiredTitle
        : undefined;
  const message =
    status.kind === 'indexing'
      ? (status.message ?? strings.status.indexing)
      : status.kind === 'no_evidence'
        ? (status.message ?? strings.status.noEvidence)
        : status.message;
  const retry = 'onRetry' in status ? status.onRetry : undefined;
  const action = 'action' in status ? status.action : undefined;

  return (
    <View style={styles.container} aria-live="polite">
      {title ? <Text style={styles.title}>{title}</Text> : null}
      <Text style={styles.message}>{message}</Text>
      <View style={styles.buttons}>
        {retry ? <Button label={strings.errors.retry} onPress={retry} variant="secondary" /> : null}
        {action ? <Button label={action.label} onPress={action.onPress} variant="text" /> : null}
      </View>
    </View>
  );
}

function createStyles(c: Palette) {
  return StyleSheet.create({
    container: { flex: 1, justifyContent: 'center', alignItems: 'stretch', padding: screenPadding, gap: spacing.sm },
    title: { ...text.word, color: c.text, textAlign: 'center' },
    message: { ...text.body, color: c.textSecondary, textAlign: 'center' },
    buttons: { gap: spacing.xs, marginTop: spacing.sm },
  });
}
