// What would be lost by closing every screen at once (the Home button in the header). A screen
// with something to lose registers a message; the Home button asks before leaving.
// No Expo dependencies, so Node tests can run it.

export type LeaveWarnings = {
  /** Returns the function that takes the message back. */
  add: (message: string) => () => void;
  /** The message of the screen on top, or undefined when nothing would be lost. */
  current: () => string | undefined;
};

export function createLeaveWarnings(): LeaveWarnings {
  // In the order they were added: the last one belongs to the screen on top.
  let list: { message: string }[] = [];
  return {
    add: (message) => {
      const entry = { message };
      list = [...list, entry];
      return () => {
        list = list.filter((item) => item !== entry);
      };
    },
    current: () => list.at(-1)?.message,
  };
}

/** The app's one list. */
export const leaveWarnings = createLeaveWarnings();
