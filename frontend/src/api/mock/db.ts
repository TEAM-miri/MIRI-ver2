// Fake DB API (database/RPC.md) and fake Supabase tables for "내 단어장" (vocab_lists,
// vocab_entries, page_text_results, source_pages). Lists live in memory until reload.
// Error messages are copied from db_service.py.

import { errorBody, fakeId, networkError, ok, scenarioGroup, wait, type RawResponse } from './core';
import { englishPage, japanesePage, summaries, type RawPage } from './pages-data';

export type MockSaveScenario = 'save-success' | 'save-503' | 'save-fail-once' | 'save-network' | 'save-slow' | 'save-rejected';

let failedOnce = false;

export const save = scenarioGroup<MockSaveScenario>(
  'save',
  'MOCK · 저장 결과',
  [
    { id: 'save-success', label: '성공' },
    // What the real backend answers until the DB migration is applied.
    { id: 'save-503', label: '503 (DB 미적용)' },
    // Fails at the list step once, so "retry" can be checked to continue instead of starting over.
    { id: 'save-fail-once', label: '1회 실패' },
    { id: 'save-network', label: '네트워크' },
    // The AI's check of the meanings takes long, or refuses a word.
    { id: 'save-slow', label: '뜻 확인 느림' },
    { id: 'save-rejected', label: '뜻 확인 거절' },
  ],
  () => {
    failedOnce = false;
  },
);

// settings: how the list was made, as get_vocab_list_settings returns it.
type StoredList = {
  title: string;
  savedAt: string | null;
  pageId: string;
  entries: Record<string, unknown>[];
  settings: Record<string, unknown>;
};
export const lists = new Map<string, StoredList>();
// source_pages and page_text_results, by page id.
type StoredPage = { language: string; ocrText: string; confirmedText: string; textResults: Record<string, unknown>[] };
export const pages = new Map<string, StoredPage>();

