// Makes a button that leaves the screen work once, so a quick second tap can't open the next
// screen twice (and, for "시작", upload the photo twice). Unlocks when the screen is shown again.
// Taps right after the screen appears are ignored too: the second half of a double tap on the
// screen before would land on whatever button is in the same place here.

import { useFocusEffect } from 'expo-router';
import { useCallback, useRef } from 'react';

const IGNORE_AFTER_OPENING_MS = 400;

/** The action returns (or resolves to) false when the user stays on the screen. */
export function useTapLock(): (action: () => void | false | Promise<void | false>) => Promise<void> {
  const locked = useRef(false);
  const shownAt = useRef(0);
  useFocusEffect(
    useCallback(() => {
      locked.current = false;
      shownAt.current = Date.now();
    }, []),
  );
  return useCallback(async (action) => {
    if (locked.current || Date.now() - shownAt.current < IGNORE_AFTER_OPENING_MS) return;
    locked.current = true;
    if ((await action()) === false) locked.current = false;
  }, []);
}
