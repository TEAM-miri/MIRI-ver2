// A segmented control: a few options side by side, one selected (e.g. the level).
// `value` may match no option (e.g. an invalid value from the server): then none is selected.

import { Pressable, StyleSheet, Text, View } from 'react-native';

import { hairline, minTouchSize, radius, text, useColors, type Palette } from '@/theme';

type Props<T extends string> = {
  options: readonly T[];
  value: T | string;
  labelOf: (option: T) => string;
  onChange: (option: T) => void;
  accessibilityLabel?: string;
};

export function Segmented<T extends string>({ options, value, labelOf, onChange, accessibilityLabel }: Props<T>) {
  const styles = createStyles(useColors());
  return (
    <View style={styles.segments} accessibilityRole="radiogroup" accessibilityLabel={accessibilityLabel}>
      {options.map((option, index) => {
        const isSelected = option === value;
        return (
          <Pressable
            key={option}
            accessibilityRole="radio"
            aria-checked={isSelected}
            onPress={() => onChange(option)}
            style={[styles.segment, index > 0 && styles.segmentDivider, isSelected && styles.segmentSelected]}>
            <Text style={[styles.segmentText, isSelected && styles.segmentTextSelected]}>{labelOf(option)}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

function createStyles(c: Palette) {
  return StyleSheet.create({
    segments: {
      flexDirection: 'row',
      borderWidth: 1,
      borderColor: c.divider,
      borderRadius: radius.sm,
      overflow: 'hidden', // clip the selected segment's background to the rounded corners
    },
    segment: { flex: 1, minHeight: minTouchSize, alignItems: 'center', justifyContent: 'center' },
    segmentDivider: { borderLeftWidth: hairline, borderLeftColor: c.divider },
    segmentSelected: { backgroundColor: c.accent },
    segmentText: { ...text.body, color: c.text },
    segmentTextSelected: { color: c.onAccent, fontWeight: '600' },
  });
}
