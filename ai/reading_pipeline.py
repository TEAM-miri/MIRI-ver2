"""Vocabulary plus excerpt summary; no DB writes or automatic retries."""
import argparse
import json
import os
import time
from pathlib import Path

if __package__:
    from . import vocabulary as v
    from . import text_tools as t
else:
    import vocabulary as v
    import text_tools as t

PIPELINE_VERSION = 'miri-reading-1.0.0'


def generate(text, *, source_language, level, word_count, model, api_key,
             meaning_language='ko', include_summary=True, timeout=45, max_tokens=8192):
    """Two paid calls with summary enabled. Summary failure preserves vocabulary.

    metadata.status continues to describe vocabulary; summary_metadata.status
    describes summary independently. Never treat an error as an empty success.
    """
    if type(include_summary) is not bool:
        raise v.AIError('AI_INVALID_SUMMARY_OPTION')
    # Validate both requests before making the first billed call.
    v.build_request(text, source_language=source_language, meaning_language=meaning_language,
                    level=level, word_count=word_count, model=model, max_tokens=max_tokens)
    if include_summary:
        t.build_request(text, source_language=source_language, target_language=meaning_language,
                        task='summarize', model=model, max_tokens=max_tokens)
    started = time.monotonic()
    result = v.generate(text, source_language=source_language, meaning_language=meaning_language,
                        level=level, word_count=word_count, model=model, api_key=api_key,
                        timeout=timeout, max_tokens=max_tokens)
    result.update(summary=None, summary_points=[], summary_source_segments=[], summary_warnings=[])
    result['metadata'] = {**result['metadata'], 'pipeline_version': PIPELINE_VERSION,
                          'include_summary': include_summary}
    summary_meta = {'schema_version': t.SCHEMA_VERSION, 'prompt_version': t.PROMPT_VERSION,
                    'prompt_sha256': t.PROMPT_SHA256, 'target_language': meaning_language,
                    'source_language': source_language, 'task': 'summarize',
                    'summary_scope': 'provided_excerpt_only', 'requested_model': model}
    if not include_summary or result['metadata']['status'] == 'no_text':
        result['summary_metadata'] = {**summary_meta,
            'status': 'disabled' if not include_summary else 'no_text',
            'api_called': False, 'model': None, 'llm_ms': 0, 'usage': {}}
    else:
        summary_started = time.monotonic()
        try:
            summary = t.generate(text, source_language=source_language,
                target_language=meaning_language, task='summarize', model=model,
                api_key=api_key, timeout=timeout, max_tokens=max_tokens)
        except t.TextAIError as error:
            result['summary_metadata'] = {**summary_meta, 'status': 'error',
                'error_code': error.code,
                'llm_ms': round((time.monotonic() - summary_started) * 1000)}
        else:
            result.update(summary=summary['summary'], summary_points=summary['summary_points'],
                          summary_source_segments=summary['source_segments'],
                          summary_warnings=summary['warnings'], summary_metadata=summary['metadata'])
    result['metadata']['pipeline_ms'] = round((time.monotonic() - started) * 1000)
    return result


def main():
    from dotenv import load_dotenv
    p = argparse.ArgumentParser(description='미리 단어장 + 원문 요약 (기본 API 2회)')
    p.add_argument('input', type=Path, help='body.txt 또는 cleanup.json')
    p.add_argument('--source-language', required=True, choices=v.LANGUAGES)
    p.add_argument('--meaning-language', default='ko', choices=v.LANGUAGES)
    p.add_argument('--level', required=True, choices=v.LEVELS)
    p.add_argument('--word-count', type=int, default=5)
    p.add_argument('--output', required=True, type=Path)
    p.add_argument('--no-summary', action='store_true')
    p.add_argument('--allow-review', action='store_true')
    p.add_argument('--dry-run', action='store_true')
    p.add_argument('--timeout', type=float, default=45)
    p.add_argument('--max-tokens', type=int, default=8192)
    args = p.parse_args()
    if args.output.exists():
        raise v.AIError('AI_OUTPUT_EXISTS')
    text = t.read_input(args.input, args.allow_review)
    load_dotenv(Path(__file__).with_name('.env'))
    common = dict(source_language=args.source_language, meaning_language=args.meaning_language,
                  level=args.level, word_count=args.word_count, model=os.getenv('CLAUDE_MODEL', ''),
                  max_tokens=args.max_tokens)
    if args.dry_run:
        requests = {'vocabulary': v.build_request(text, **common)}
        if not args.no_summary:
            requests['summary'] = t.build_request(text, source_language=args.source_language,
                target_language=args.meaning_language, task='summarize',
                model=common['model'], max_tokens=args.max_tokens)
        result = {'artifact_kind': 'dry_run_NOT_model_output',
                  'pipeline_version': PIPELINE_VERSION, 'requests': requests}
    else:
        result = generate(text, **common, api_key=os.getenv('ANTHROPIC_API_KEY', ''),
                          include_summary=not args.no_summary, timeout=args.timeout)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with args.output.open('x', encoding='utf-8') as f:
        json.dump(result, f, ensure_ascii=False, indent=2)
    print('저장:', args.output)


if __name__ == '__main__':
    try:
        main()
    except (v.AIError, t.TextAIError) as error:
        raise SystemExit(error.code) from None
    except (OSError, ValueError):
        raise SystemExit('AI_FILE_OR_DATA_ERROR') from None
