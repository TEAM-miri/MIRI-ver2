"""Miri AI handoff v1: pure prompt/schema helpers + optional direct API runner.
No server or DB writes. Semantic quality still requires human review.
"""

import hashlib
import json
import math
import re
import sys
import time
import unicodedata
from pathlib import Path


PROMPT_VERSION = 'miri-vocab-1.1.1'
SCHEMA_VERSION = 'miri-vocabulary-1.1'
PROMPT = (Path(__file__).parent / 'prompts' / 'prompt_v1_1.txt').read_text(
    encoding='utf-8'
)

LANGUAGES = ('en', 'ko', 'ja')
LEVELS = ('beginner', 'intermediate', 'advanced')
FIELDS = (
    'lemma',
    'surface_form',
    'reading',
    'context_meaning',
    'example_sentence',
    'source_context',
)

ITEM_SCHEMA = {
    'type': 'object',
    'additionalProperties': False,
    'properties': {
        field: {'type': ['string', 'null'] if field == 'reading' else 'string'}
        for field in FIELDS
    },
    'required': list(FIELDS),
}

RESPONSE_SCHEMA = {
    'type': 'object',
    'additionalProperties': False,
    'properties': {
        'vocabulary': {
            'type': 'array',
            'items': ITEM_SCHEMA,
        }
    },
    'required': ['vocabulary'],
}

PROMPT_SHA256 = hashlib.sha256(PROMPT.encode()).hexdigest()


class AIError(Exception):
    """Public error code only; never expose the provider body or key."""

    def __init__(self, code):
        self.code = code
        super().__init__(code)


def check_input(text, source_language, meaning_language, level, word_count):
    if not isinstance(text, str):
        raise AIError('AI_INVALID_TEXT')

    if source_language not in LANGUAGES or meaning_language not in LANGUAGES:
        raise AIError('AI_UNSUPPORTED_LANGUAGE')

    if not isinstance(level, str) or level not in LEVELS:
        raise AIError('AI_INVALID_LEVEL')

    if type(word_count) is not int or word_count < 1:
        raise AIError('AI_INVALID_WORD_COUNT')


def build_request(
    text,
    *,
    source_language,
    level,
    word_count,
    model,
    meaning_language='ko',
    max_tokens=8192,
):
    check_input(text, source_language, meaning_language, level, word_count)

    if not isinstance(model, str) or not model.strip():
        raise AIError('AI_MODEL_REQUIRED')

    if type(max_tokens) is not int or max_tokens < 1:
        raise AIError('AI_INVALID_MAX_TOKENS')

    return {
        'model': model.strip(),
        'max_tokens': max_tokens,
        'system': PROMPT,
        'messages': [
            {
                'role': 'user',
                'content': json.dumps(
                    {
                        'source_language': source_language,
                        'meaning_language': meaning_language,
                        'level': level,
                        'word_count': word_count,
                        'source_text': text,
                    },
                    ensure_ascii=False,
                ),
            }
        ],
        'output_config': {
            'format': {
                'type': 'json_schema',
                'schema': RESPONSE_SCHEMA,
            }
        },
    }