// Same default as the DB: "YYYY-MM-DD HH:MM 단어장".
function defaultTitle(): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())} 단어장`;
}

/** The legacy DB endpoints under /api/v1/pages and /api/v1/vocabulary. */
export async function mockDbRequest(path: string, json: string | null, signal: AbortSignal): Promise<RawResponse> {
  await wait(500, signal);

  const scenario = save.get();
  if (scenario === 'save-network') throw networkError();
  if (scenario === 'save-503') return { status: 503, bodyText: errorBody('DB 보안 마이그레이션 적용이 필요합니다.') };

  const body = json === null ? {} : (JSON.parse(json) as Record<string, unknown>);
  const notFound = { status: 404, bodyText: errorBody('요청한 데이터를 찾을 수 없습니다.') };
  let match: RegExpMatchArray | null;

  if (json !== null && path === '/api/v1/pages') {
    const pageId = fakeId();
    // Like the backend, the scan's summary (scan_summary) is stored with the page. Without
    // one, the app asks for a summary with this page_id when the list is reopened (summary.ts).
    const scanSummary = body.scan_summary as Record<string, unknown> | undefined;
    const meta = (scanSummary?.summary_metadata ?? {}) as Record<string, unknown>;
    const points = (scanSummary?.summary_points ?? []) as { text: string }[];
    pages.set(pageId, {
      language: String(body.language ?? 'en'),
      ocrText: String(body.ocr_text ?? ''),
      confirmedText: String(body.confirmed_text ?? ''),
      textResults: scanSummary
        ? [
            {
              task: 'summarize',
              target_language: meta.target_language ?? 'ko',
              translation: null,
              summary: points.map((point) => point.text).join('\n'),
              details: scanSummary,
              status: meta.status,
              created_at: new Date().toISOString(),
            },
          ]
        : [],
    });
    return ok({ page_id: pageId, content_hash: '0'.repeat(64), is_new: true });
  }

  if (json !== null && (match = path.match(/^\/api\/v1\/pages\/([^/]+)\/vocabulary$/))) {
    if (scenario === 'save-fail-once' && !failedOnce) {
      failedOnce = true;
      return { status: 503, bodyText: errorBody('DB 응답 시간이 초과되었거나 연결에 실패했습니다.') };
    }
    if (scenario === 'save-slow') await wait(6000, signal);
    if (scenario === 'save-rejected') {
      return { status: 422, bodyText: errorBody('뜻이 틀리거나 불확실한 항목이 있어 저장을 보류했습니다. 단어장을 다시 생성해 주세요.') };
    }
    const entries = Array.isArray(body.entries) ? (body.entries as Record<string, unknown>[]) : [];
    const listId = fakeId();
    lists.set(listId, {
      title: typeof body.title === 'string' ? body.title : defaultTitle(),
      savedAt: null,
      pageId: match[1],
      entries,
      settings: {
        meaning_language: body.meaning_language,
        level: body.level,
        llm_model: body.llm_model,
        prompt_version: body.prompt_version,
        requested_count: body.requested_count,
      },
    });
    return ok({ list_id: listId, generation_id: fakeId(), entry_count: entries.length, cache_hit: false });
  }

  if (json !== null && (match = path.match(/^\/api\/v1\/vocabulary\/([^/]+)\/save$/))) {
    const list = lists.get(match[1]);
    if (!list) return notFound;
    list.savedAt ??= new Date().toISOString(); // like the DB, keep the first saved_at
    if (typeof body.title === 'string') list.title = body.title;
    return ok({ list_id: match[1], title: list.title, saved_at: list.savedAt });
  }

  if (json === null && (match = path.match(/^\/api\/v1\/vocabulary\/([^/]+)$/))) {
    const list = lists.get(decodeURIComponent(match[1]));
    if (!list) return { status: 404, bodyText: errorBody('요청한 단어장을 찾을 수 없습니다.') };
    return ok({
      id: decodeURIComponent(match[1]),
      title: list.title,
      saved_at: list.savedAt,
      page_id: fakeId(),
      generation_id: fakeId(),
      vocab_entries: toEntryRows(list),
    });
  }

  return notFound;
}

// A vocab_entries row with its word, as Supabase returns it.
function toEntryRow(entry: Record<string, unknown>, index: number, pageText: string) {
  return {
    position: index + 1,
    pos: entry.pos ?? null,
    source_offset: sourceOffset(pageText, String(entry.surface_form), entry.source_offset),
    surface_form: entry.surface_form,
    context_meaning: entry.context_meaning,
    example_sentence: entry.example_sentence,
    in_source: true,
    meaning_check: 'unchecked',
    words: { lemma: entry.lemma, reading: entry.reading ?? null },
  };
}

function toEntryRows(list: StoredList) {
  const text = pages.get(list.pageId)?.confirmedText ?? '';
  return list.entries.map((entry, index) => toEntryRow(entry, index, text));
}

// Like the DB: the sent position if the word really is there, else the first place it's at.
// In characters (code points), like Python counts them.
function sourceOffset(text: string, word: string, sent: unknown): number | null {
  const characters = [...text];
  const length = [...word].length;
  if (typeof sent === 'number' && characters.slice(sent, sent + length).join('') === word) return sent;
  const index = text.indexOf(word);
  return index === -1 ? null : [...text.slice(0, index)].length;
}

// ---------------------------------------------------------------------------
// Supabase tables, used by saved.ts. Rows have the same shape Supabase returns.
// Lists saved during the session show up too. Errors follow the "저장 결과" scenario.
// ---------------------------------------------------------------------------

// A page_text_results row holding a summary, as the backend stores it from a scan.
function summaryRow(status: 'ok' | 'needs_review', points: string[], warnings: string[]): Record<string, unknown> {
  return {
    task: 'summarize',
    target_language: 'ko',
    translation: null,
    summary: points.join('\n'),
    details: {
      summary_points: points.map((text, i) => ({ text, source_ids: [`p${i}`] })),
      summary_warnings: warnings,
    },
    status,
    created_at: new Date().toISOString(),
  };
}

/** How the example lists were made. */
export const seedSettings = {
  meaning_language: 'ko',
  level: 'beginner',
  llm_model: 'mock-model',
  prompt_version: 'mock-1',
  requested_count: 10,
};

// Two saved lists so the screens aren't empty: one plain, one needing review.
let seeded = false;
function seedSavedLists() {
  if (seeded) return;
  seeded = true;
  const seed = (page: RawPage, title: string, savedAt: string, status: 'ok' | 'needs_review', warnings: string[]) => {
    const pageId = fakeId();
    pages.set(pageId, {
      language: page.language,
      ocrText: page.extracted_text,
      confirmedText: page.extracted_text,
      textResults: [summaryRow(status, summaries[page.language], warnings)],
    });
    lists.set(fakeId(), {
      title,
      savedAt,
      pageId,
      entries: page.vocabulary.map((item) => ({
        lemma: item.lemma,
        reading: item.reading ?? null,
        surface_form: item.surface_form,
        context_meaning: item.meaning,
        example_sentence: item.example,
        pos: item.pos,
      })),
      settings: seedSettings,
    });
  };
  seed(englishPage, '등대지기 1장', '2026-10-20T09:30:00Z', 'ok', []);
  seed(japanesePage, '彼女の扉 p.12', '2026-10-21T08:15:00Z', 'needs_review', [
    '일부 세로쓰기 문장의 순서가 불확실해 요약이 정확하지 않을 수 있습니다.',
  ]);
}

// Like Supabase: a failed request is an error, never an empty success.
async function mockTableAccess(signal: AbortSignal) {
  await wait(400, signal);
  if (save.get() === 'save-network') throw networkError();
  if (save.get() === 'save-503') throw new Error('MOCK_DB_UNAVAILABLE');
  seedSavedLists();
}

/** The saved lists themselves, for the study mock (study.ts). */
export function savedLists(): [string, StoredList][] {
  seedSavedLists();
  return [...lists.entries()].filter(([, list]) => list.savedAt);
}

/** vocab_lists rows of saved lists, newest first. */
export async function mockSavedLists(signal: AbortSignal): Promise<unknown> {
  await mockTableAccess(signal);
  return [...lists.entries()]
    .filter(([, list]) => list.savedAt)
    .sort(([, a], [, b]) => (b.savedAt ?? '').localeCompare(a.savedAt ?? ''))
    .map(([id, list]) => ({ id, title: list.title, saved_at: list.savedAt, page_id: list.pageId }));
}

/** The rows for one saved list, or null when it doesn't exist. */
export async function mockSavedList(
  listId: string,
  signal: AbortSignal,
): Promise<{ entries: unknown; textResults: unknown; page: unknown } | null> {
  await mockTableAccess(signal);
  const list = lists.get(listId);
  if (!list) return null;
  const page = pages.get(list.pageId);
  return {
    entries: toEntryRows(list),
    textResults: page ? [...page.textResults] : [], // oldest first, like saved.ts asks
    page: page ? { language: page.language, ocr_text: page.ocrText, confirmed_text: page.confirmedText } : null,
  };
}

/** vocab_entries rows of a list that may not be saved yet (jobs.ts). */
export function mockListRows(listId: string): unknown {
  const list = lists.get(listId);
  return list ? toEntryRows(list) : [];
}

/** get_vocab_list_settings for one saved list, or null when it doesn't exist. */
export function mockListSettings(listId: string): unknown {
  return lists.get(listId)?.settings ?? null;
}

/** Deletes one saved list, like `vocab_lists.delete()`: an unknown id is not an error. */
export async function mockDeleteSavedList(listId: string, signal: AbortSignal): Promise<void> {
  await mockTableAccess(signal);
  lists.delete(listId);
}
