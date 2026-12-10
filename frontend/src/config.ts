// Values from `.env`, in one place. Expo only exposes variables that start with EXPO_PUBLIC_.
// Restart `npx expo start` after changing them.

/** Backend address, without a trailing "/". */
export const API_URL = (process.env.EXPO_PUBLIC_API_URL ?? '').replace(/\/+$/, '');

/** true = fake server answers (src/api/mock), no backend needed. */
export const USE_MOCK = process.env.EXPO_PUBLIC_USE_MOCK === 'true';

// Read once: Expo replaces each `process.env.EXPO_PUBLIC_...` with its value when building.
const V1 = process.env.EXPO_PUBLIC_API_V1;

/**
 * true = the v1 features (books, Q&A, recommendations, quiz) are on and use the backend.
 * Books need the backend's v2 branch and its DB migration (20261122124029_books_rag.sql).
 * false = the scan → results → save flow without books, and no v1 entries.
 * Not set: on in mock mode, off otherwise.
 */
export const API_V1 = V1 === 'true' || (V1 !== 'false' && USE_MOCK);

// Features that are new on the backend, or not there yet. Mock mode has them all. With a real
// server each stays off until it's been tested with it, so each has its own switch; all of them
// also need v1.
const ready = (value: string | undefined) => API_V1 && (USE_MOCK || value === 'true');

/** Quiz and past quizzes (FE-06). Opened from the study screen. */
export const QUIZ_READY = ready(process.env.EXPO_PUBLIC_QUIZ);
/** Analysis as a job on the server: it goes on when the user leaves the screen (FE-02). */
export const JOBS_READY = ready(process.env.EXPO_PUBLIC_JOBS) && process.env.EXPO_PUBLIC_JOBS !== 'false';
/** The study screen: recommendations and today's reviews (FE-05). */
export const LEARNING_READY = ready(process.env.EXPO_PUBLIC_LEARNING);
/** New words and summary from a page's corrected text (FE-02). */
export const REANALYZE_READY = ready(process.env.EXPO_PUBLIC_REANALYZE);
