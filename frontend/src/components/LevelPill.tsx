import { StyleSheet, Text, View } from 'react-native';

import { radius, spacing, text, useColors, type Palette } from '@/theme';

// Small rounded tag, e.g. "중급".
export function LevelPill({ label }: { label: string }) {
  const styles = createStyles(useColors());
  return (
    <View style={styles.pill}>
      <Text style={styles.label}>{label}</Text>
    </View>
  );
}

function createStyles(c: Palette) {
  return StyleSheet.create({
    pill: {
      backgroundColor: c.accentSoft,
      borderRadius: radius.pill,
      paddingHorizontal: spacing.sm,
      paddingVertical: spacing.xxs,
    },
    label: { ...text.tag, color: c.accent },
  });
}
