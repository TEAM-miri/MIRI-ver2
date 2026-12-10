// Cache keys (cache.ts) for books. invalidate('books:') drops all of them.
// In their own file so services that use each other's keys don't import each other.

export const BOOKS_KEY = 'books:list';
export const pagesKey = (bookId: string) => `books:pages:${bookId}`;
export const pageKey = (pageId: string) => `books:page:${pageId}`;
export const paragraphsKey = (pageId: string) => `books:page:${pageId}:paragraphs`;
export const historyKey = (bookId: string) => `qa:history:${bookId}`;

// Every page list and page: which version is the newest may have changed.
export const PAGES_PREFIX = 'books:page';
// Recommendations, reviews and words (learning.ts): saved lists were added or deleted.
export const LEARNING_PREFIX = 'learning:';
// Single pages only.
export const PAGE_PREFIX = 'books:page:';
