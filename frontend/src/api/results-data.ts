// What the results screen says about one analysis (FE-03): the word list and the summary each
// have their own status, and the whole is only "complete" when both worked.
// No Expo dependencies, so Node tests can run it.

import type { PageSummary, ScanData } from './response-data';

// done   = made, nothing to check
// review = made, but the server flagged something to check
// empty  = the server found nothing to make it from: not an error
// failed = the server tried and couldn't
// missing = the server doesn't make it (a backend without summaries)
export type PartStatus = 'done' | 'review' | 'empty' | 'failed' | 'missing';

export type ResultsView = {
  words: PartStatus;
  // undefined = the server was set not to make one, so there's nothing to report.
  summary: PartStatus | undefined;
  // Which part is there when the other one isn't; undefined = not partial.
  partial: 'wordsOnly' | 'summaryOnly' | undefined;
  // Set when fewer words came back than were asked for (and some did).
  shortfall: { asked: number; got: number } | undefined;
};

function wordsStatus(scan: ScanData): PartStatus {
  if (scan.wordsFailed) return 'failed';
  if (scan.vocabulary.length === 0) return 'empty';
  return scan.wordsNeedReview ? 'review' : 'done';
}

export function summaryStatus(summary: PageSummary | undefined): PartStatus | undefined {
  if (!summary) return 'missing';
  switch (summary.status) {
    case 'disabled':
      return undefined;
    case 'error':
      return 'failed';
    case 'no_text':
      return 'empty';
    default:
      if (summary.points.length === 0) return 'empty';
      return summary.status === 'needs_review' || summary.warnings.length > 0 ? 'review' : 'done';
  }
}

/** @param wordCount how many words the app asked for, when the server doesn't say. */
export function describeResults(scan: ScanData, wordCount: number): ResultsView {
  const words = wordsStatus(scan);
  const summary = summaryStatus(scan.summary);
  const made = (status: PartStatus | undefined) => status === 'done' || status === 'review';
  const broken = (status: PartStatus | undefined) => status === 'failed' || status === 'missing';
  const asked = scan.requestedCount ?? wordCount;
  const got = scan.vocabulary.length;
  return {
    words,
    summary,
    partial: broken(words) && made(summary) ? 'summaryOnly' : made(words) && broken(summary) ? 'wordsOnly' : undefined,
    shortfall: got > 0 && got < asked ? { asked, got } : undefined,
  };
}
