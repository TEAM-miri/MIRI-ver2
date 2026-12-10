// A yes/no question before something that can't be undone.

import { Alert, Platform } from 'react-native';

/**
 * Resolves true only when the user picks `confirmLabel`. On phones this is a native alert;
 * React Native's Alert shows no buttons on the web, so the browser's confirm box is used there.
 */
export function confirmAsync(title: string, message: string, confirmLabel: string, cancelLabel: string): Promise<boolean> {
  if (Platform.OS === 'web') {
    const browserConfirm = (globalThis as { confirm?: (text: string) => boolean }).confirm;
    return Promise.resolve(browserConfirm ? browserConfirm(`${title}\n\n${message}`) : false);
  }
  return new Promise((resolve) => {
    Alert.alert(
      title,
      message,
      [
        { text: cancelLabel, style: 'cancel', onPress: () => resolve(false) },
        { text: confirmLabel, style: 'destructive', onPress: () => resolve(true) },
      ],
      // Android: tapping outside the alert closes it, which counts as "no".
      { cancelable: true, onDismiss: () => resolve(false) },
    );
  });
}
