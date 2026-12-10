// Fake POST /api/v1/books/{id}/pages/{page_id}/index, and POST and GET /questions (FE-04).
// Answers and messages follow book_routes.py, rag_service.py and qa_history.py. The answer text
// only says which paragraphs it is based on: no AI is involved. The history is kept in the
// phone's storage, so it's still there after an app restart.

import AsyncStorage from '@react-native-async-storage/async-storage';

import { latestPages } from './books';
import { chunks, indexText } from './chunks';
import { errorBody, networkError, never, ok, scenarioGroup, wait, type MockRoute, type RawResponse } from './core';

export type MockQaScenario =
  | 'qa-ok'
  | 'qa-slow'
  | 'qa-no-evidence'
  | 'qa-pending'
  | 'qa-changed'
  | 'qa-busy'
  | 'qa-ai-error'
  | 'qa-network'
  | 'qa-timeout'
  | 'qa-no-sources'
  | 'qa-other-book'
  | 'qa-not-kept'
  | 'qa-history-fail'
  | 'qa-history-odd'
  | 'qa-expired';

export const qa = scenarioGroup<MockQaScenario>('qa', 'MOCK · 질문', [
  { id: 'qa-ok', label: '성공' },
  { id: 'qa-slow', label: '느림' },
  { id: 'qa-no-evidence', label: '근거 없음' },
  { id: 'qa-pending', label: '준비 중' },
  // A page's text changed while answering.
  { id: 'qa-changed', label: '본문 변경' },
  { id: 'qa-busy', label: '대기열 가득' },
  { id: 'qa-ai-error', label: 'AI 오류' },
  // Answered and kept, but the answer never arrives.
  { id: 'qa-network', label: '응답 유실' },
  { id: 'qa-timeout', label: '타임아웃' },
  // Broken answers the app must not show.
  { id: 'qa-no-sources', label: '출처 없는 답' },
  { id: 'qa-other-book', label: '다른 책 출처' },
  // Answered, but the answer couldn't be added to the history.
  { id: 'qa-not-kept', label: '이력 저장 실패' },
  { id: 'qa-history-fail', label: '이력 실패' },
  // Some entries of the history are broken.
  { id: 'qa-history-odd', label: '이상한 이력' },
  { id: 'qa-expired', label: '세션 만료' },
]);

export type MockIndexScenario = 'index-ok' | 'index-slow' | 'index-busy-once' | 'index-busy' | 'index-too-long' | 'index-off';

let busyOnce = false;
export const index = scenarioGroup<MockIndexScenario>(
  'index',
  'MOCK · 질문 준비',
  [
    { id: 'index-ok', label: '성공' },
    { id: 'index-slow', label: '느림' },
    { id: 'index-busy-once', label: '1회 혼잡' },
    { id: 'index-busy', label: '계속 혼잡' },
    { id: 'index-too-long', label: '문단 초과' },
    { id: 'index-off', label: '네트워크' },
  ],
  () => {
    busyOnce = false;
  },
);

const status = (code: number, detail: string): RawResponse => ({ status: code, bodyText: errorBody(detail) });
const notFound = status(404, '요청한 데이터를 찾을 수 없습니다.');

// qa_logs and qa_log_sources.
type LogSource = { paragraph_id: number; page_id: string; page_number: number; version: number };
type Log = { qa_id: string; request_id: string; book_id: string; question: string; answer: string; created_at: string; sources: LogSource[] };

let logs: Log[] = []; // newest first
const STORAGE_KEY = 'miri.mock.qaLogs';
let loaded: Promise<void> | undefined;

function load(): Promise<void> {
  loaded ??= (async () => {
    try {
      const raw = await AsyncStorage.getItem(STORAGE_KEY);
      if (raw) logs = JSON.parse(raw) as Log[];
    } catch {
      // Starts empty.
    }
  })();
  return loaded;
}

async function keep(log: Log) {
  logs = [log, ...logs];
  try {
    await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(logs.slice(0, 100)));
  } catch {
    // Only lives until reload.
  }
}

// A stored paragraph as it is now, or undefined when it was deleted.
function paragraphOf(source: LogSource) {
  return chunks.get(source.page_id)?.find((chunk) => chunk.id === source.paragraph_id);
}

