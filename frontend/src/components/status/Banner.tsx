// An inline notice above content: outdated results (stale), part of the results failed
// (partial), or a warning from the server. It never hides the content under it.

import { Pressable, StyleSheet, Text, View } from 'react-native';

import { minTouchSize, radius, spacing, text, useColors, type Palette } from '@/theme';

type Props = {
  // warning = something the user should act on or know (stale, partial, validation warnings)
  // info    = neutral (e.g. "default recommendations", "fewer words than requested")
  tone?: 'warning' | 'info';
  message: string;
  action?: { label: string; onPress: () => void; disabled?: boolean };
};

export function Banner({ tone = 'warning', message, action }: Props) {
  const styles = createStyles(useColors());
  return (
    <View
      style={[styles.banner, tone === 'warning' ? styles.warning : styles.info]}
      // Screen readers announce it when it appears (e.g. after an edit makes results outdated).
      aria-live="polite"
      accessibilityRole={tone === 'warning' ? 'alert' : undefined}>
      <Text style={styles.message}>{message}</Text>
      {action ? (
        <Pressable
          accessibilityRole="button"
          aria-disabled={!!action.disabled}
          disabled={action.disabled}
          onPress={action.onPress}
          style={({ pressed }) => [styles.action, (pressed || action.disabled) && styles.dimmed]}>
          <Text style={styles.actionText}>{action.label}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

function createStyles(c: Palette) {
  return StyleSheet.create({
    banner: { borderRadius: radius.md, padding: spacing.md, gap: spacing.xs },
    warning: { backgroundColor: c.accentSoft },
    info: { backgroundColor: c.surface },
    message: { ...text.body, color: c.text },
    action: { minHeight: minTouchSize, justifyContent: 'center', alignSelf: 'flex-start' },
    actionText: { ...text.body, fontWeight: '600', color: c.accent },
    dimmed: { opacity: 0.5 },
  });
}
