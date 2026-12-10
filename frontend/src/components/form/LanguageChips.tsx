// 한국어 / English / 日本語 as a row of chips, one selected. Each name is written in its own
// language, so it can be found whatever the app is set to.

import { Pressable, StyleSheet, Text, View } from 'react-native';

import type { Language } from '@/api/response-data';
import { LANGUAGES } from '@/constants';
import { minTouchSize, radius, spacing, text, useColors, type Palette } from '@/theme';

type Props = {
  value: Language | string; // may match none (an invalid value from the server)
  onChange: (language: Language) => void;
  accessibilityLabel: string;
  align?: 'start' | 'end';
};

export function LanguageChips({ value, onChange, accessibilityLabel, align = 'start' }: Props) {
  const styles = createStyles(useColors());
  return (
    <View
      style={[styles.row, align === 'end' && styles.end]}
      accessibilityRole="radiogroup"
      accessibilityLabel={accessibilityLabel}>
      {LANGUAGES.map((option) => {
        const isSelected = option.code === value;
        return (
          <Pressable
            key={option.code}
            accessibilityRole="radio"
            aria-checked={isSelected}
            onPress={() => onChange(option.code)}
            style={[styles.chip, isSelected && styles.chipSelected]}>
            <Text style={[styles.chipText, isSelected && styles.chipTextSelected]}>{option.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

function createStyles(c: Palette) {
  return StyleSheet.create({
    row: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs },
    end: { justifyContent: 'flex-end' },
    chip: {
      minHeight: minTouchSize,
      minWidth: minTouchSize,
      paddingHorizontal: spacing.sm,
      justifyContent: 'center',
      alignItems: 'center',
      borderRadius: radius.sm,
      borderWidth: 1,
      borderColor: c.divider,
    },
    chipSelected: { backgroundColor: c.accentSoft, borderColor: c.accent },
    chipText: { ...text.caption, color: c.text },
    chipTextSelected: { color: c.accent },
  });
}