// A log as get_qa_logs returns it: without the content of deleted paragraphs.
function toLogRow(log: Log) {
  const latest = latestPages(log.book_id) ?? [];
  const sources = log.sources.map((source, i) => {
    const paragraph = paragraphOf(source);
    return {
      ...source,
      rank: i + 1,
      paragraph_id: paragraph ? paragraph.id : null,
      content: paragraph ? paragraph.content : null,
      similarity: 0.8,
      is_latest: latest.some((page) => page.pageId === source.page_id),
    };
  });
  return { qa_id: log.qa_id, question: log.question, answer: log.answer, llm_model: 'mock-model', created_at: log.created_at, sources };
}

export const qaRoutes: MockRoute[] = [
  {
    method: 'POST',
    pattern: /^\/api\/v1\/books\/([^/]+)\/pages\/([^/]+)\/index$/,
    handle: async ({ match, signal }) => {
      const [, bookId, pageId] = match;
      console.info(`[mock] index request ${pageId}`);
      await wait(index.get() === 'index-slow' ? 4000 : 1200, signal);
      if (index.get() === 'index-off') throw networkError();
      if (index.get() === 'index-busy') return status(503, 'AI 대기열이 가득 찼습니다. 잠시 후 다시 시도해 주세요.');
      if (index.get() === 'index-busy-once' && !busyOnce) {
        busyOnce = true;
        return status(429, '분석 요청이 너무 많습니다. 잠시 후 다시 시도해 주세요.');
      }
      if (index.get() === 'index-too-long') return status(422, '문단은 1~500개, 문단당 4,000자 이하여야 합니다. 문단 분할 규칙 확인이 필요합니다.');
      const page = latestPages(bookId)?.find((item) => item.pageId === pageId);
      if (!page) return status(409, '선택한 책의 최신 페이지로 다시 요청해 주세요.');
      const isNew = !chunks.has(pageId);
      const saved = chunks.get(pageId) ?? indexText(pageId, page.text);
      console.info(`[mock] indexed page ${page.pageNumber} version ${page.version} new ${isNew}`);
      return ok({ page_id: pageId, indexed: true, is_new: isNew, saved_count: saved.length });
    },
  },
  {
    method: 'POST',
    pattern: /^\/api\/v1\/books\/([^/]+)\/questions$/,
    handle: async ({ match, body, signal }) => {
      const bookId = match[1];
      console.info(`[mock] question ${String(body.question)}`);
      // The backend refuses fields it doesn't know.
      if (Object.keys(body).some((key) => key !== 'question' && key !== 'meaning_language' && key !== 'request_id')) {
        return { status: 422, bodyText: errorBody([{ type: 'extra_forbidden', loc: ['body'], msg: 'Extra inputs are not permitted' }]) };
      }
      const scenario = qa.get();
      if (scenario === 'qa-timeout') await never(signal);
      await wait(scenario === 'qa-slow' ? 4500 : 2000, signal);
      switch (scenario) {
        case 'qa-changed':
          return status(409, '답변 생성 중 원문이 변경되었습니다. 다시 질문해 주세요.');
        case 'qa-busy':
          return status(503, 'AI 대기열이 가득 찼습니다. 잠시 후 다시 시도해 주세요.');
        case 'qa-ai-error':
          return status(502, 'RAG 처리 결과 또는 출처 형식이 올바르지 않습니다.');
        case 'qa-expired':
          return status(401, '로그인이 필요하거나 토큰이 만료되었습니다.');
      }
      const pages = latestPages(bookId);
      if (!pages) return notFound;
      await load();
      const requestId = String(body.request_id);
      const question = String(body.question);
      // The same request again: the answer that was made before.
      const known = logs.find((log) => log.request_id === requestId);
      if (known) {
        console.info(`[mock] answer again ${requestId}`);
        if (known.book_id !== bookId || known.question !== question) return status(409, 'QA_CONFLICT');
        const sources = known.sources.map((source) => ({ source, chunk: paragraphOf(source) }));
        if (sources.some(({ chunk }) => !chunk)) return status(409, '이전 답변의 원문이 삭제되었습니다. 질문 이력에서 확인해 주세요.');
        return ok({
          book_id: bookId,
          answer: known.answer,
          sources: sources.map(({ source, chunk }) => ({
            ...source,
            book_id: bookId,
            paragraph_id: String(source.paragraph_id),
            chunk_index: chunk?.chunk_index,
            content: chunk?.content,
            is_latest: pages.some((page) => page.pageId === source.page_id),
          })),
          request_id: requestId,
          metadata: { status: 'ok', model: 'mock-model', history_replay: true, pending_pages: [] },
          history: { saved: true, qa_id: known.qa_id, is_new: false },
        });
      }
      const ready = pages.filter((page) => chunks.has(page.pageId));
      const pending = pages.filter((page) => !chunks.has(page.pageId)).map((page) => page.pageNumber);
      let history: object = { saved: false, reason: 'no_answer' };
      const reply = (state: string, answer: string | null, sources: unknown[]) =>
        ok({
          book_id: bookId,
          answer,
          sources,
          request_id: requestId,
          metadata: { status: state, pending_pages: pending },
          history,
        });
      if (scenario === 'qa-pending' || ready.length === 0) return reply('index_pending', null, []);
      if (scenario === 'qa-no-evidence') return reply('no_evidence', null, []);

      // Two sources at most: the second paragraph of the first page, the last of the last page.
      const picked = [...new Set([ready[0], ready[ready.length - 1]])].map((page, i) => {
        const list = chunks.get(page.pageId) ?? [];
        const chunk = list[i === 0 ? Math.min(1, list.length - 1) : list.length - 1];
        return {
          book_id: scenario === 'qa-other-book' ? 'another-book' : bookId,
          paragraph_id: String(chunk.id),
          page_id: page.pageId,
          page_number: page.pageNumber,
          version: page.version,
          chunk_index: chunk.chunk_index,
          content: chunk.content,
        };
      });
      const answer = `모의 답변이에요. 근거: ${picked.map((s) => `${s.page_number}쪽 ${s.chunk_index + 1}번째 문단`).join(', ')}.`;
      if (scenario === 'qa-no-sources' || scenario === 'qa-other-book') return reply('ok', answer, scenario === 'qa-no-sources' ? [] : picked);
      if (scenario === 'qa-not-kept') {
        history = { saved: false, reason: 'history_unavailable' };
        return reply('ok', answer, picked);
      }
      const log: Log = {
        qa_id: `qa-${requestId}`,
        request_id: requestId,
        book_id: bookId,
        question,
        answer,
        created_at: new Date().toISOString(),
        sources: picked.map(({ paragraph_id, page_id, page_number, version }) => ({ paragraph_id: Number(paragraph_id), page_id, page_number, version })),
      };
      await keep(log);
      console.info(`[mock] answer kept ${requestId}`);
      if (scenario === 'qa-network') throw networkError();
      history = { saved: true, qa_id: log.qa_id, is_new: true };
      return reply('ok', answer, picked);
    },
  },
  {
    method: 'GET',
    pattern: /^\/api\/v1\/books\/([^/]+)\/questions$/,
    handle: async ({ match, path, signal }) => {
      await wait(400, signal);
      await load();
      if (qa.get() === 'qa-history-fail') return status(503, 'DB 응답 시간이 초과되었거나 연결에 실패했습니다.');
      if (qa.get() === 'qa-expired') return status(401, '로그인이 필요하거나 토큰이 만료되었습니다.');
      // Deleting a book deletes its history.
      if (!latestPages(match[1])) return notFound;
      const limit = Number(path.match(/[?&]limit=(\d+)/)?.[1] ?? 20);
      const rows = logs.filter((log) => log.book_id === match[1]).slice(0, limit).map(toLogRow);
      const odd = qa.get() === 'qa-history-odd' ? [{ qa_id: 'odd-1', question: '출처 없음', answer: '답', created_at: '2026-11-25T00:00:00Z', sources: [] }, { qa_id: null }] : [];
      return ok({ logs: [...odd, ...rows], next_before: null });
    },
  },
];
