// Finding a word in its page's text, and cutting the text into paragraphs to show (FE-03).
// The page itself is always identified by its ID; this only decides what to highlight on it.
// No Expo dependencies, so Node tests can run it.

export type TextRange = { start: number; end: number };

/** What is known about a word's place on its page. */
export type WordPlace = {
  // Where the word starts (AI `source_offset`), counted in characters (code points).
  offset?: number;
  surfaceForm?: string;
  // The sentence copied from the page.
  sentence?: string;
};

/** Python counts code points, JavaScript UTF-16 units: they differ after e.g. an emoji or 𠮷. */
export function toUtf16Offset(text: string, codePoints: number): number | undefined {
  if (!Number.isInteger(codePoints) || codePoints < 0) return undefined;
  let index = 0;
  for (let i = 0; i < codePoints; i++) {
    const code = text.codePointAt(index);
    if (code === undefined) return undefined; // past the end
    index += code > 0xffff ? 2 : 1;
  }
  return index;
}

/**
 * Where to highlight, or undefined when it can't be told for sure:
 * 1. the word at the position the server sent, only if the text really has it there
 * 2. else the word's sentence, only if the page has it exactly once
 */
export function findWord(text: string, place: WordPlace): TextRange | undefined {
  const { offset, surfaceForm, sentence } = place;
  if (offset !== undefined && surfaceForm) {
    const start = toUtf16Offset(text, offset);
    if (start !== undefined && text.startsWith(surfaceForm, start)) return { start, end: start + surfaceForm.length };
  }
  if (sentence) {
    const start = text.indexOf(sentence);
    if (start !== -1 && text.indexOf(sentence, start + 1) === -1) return { start, end: start + sentence.length };
  }
  return undefined;
}

/** A paragraph stored for questions (page_chunks). */
export type Chunk = { id: string; index: number; content: string; model: string };

export function toChunks(rows: unknown): Chunk[] | undefined {
  if (!Array.isArray(rows)) return undefined;
  const list: Chunk[] = [];
  for (const row of rows) {
    if (!isObject(row) || (typeof row.id !== 'number' && typeof row.id !== 'string')) return undefined;
    if (typeof row.chunk_index !== 'number' || typeof row.content !== 'string' || row.content === '') return undefined;
    list.push({ id: String(row.id), index: row.chunk_index, content: row.content, model: String(row.embed_model) });
  }
  return list;
}

/**
 * Where the paragraph with this ID is. The paragraphs were cut from the text in order without
 * changing it, so each one is looked for after the one before: two paragraphs with the same
 * words are never mixed up. undefined when the ID isn't there or the text doesn't fit.
 */
export function findParagraph(text: string, chunks: readonly Chunk[], paragraphId: string): TextRange | undefined {
  const target = chunks.find((chunk) => chunk.id === paragraphId);
  if (!target) return undefined;
  // One page can be prepared by several models, each with its own full set.
  const set = chunks.filter((chunk) => chunk.model === target.model).sort((a, b) => a.index - b.index);
  let from = 0;
  for (const chunk of set) {
    const start = text.indexOf(chunk.content, from);
    if (start === -1) return undefined;
    from = start + chunk.content.length;
    if (chunk.id === paragraphId) return { start, end: from };
  }
  return undefined;
}

export type Paragraph = { before: string; highlight: string; after: string };

/** The text's non-empty lines, each with the part of the range inside it. */
export function toParagraphs(text: string, range?: TextRange): Paragraph[] {
  const paragraphs: Paragraph[] = [];
  let start = 0;
  for (const line of text.split('\n')) {
    const end = start + line.length;
    if (line.trim() !== '') {
      const from = range ? Math.min(Math.max(range.start, start), end) : end;
      const to = range ? Math.min(Math.max(range.end, from), end) : end;
      paragraphs.push({
        before: text.slice(start, from),
        highlight: text.slice(from, to),
        after: text.slice(to, end),
      });
    }
    start = end + 1; // the line break
  }
  return paragraphs;
}

// ---------------------------------------------------------------------------
// A stored page (source_pages)
// ---------------------------------------------------------------------------

export type SourcePage = {
  pageId: string;
  // undefined = a page without a book (saved before books).
  bookId?: string;
  bookTitle?: string;
  pageNumber?: number;
  text: string;
  // False when the text was changed later: this is an older version.
  isLatest: boolean;
};

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * @param row     source_pages: id, book_id, page_number, confirmed_text
 * @param latest  rows of the newest version of the same page (id), or null without a book
 * @param book    books: title, or null
 */
export function toSourcePage(row: unknown, latest: unknown, book: unknown): SourcePage | undefined {
  if (!isObject(row) || typeof row.id !== 'string' || typeof row.confirmed_text !== 'string') return undefined;
  if (row.confirmed_text.trim() === '') return undefined;
  const page = { pageId: row.id, text: row.confirmed_text };
  if (typeof row.book_id !== 'string') return { ...page, isLatest: true };
  if (typeof row.page_number !== 'number') return undefined;
  const newest: unknown = Array.isArray(latest) ? latest[0] : undefined;
  if (!isObject(newest) || typeof newest.id !== 'string') return undefined;
  return {
    ...page,
    bookId: row.book_id,
    pageNumber: row.page_number,
    isLatest: newest.id === row.id,
    ...(isObject(book) && typeof book.title === 'string' ? { bookTitle: book.title } : {}),
  };
}
