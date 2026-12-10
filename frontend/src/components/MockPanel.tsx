// Developer tool, only shown in mock mode: choose what the fake server answers.
// One row per scenario group (src/api/mock MOCK_GROUPS). Collapsed by default, because the
// v1 features add many rows. Not translated on purpose: users never see it.

import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { MOCK_GROUPS, type MockGroup } from '@/api/mock';
import { minTouchSize, radius, spacing, text, useColors, type Palette } from '@/theme';

export function MockPanel() {
  const styles = createStyles(useColors());
  const [open, setOpen] = useState(false);

  return (
    <View style={styles.panel}>
      <Pressable
        accessibilityRole="button"
        aria-expanded={open}
        onPress={() => setOpen(!open)}
        style={styles.toggle}>
        <Text style={styles.toggleText}>MOCK · 시나리오 {open ? '▲' : '▼'}</Text>
      </Pressable>
      {open ? MOCK_GROUPS.map((group) => <MockRow key={group.id} group={group} />) : null}
    </View>
  );
}

function MockRow({ group }: { group: MockGroup }) {
  const styles = createStyles(useColors());
  const [selected, setSelected] = useState(group.get());

  return (
    <View style={styles.row}>
      <Text style={styles.label}>{group.label}</Text>
      <View style={styles.chips}>
        {group.scenarios.map((scenario) => {
          const isSelected = scenario.id === selected;
          return (
            <Pressable
              key={scenario.id}
              accessibilityRole="button"
              aria-selected={isSelected}
              onPress={() => {
                group.set(scenario.id);
                setSelected(scenario.id);
              }}
              style={[styles.chip, isSelected && styles.chipSelected]}>
              <Text style={[styles.chipText, isSelected && styles.chipTextSelected]}>{scenario.label}</Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

function createStyles(c: Palette) {
  return StyleSheet.create({
    panel: { gap: spacing.md, paddingBottom: spacing.md },
    toggle: { minHeight: minTouchSize, justifyContent: 'center' },
    toggleText: { ...text.tag, color: c.textSecondary },
    row: { gap: spacing.sm },
    label: { ...text.tag, color: c.textSecondary },
    chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs },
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