def validate_output(data, text, *, source_language, word_count):
    if not isinstance(data, dict) or set(data) != {'vocabulary'}:
        raise AIError('AI_INVALID_SCHEMA')

    items = data['vocabulary']
    if not isinstance(items, list) or len(items) > word_count:
        raise AIError('AI_INVALID_COUNT')

    seen = set()

    for item in items:
        if not isinstance(item, dict) or set(item) != set(FIELDS):
            raise AIError('AI_INVALID_SCHEMA')

        for field in FIELDS:
            if field != 'reading' and (
                not isinstance(item[field], str) or not item[field].strip()
            ):
                raise AIError('AI_EMPTY_FIELD')

        reading = item['reading']

        if source_language == 'ja':
            if (
                not isinstance(reading, str)
                or not reading.strip()
                or not re.fullmatch(r'[ぁ-ゖァ-ヺー・ゝゞヽヾ\s]+', reading)
            ):
                # stderr로 출력해 local_ai.py의 JSON 결과와 분리한다.
                print(
                    f"[reading 확인] surface_form={item['surface_form']!r}, "
                    f"reading={reading!r}, type={type(reading).__name__}",
                    file=sys.stderr,
                )
                raise AIError('AI_INVALID_READING')

        elif reading is not None:
            raise AIError('AI_INVALID_READING')

        surface = item['surface_form']
        context = item['source_context']

        if context not in text or surface not in context:
            raise AIError('AI_UNGROUNDED_WORD')

        if item['example_sentence'] != context:
            raise AIError('AI_EXAMPLE_NOT_SOURCE_CONTEXT')

        if source_language == 'en':
            pattern = (
                r'(?<![A-Za-z0-9_])'
                + re.escape(surface)
                + r'(?![A-Za-z0-9_])'
            )
            if not re.search(pattern, context):
                raise AIError('AI_UNGROUNDED_WORD')

        identity = unicodedata.normalize('NFKC', item['lemma']).strip().casefold()
        if identity in seen:
            raise AIError('AI_DUPLICATE_LEMMA')

        seen.add(identity)

    return items


def parse_message(message, text, *, source_language, word_count):
    if not isinstance(message, dict):
        raise AIError('AI_INVALID_RESPONSE')

    stop = message.get('stop_reason')
    if stop == 'max_tokens':
        raise AIError('AI_TRUNCATED')
    if stop == 'refusal':
        raise AIError('AI_REFUSAL')
    if stop != 'end_turn':
        raise AIError('AI_UNEXPECTED_STOP')

    blocks = message.get('content')
    if not isinstance(blocks, list) or any(not isinstance(b, dict) for b in blocks):
        raise AIError('AI_INVALID_RESPONSE')

    parts = [b.get('text') for b in blocks if b.get('type') == 'text']
    if not parts or any(not isinstance(part, str) for part in parts):
        raise AIError('AI_EMPTY_RESPONSE')

    try:
        data = json.loads(''.join(parts))
    except (ValueError, TypeError):
        raise AIError('AI_INVALID_JSON') from None

    return validate_output(
        data,
        text,
        source_language=source_language,
        word_count=word_count,
    )


def generate(
    text,
    *,
    source_language,
    level,
    word_count,
    api_key,
    model,
    meaning_language='ko',
    timeout=45,
    max_tokens=8192,
):
    import requests

    request = build_request(
        text,
        source_language=source_language,
        level=level,
        word_count=word_count,
        model=model,
        meaning_language=meaning_language,
        max_tokens=max_tokens,
    )

    if (
        isinstance(timeout, bool)
        or not isinstance(timeout, (int, float))
        or not math.isfinite(timeout)
        or timeout <= 0
    ):
        raise AIError('AI_INVALID_TIMEOUT')

    started = time.monotonic()
    metadata = {
        'schema_version': SCHEMA_VERSION,
        'prompt_version': PROMPT_VERSION,
        'prompt_sha256': PROMPT_SHA256,
        'requested_model': model,
        'source_language': source_language,
        'meaning_language': meaning_language,
        'level': level,
        'requested_word_count': word_count,
    }

    if not any(char.isalpha() for char in text):
        return {
            'extracted_text': text,
            'vocabulary': [],
            'metadata': {
                **metadata,
                'status': 'no_text',
                'api_called': False,
                'model': None,
                'llm_ms': 0,
                'usage': {},
            },
        }

    if not isinstance(api_key, str) or not api_key.strip():
        raise AIError('AI_KEY_REQUIRED')

    try:
        response = requests.post(
            'https://api.anthropic.com/v1/messages',
            headers={
                'x-api-key': api_key.strip(),
                'anthropic-version': '2023-06-01',
                'content-type': 'application/json',
            },
            json=request,
            timeout=timeout,
            allow_redirects=False,
        )
    except requests.Timeout:
        raise AIError('AI_TIMEOUT') from None
    except requests.RequestException:
        raise AIError('AI_CONNECTION_ERROR') from None

    if response.status_code != 200:
        raise AIError(f'AI_HTTP_{response.status_code}')

    try:
        message = response.json()
    except ValueError:
        raise AIError('AI_INVALID_RESPONSE') from None

    items = parse_message(
        message,
        text,
        source_language=source_language,
        word_count=word_count,
    )

    return {
        'extracted_text': text,
        'vocabulary': items,
        'metadata': {
            **metadata,
            'status': 'ok' if items else 'no_candidates',
            'api_called': True,
            'model': message.get('model'),
            'llm_ms': round((time.monotonic() - started) * 1000),
            'usage': message.get('usage', {}),
        },
    }


