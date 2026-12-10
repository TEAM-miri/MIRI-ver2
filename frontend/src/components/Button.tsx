import { Pressable, StyleSheet, Text } from 'react-native';

import { minTouchSize, radius, spacing, text, useColors, type Palette } from '@/theme';

type Props = {
  label: string;
  onPress: () => void;
  // primary = filled accent, secondary = outlined, text = just the label (for "건너뛰기")
  variant?: 'primary' | 'secondary' | 'text';
  disabled?: boolean;
};

export function Button({ label, onPress, variant = 'primary', disabled = false }: Props) {
  const styles = createStyles(useColors());

  return (
    <Pressable
      accessibilityRole="button"
      aria-disabled={disabled}
      disabled={disabled}
      onPress={onPress}
      // `pressed` is true while the finger is down: fade the button a little as feedback.
      style={({ pressed }) => [styles.base, styles[variant], (pressed || disabled) && styles.dimmed]}>
      <Text style={[styles.label, styles[`${variant}Label`]]}>{label}</Text>
    </Pressable>
  );
}

function createStyles(c: Palette) {
  return StyleSheet.create({
    base: {
      minHeight: minTouchSize + 6, // a bit taller than the minimum, for the main actions
      paddingHorizontal: spacing.md,
      borderRadius: radius.md,
      alignItems: 'center',
      justifyContent: 'center',
    },
    primary: { backgroundColor: c.accent },
    secondary: { borderWidth: 1, borderColor: c.divider },
    text: { minHeight: minTouchSize },
    dimmed: { opacity: 0.6 },
    label: text.button,
    primaryLabel: { color: c.onAccent },
    secondaryLabel: { color: c.text },
    textLabel: { color: c.accent, fontWeight: '400' },
  });
}
