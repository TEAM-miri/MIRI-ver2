// Fake page_chunks: the paragraphs of pages that are prepared for questions.

export type MockChunk = { id: number; chunk_index: number; content: string; embed_model: string };

export const chunks = new Map<string, MockChunk[]>(); // by page ID

let nextId = 101;

/**
 * Cuts a page into paragraphs and stores them. One paragraph per line, finer than the real
 * AI (which cuts at blank lines), so pages have several to tell apart.
 */
export function indexText(pageId: string, text: string): MockChunk[] {
  const made = text
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line, chunk_index) => ({ id: nextId++, chunk_index, content: line.trim(), embed_model: 'qwen3-embedding:0.6b' }));
  chunks.set(pageId, made);
  return made;
}
