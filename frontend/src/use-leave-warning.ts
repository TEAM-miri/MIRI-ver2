// Registers what this screen would lose if the user went Home now (leave-warnings.ts).

import { useEffect } from 'react';

import { leaveWarnings } from '@/leave-warnings';

/** null = nothing would be lost. */
export function useLeaveWarning(message: string | null): void {
  useEffect(() => (message === null ? undefined : leaveWarnings.add(message)), [message]);
}
