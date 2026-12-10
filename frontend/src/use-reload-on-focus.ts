// Loads again when the user comes back to a screen. The first time it's shown doesn't count:
// useResource already loads then.

import { useFocusEffect } from 'expo-router';
import { useCallback, useRef } from 'react';

/** `reload` must be stable (useResource's is; combine several with useCallback). */
export function useReloadOnFocus(reload: () => void): void {
  const first = useRef(true);
  useFocusEffect(
    useCallback(() => {
      if (!first.current) reload();
      first.current = false;
    }, [reload]),
  );
}
