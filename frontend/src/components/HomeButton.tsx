// The Home button at the top right of every screen that has a back button (see _layout.tsx).
// Closes all screens above Home; asks first when that would lose something.

import { router } from 'expo-router';
import { SymbolView } from 'expo-symbols';
import { useRef } from 'react';
import { Platform, Pressable, StyleSheet } from 'react-native';

import { confirmAsync } from '@/confirm';
import { useStrings } from '@/language';
import { leaveWarnings } from '@/leave-warnings';
import { minTouchSize, spacing, useColors } from '@/theme';

// iOS puts the button in its own round container, which needs a smaller content.
const SIZE = Platform.OS === 'ios' ? 36 : minTouchSize;

export function HomeButton() {
  const strings = useStrings();
  const colors = useColors();
  // A second tap does nothing while the question is open or the screen is closing.
  const busy = useRef(false);

  async function goHome() {
    if (busy.current) return;
    busy.current = true;
    const warning = leaveWarnings.current();
    if (warning !== undefined) {
      const sure = await confirmAsync(strings.goHome.title, warning, strings.goHome.confirm, strings.goHome.cancel);
      if (!sure) {
        busy.current = false;
        return;
      }
    }
    // Opened directly at this screen (e.g. a web address): there is no Home underneath.
    if (router.canDismiss()) router.dismissAll();
    else router.replace('/');
  }

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={strings.goHome.label}
      onPress={goHome}
      hitSlop={spacing.xs}
      style={({ pressed }) => [styles.button, pressed && styles.pressed]}>
      <SymbolView name={{ ios: 'house', android: 'home', web: 'home' }} size={22} tintColor={colors.text} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: { width: SIZE, height: SIZE, alignItems: 'center', justifyContent: 'center' },
  pressed: { opacity: 0.6 },
});
