// "2, 5쪽은 아직 질문에 답할 준비가 안 됐어요." with a button that prepares them (FE-04). Shows
// only what the server reports plus what this app is doing about it right now.

import type { BookPage } from '@/api/books-data';
import { pageIndexer, useIndexStates } from '@/api/page-indexer';
import { Banner } from '@/components/status/Banner';
import { useStrings } from '@/language';

export function PrepareBanner({ bookId, pages }: { bookId: string; pages: readonly BookPage[] }) {
  const strings = useStrings();
  const states = useIndexStates();
  const missing = pages.filter((page) => !page.indexed);
  if (missing.length === 0) return null;

  const numbers = (list: readonly BookPage[]) => list.map((page) => page.pageNumber).join(', ');
  const active = missing.filter((page) => {
    const step = states.get(page.pageId)?.step;
    return step === 'waiting' || step === 'running';
  });
  // Pages the server refused to prepare: offering it again would be a lie.
  const refused = missing.filter((page) => {
    const state = states.get(page.pageId);
    return state?.step === 'failed' && !state.canRetry;
  });
  const open = missing.filter((page) => !active.includes(page) && !refused.includes(page));
  const failed = open.some((page) => states.get(page.pageId)?.step === 'failed');

  const lines: string[] = [];
  if (active.length > 0) lines.push(strings.qa.preparing(numbers(active)));
  if (open.length > 0) lines.push(failed ? strings.qa.prepareFailed(numbers(open)) : strings.qa.notReady(numbers(open)));
  if (refused.length > 0) lines.push(strings.qa.prepareRefused(numbers(refused)));

  return (
    <Banner
      tone={failed || refused.length > 0 ? 'warning' : 'info'}
      message={lines.join('\n')}
      action={
        open.length > 0
          ? {
              label: strings.qa.prepare,
              onPress: () => pageIndexer.enqueue(...open.map((page) => ({ bookId, pageId: page.pageId }))),
            }
          : undefined
      }
    />
  );
}
