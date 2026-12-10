// − value + for a whole number between min and max (e.g. the word count).
// A value outside the range (e.g. an invalid one from the server) comes back into range with
// one tap, instead of one step at a time.

import { Pressable, StyleSheet, Text, View } from 'react-native';

import { minTouchSize, radius, text, useColors, type Palette } from '@/theme';

type Props = {
  value: number;
  min: number;
  max: number;
  onChange: (value: number) => void;
  format: (value: number) => string;
  decreaseLabel: string;
  increaseLabel: string;
};

export function Stepper({ value, min, max, onChange, format, decreaseLabel, increaseLabel }: Props) {
  const styles = createStyles(useColors());
  const clamp = (n: number) => Math.min(max, Math.max(min, n));
  return (
    <View style={styles.stepper}>
      <StepperButton symbol="−" label={decreaseLabel} disabled={value <= min} onPress={() => onChange(clamp(value - 1))} />
      <Text style={styles.value}>{format(value)}</Text>
      <StepperButton symbol="+" label={increaseLabel} disabled={value >= max} onPress={() => onChange(clamp(value + 1))} />
    </View>
  );
}

function StepperButton(props: { symbol: string; label: string; disabled: boolean; onPress: () => void }) {
  const styles = createStyles(useColors());
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label}
      aria-disabled={props.disabled}
      disabled={props.disabled}
      onPress={props.onPress}
      style={({ pressed }) => [styles.button, (pressed || props.disabled) && styles.dimmed]}>
      <Text style={styles.symbol}>{props.symbol}</Text>
    </Pressable>
  );
}

function createStyles(c: Palette) {
  return StyleSheet.create({
    stepper: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
    button: {
      width: minTouchSize,
      height: minTouchSize,
      borderRadius: radius.pill,
      borderWidth: 1,
      borderColor: c.divider,
      alignItems: 'center',
      justifyContent: 'center',
    },
    symbol: { ...text.stepperValue, color: c.accent },
    value: { ...text.stepperValue, color: c.text },
    dimmed: { opacity: 0.35 },
  });
}
