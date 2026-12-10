// Keeps one request ID per user action, so retries and double taps reach the server with the
// same ID and the server can drop the duplicates (spec §5.3). No Expo dependencies.
//
// Screens keep one in a ref: `const attempt = useRef(createAttempt(newRequestId)).current`.
// - attempt.id()   the action's ID: made on first use, then the same until done()
// - attempt.done() the server confirmed it, or the user changed what they're sending:
//                  the next action gets a new ID

export type Attempt = { id: () => string; done: () => void };

export function createAttempt(makeId: () => string): Attempt {
  let current: string | undefined;
  return {
    id: () => (current ??= makeId()),
    done: () => {
      current = undefined;
    },
  };
}
