// The two collapsible sections above a word list: "원문 보기" and "요약 보기".
// Used by the results screen and by a reopened saved list.

import { useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';

import type { PageSummary } from '@/api/response-data';
import { useStrings } from '@/language';
import { hairline, minTouchSize, screenPadding, spacing, text, useColors, type Palette } from '@/theme';

// "원문 보기": closed by default, tap to show the text read from the photo.
export function OriginalText({ text: original }: { text: string }) {
  const strings = useStrings();
  const styles = createStyles(useColors());
  const [open, setOpen] = useState(false);

  return (
    <View style={styles.section}>
      <Toggle label={strings.results.showOriginal} open={open} onPress={() => setOpen(!open)} />
      {/* <Text> keeps "\n" line breaks as they are. selectable lets the user copy it. */}
      {open ? (
        <Text selectable style={styles.originalText}>
          {original}
        </Text>
      ) : null}
    </View>
  );
}

type SummaryProps = {
  summary?: PageSummary;
  // Shown when there is no summary (and none is loading).
  missingText: string;
  // A summary is being made right now: shows a spinner instead of missingText.
  loading?: boolean;
  // Called each time the section is opened while there is no summary, so the screen can
  // ask for one (a reopened saved list). The screen decides whether to send a request.
  onOpenWithoutSummary?: () => void;
};

/**
 * "요약 보기": closed by default. `summary` comes with the scan (AI v11) or from the DB
 * for a saved list.
 */
export function SummarySection({ summary, missingText, loading = false, onOpenWithoutSummary }: SummaryProps) {
  const strings = useStrings();
  const colors = useColors();
  const styles = createStyles(colors);
  const [open, setOpen] = useState(false);

  // The server chose not to make a summary: don't offer one.
  if (summary?.status === 'disabled') return null;

  function toggle() {
    if (!open && !summary) onOpenWithoutSummary?.();
    setOpen(!open);
  }

  // One line instead of points when there is nothing to show.
  const message = !summary
    ? missingText
    : summary.status === 'error'
      ? strings.results.summaryFailed
      : summary.status === 'no_text'
        ? strings.results.summaryNoText
        : null;

  return (
    <View style={styles.section}>
      <Toggle label={strings.results.showSummary} open={open} onPress={toggle} />

      {open && loading ? (
        <View style={styles.loading}>
          <ActivityIndicator color={colors.accent} />
          <Text style={styles.summaryNote}>{strings.saved.summarizing}</Text>
        </View>
      ) : null}

      {open && !loading && message ? (
        <View style={styles.summaryBody}>
          <Text style={styles.summaryNote}>{message}</Text>
        </View>
      ) : null}

      {open && summary && !message ? (
        <View style={styles.summaryBody}>
          {summary.points.map((point, index) => (
            <View key={index} style={styles.summaryPoint}>
              <Text style={styles.summaryText}>•</Text>
              <Text selectable style={[styles.summaryText, styles.summaryPointText]}>
                {point}
              </Text>
            </View>
          ))}
          {/* Why a summary is empty or uncertain (needs_review), written by the AI. */}
          {summary.warnings.map((warning, index) => (
            <Text key={index} style={styles.summaryNote}>
              {warning}
            </Text>
          ))}
          {summary.points.length > 0 ? <Text style={styles.summaryNote}>{strings.results.summaryNote}</Text> : null}
        </View>
      ) : null}
    </View>
  );
}

function Toggle({ label, open, onPress }: { label: string; open: boolean; onPress: () => void }) {
  const styles = createStyles(useColors());
  return (
    <Pressable accessibilityRole="button" aria-expanded={open} onPress={onPress} style={styles.toggle}>
      <Text style={styles.toggleText}>{label}</Text>
      <Text style={styles.chevron}>{open ? '▲' : '▼'}</Text>
    </Pressable>
  );
}

function createStyles(c: Palette) {
  return StyleSheet.create({
    section: {
      marginHorizontal: screenPadding,
      borderBottomWidth: hairline,
      borderBottomColor: c.divider,
    },
    toggle: {
      minHeight: minTouchSize,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
    },
    toggleText: { ...text.body, color: c.accent },
    chevron: { ...text.tag, color: c.textSecondary },
    originalText: { ...text.example, color: c.text, paddingBottom: spacing.md },
    summaryBody: { gap: spacing.sm, paddingBottom: spacing.md },
    loading: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingBottom: spacing.md },
    summaryPoint: { flexDirection: 'row', gap: spacing.sm },
    summaryPointText: { flex: 1 }, // wrap long points next to the bullet
    summaryText: { ...text.example, color: c.text },
    summaryNote: { ...text.caption, color: c.textSecondary },
  });
}
