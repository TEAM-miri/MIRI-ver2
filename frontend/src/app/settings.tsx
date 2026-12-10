// Scan settings (optional step before one scan): the level and how many words to get.
// Starts from the saved learning settings (FE-01), or from the values picked for the last
// scan in this session, so "change level and try again" is quick. Skipping uses the saved ones.

import { router } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Button } from '@/components/Button';
import { Segmented } from '@/components/form/Segmented';
import { Stepper } from '@/components/form/Stepper';
import { LEVELS, MAX_WORD_COUNT, MIN_WORD_COUNT, type Level } from '@/constants';
import { useStrings } from '@/language';
import { useScan } from '@/scan-context';
import { useLearningSettings } from '@/settings-context';
import { screenPadding, spacing, text, useColors, type Palette } from '@/theme';
import { useTapLock } from '@/use-tap-lock';

export default function SettingsScreen() {
  const strings = useStrings();
  const styles = createStyles(useColors());
  const scan = useScan();
  const saved = useLearningSettings().usable;
  const once = useTapLock(); // a double tap must not start two analyses
  const [level, setLevel] = useState<Level>(scan.settingsChosen ? scan.level : saved.level);
  const [wordCount, setWordCount] = useState(scan.settingsChosen ? scan.wordCount : saved.targetWordCount);

  function start(chosenLevel: Level, chosenCount: number) {
    once(() => {
      scan.setSettings(chosenLevel, chosenCount);
      router.push('/analyzing');
    });
  }

  return (
    <SafeAreaView style={styles.screen} edges={['bottom']}>
      <View style={styles.content}>
        <Text style={styles.label}>{strings.settings.levelLabel}</Text>
        {/* The value sent is beginner/intermediate/advanced; the label is its name on screen. */}
        <Segmented
          options={LEVELS}
          value={level}
          labelOf={(option) => strings.levels[option]}
          onChange={setLevel}
          accessibilityLabel={strings.settings.levelLabel}
        />

        <Text style={styles.label}>{strings.settings.wordCountLabel}</Text>
        <Stepper
          value={wordCount}
          min={MIN_WORD_COUNT}
          max={MAX_WORD_COUNT}
          onChange={setWordCount}
          format={strings.settings.wordCountValue}
          decreaseLabel={strings.settings.decrease}
          increaseLabel={strings.settings.increase}
        />
        <Text style={styles.hint}>{strings.settings.wordCountRange(MIN_WORD_COUNT, MAX_WORD_COUNT)}</Text>
      </View>

      <View style={styles.actions}>
        <Button label={strings.settings.start} onPress={() => start(level, wordCount)} />
        {/* Skipping ignores the choices above and uses the saved learning settings. */}
        <Button label={strings.settings.skip} onPress={() => start(saved.level, saved.targetWordCount)} variant="text" />
        <Text style={[styles.hint, styles.centered]}>
          {strings.settings.skipHint(strings.levels[saved.level], saved.targetWordCount)}
        </Text>
      </View>
    </SafeAreaView>
  );
}

function createStyles(c: Palette) {
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: c.background, paddingHorizontal: screenPadding },
    content: { flex: 1, paddingTop: spacing.lg },
    label: { ...text.sectionLabel, color: c.textSecondary, marginBottom: spacing.sm, marginTop: spacing.lg },
    hint: { ...text.caption, color: c.textSecondary, marginTop: spacing.sm },
    centered: { textAlign: 'center', marginTop: 0 },
    actions: { gap: spacing.xs, paddingBottom: spacing.md },
  });
}