def main():
    import argparse
    import os

    from dotenv import load_dotenv

    parser = argparse.ArgumentParser(
        description='정제 본문 → Claude 단어장. 실제 실행은 API 비용 발생.'
    )
    parser.add_argument('input', type=Path, help='*_body.txt 또는 *_cleanup.json')
    parser.add_argument('--source-language', required=True, choices=LANGUAGES)
    parser.add_argument('--meaning-language', default='ko', choices=LANGUAGES)
    parser.add_argument(
        '--level',
        required=True,
        choices=LEVELS,
        help='공통 학습 난이도 (등급 자동 변환 없음)',
    )
    parser.add_argument('--word-count', required=True, type=int)
    parser.add_argument('--output', required=True, type=Path)
    parser.add_argument(
        '--dry-run',
        action='store_true',
        help='요청 본문 저장만, API 호출 없음',
    )
    parser.add_argument(
        '--allow-review',
        action='store_true',
        help='OCR 검토 후보를 직접 확인한 뒤 지정',
    )
    parser.add_argument('--timeout', type=float, default=45)
    parser.add_argument('--max-tokens', type=int, default=8192)
    args = parser.parse_args()

    if args.output.exists():
        raise AIError('AI_OUTPUT_EXISTS')

    load_dotenv(Path(__file__).with_name('.env'))
    raw = args.input.read_text(encoding='utf-8-sig')

    if args.input.suffix.lower() == '.json':
        cleanup = json.loads(raw)
        if not isinstance(cleanup, dict) or not isinstance(cleanup.get('body_text'), str):
            raise AIError('AI_INVALID_CLEANUP')
        if cleanup.get('status') == 'needs_review' and not args.allow_review:
            raise AIError('OCR_REVIEW_REQUIRED')
        text = cleanup['body_text']
    else:
        text = raw

    settings = {
        'source_language': args.source_language,
        'meaning_language': args.meaning_language,
        'level': args.level,
        'word_count': args.word_count,
        'model': os.getenv('CLAUDE_MODEL', ''),
        'max_tokens': args.max_tokens,
    }

    if args.dry_run:
        result = {
            'artifact_kind': 'dry_run_request_not_model_output',
            'prompt_version': PROMPT_VERSION,
            'prompt_sha256': PROMPT_SHA256,
            'request': build_request(text, **settings),
        }
    else:
        result = generate(
            text,
            api_key=os.getenv('ANTHROPIC_API_KEY', ''),
            timeout=args.timeout,
            **settings,
        )

    args.output.parent.mkdir(parents=True, exist_ok=True)
    with args.output.open('x', encoding='utf-8') as output_file:
        json.dump(result, output_file, ensure_ascii=False, indent=2)

    print('저장:', args.output)


if __name__ == '__main__':
    try:
        main()
    except AIError as error:
        raise SystemExit(error.code) from None
    except (OSError, ValueError):
        raise SystemExit('AI_FILE_OR_DATA_ERROR') from None