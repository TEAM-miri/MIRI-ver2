"""Optional Miri excerpt translation/summary; independent of vocabulary.py."""
from copy import deepcopy
import argparse
import hashlib
import json
import math
import os
import re
import time
from pathlib import Path

LANGUAGES = ('ko', 'en', 'ja')
TASKS = ('translate', 'summarize', 'both')
PROMPT_VERSION = 'miri-text-1.0.0'
SCHEMA_VERSION = 'miri-text-1.0'
PROMPT = (Path(__file__).parent / 'prompts' / 'text_prompt_v1.txt').read_text(encoding='utf-8')
PROMPT_SHA256 = hashlib.sha256(PROMPT.encode()).hexdigest()
MAX_INPUT_CHARS = 12000  # one/few-page runner limit, NOT a team API contract


def obj(properties):
    return {'type': 'object', 'properties': properties,
            'required': list(properties), 'additionalProperties': False}


SCHEMA = obj({
    'translation_segments': {'type': 'array', 'items': obj({
        'source_id': {'type': 'string'}, 'text': {'type': 'string'}})},
    'summary_points': {'type': 'array', 'items': obj({
        'text': {'type': 'string'},
        'source_ids': {'type': 'array', 'items': {'type': 'string'}}})},
    'warnings': {'type': 'array', 'items': {'type': 'string'}},
})


class TextAIError(Exception):
    def __init__(self, code):
        self.code = code
        super().__init__(code)


def segment_text(text):
    """Paragraph segments retain exact text; only boundary whitespace is omitted."""
    return [{'source_id': f'p{i}', 'text': part.strip()}
            for i, part in enumerate(re.split(r'\n\s*\n', text.strip()), 1) if part.strip()]


def build_request(text, *, source_language, target_language='ko', task='both',
                  model, max_tokens=8192):
    if not isinstance(text, str):
        raise TextAIError('TEXT_INVALID_INPUT')
    if len(text) > MAX_INPUT_CHARS:
        raise TextAIError('TEXT_TOO_LONG')
    if source_language not in LANGUAGES or target_language not in LANGUAGES:
        raise TextAIError('TEXT_UNSUPPORTED_LANGUAGE')
    if task not in TASKS:
        raise TextAIError('TEXT_INVALID_TASK')
    if not isinstance(model, str) or not model.strip():
        raise TextAIError('TEXT_MODEL_REQUIRED')
    if type(max_tokens) is not int or max_tokens <= 0:
        raise TextAIError('TEXT_INVALID_MAX_TOKENS')
    schema = deepcopy(SCHEMA)
    prompt = PROMPT
    if task == 'summarize':
        schema['properties']['summary_points']['maxItems'] = 3
        prompt += ('\nReturn at most three summary points for the entire page. Select the main facts. '
                   'When mentioning a book title, copy its spelling from the source. '
                   'Keep original names when uncertain.')
    return {'model': model.strip(), 'max_tokens': max_tokens, 'system': prompt,
            'messages': [{'role': 'user', 'content': json.dumps({
                'source_language': source_language, 'target_language': target_language,
                'task': task, 'segments': segment_text(text)}, ensure_ascii=False)}],
            'output_config': {'format': {'type': 'json_schema', 'schema': schema}}}


def nonempty(s):
    return isinstance(s, str) and bool(s.strip())


def validate_output(data, segments, task, source_language, target_language):
    if not isinstance(data, dict) or set(data) != set(SCHEMA['properties']):
        raise TextAIError('TEXT_INVALID_SCHEMA')
    translations, points, warnings = (data[k] for k in SCHEMA['properties'])
    if any(not isinstance(a, list) for a in (translations, points, warnings)):
        raise TextAIError('TEXT_INVALID_SCHEMA')
    if any(not nonempty(w) for w in warnings):
        raise TextAIError('TEXT_INVALID_WARNING')
    ids = [s['source_id'] for s in segments]
    if task in ('translate', 'both'):
        if any(not isinstance(t, dict) or set(t) != {'source_id', 'text'} or
               not nonempty(t['text']) for t in translations):
            raise TextAIError('TEXT_INVALID_TRANSLATION')
        if [t['source_id'] for t in translations] != ids:
            raise TextAIError('TEXT_TRANSLATION_COVERAGE')
        if source_language == target_language and any(t['text'] != s['text'] for t, s in zip(translations, segments)):
            raise TextAIError('TEXT_SAME_LANGUAGE_CHANGED')
    elif translations:
        raise TextAIError('TEXT_UNREQUESTED_TRANSLATION')
    if task in ('summarize', 'both'):
        if len(points) > 3 or (not points and not warnings):
            raise TextAIError('TEXT_INVALID_SUMMARY')
        for p in points:
            if not isinstance(p, dict) or set(p) != {'text', 'source_ids'} or not nonempty(p['text']):
                raise TextAIError('TEXT_INVALID_SUMMARY')
            refs = p['source_ids']
            if not isinstance(refs, list) or not refs or any(not isinstance(r, str) or r not in ids for r in refs):
                raise TextAIError('TEXT_INVALID_EVIDENCE')
            if len(set(refs)) != len(refs):
                raise TextAIError('TEXT_INVALID_EVIDENCE')
    elif points:
        raise TextAIError('TEXT_UNREQUESTED_SUMMARY')
    return data


def parse_message(message, segments, task, source_language, target_language):
    if not isinstance(message, dict):
        raise TextAIError('TEXT_INVALID_RESPONSE')
    stop = message.get('stop_reason')
    if stop != 'end_turn':
        raise TextAIError({'max_tokens': 'TEXT_TRUNCATED', 'refusal': 'TEXT_REFUSAL'}.get(stop, 'TEXT_UNEXPECTED_STOP'))
    blocks = message.get('content')
    if not isinstance(blocks, list) or any(not isinstance(b, dict) for b in blocks):
        raise TextAIError('TEXT_INVALID_RESPONSE')
    parts = [b.get('text') for b in blocks if b.get('type') == 'text']
    if not parts or any(not isinstance(t, str) for t in parts):
        raise TextAIError('TEXT_EMPTY_RESPONSE')
    try:
        data = json.loads(''.join(parts))
    except ValueError:
        raise TextAIError('TEXT_INVALID_JSON') from None
    return validate_output(data, segments, task, source_language, target_language)


def generate(text, *, source_language, target_language='ko', task='both',
             model, api_key, timeout=45, max_tokens=8192):
    import requests
    payload = build_request(text, source_language=source_language, target_language=target_language,
                            task=task, model=model, max_tokens=max_tokens)
    if isinstance(timeout, bool) or not isinstance(timeout, (int, float)) or not math.isfinite(timeout) or timeout <= 0:
        raise TextAIError('TEXT_INVALID_TIMEOUT')
    segments = segment_text(text)
    metadata = {'schema_version': SCHEMA_VERSION, 'prompt_version': PROMPT_VERSION,
                'prompt_sha256': PROMPT_SHA256, 'requested_model': model,
                'source_language': source_language, 'target_language': target_language,
                'task': task, 'summary_scope': 'provided_excerpt_only'}
    result = {'extracted_text': text, 'source_segments': segments, 'translation': None,
              'summary': None, 'translation_segments': [], 'summary_points': [], 'warnings': []}
    if not text.strip():
        return {**result, 'metadata': {**metadata, 'status': 'no_text', 'api_called': False,
                                      'model': None, 'llm_ms': 0, 'usage': {}}}
    if not isinstance(api_key, str) or not api_key.strip():
        raise TextAIError('TEXT_KEY_REQUIRED')
    started = time.monotonic()
    try:
        r = requests.post('https://api.anthropic.com/v1/messages',
            headers={'x-api-key': api_key.strip(), 'anthropic-version': '2023-06-01',
                     'content-type': 'application/json'}, json=payload,
            timeout=timeout, allow_redirects=False)
    except requests.Timeout:
        raise TextAIError('TEXT_TIMEOUT') from None
    except requests.RequestException:
        raise TextAIError('TEXT_CONNECTION_ERROR') from None
    if r.status_code != 200:
        raise TextAIError(f'TEXT_HTTP_{r.status_code}')
    try:
        message = r.json()
    except ValueError:
        raise TextAIError('TEXT_INVALID_RESPONSE') from None
    data = parse_message(message, segments, task, source_language, target_language)
    return {**result, **data,
            'translation': '\n\n'.join(t['text'] for t in data['translation_segments']) if task != 'summarize' else None,
            'summary': '\n'.join(p['text'] for p in data['summary_points']) if task != 'translate' else None,
            'metadata': {**metadata, 'status': 'needs_review' if data['warnings'] else 'ok',
                         'api_called': True, 'model': message.get('model'),
                         'llm_ms': round((time.monotonic()-started)*1000), 'usage': message.get('usage', {})}}


def read_input(path, allow_review=False):
    raw = path.read_text(encoding='utf-8-sig')
    if path.suffix.lower() != '.json':
        return raw
    data = json.loads(raw)
    if not isinstance(data, dict):
        raise TextAIError('TEXT_INVALID_INPUT_FILE')
    if isinstance(data.get('body_text'), str):
        if data.get('status') == 'needs_review' and not allow_review:
            raise TextAIError('OCR_REVIEW_REQUIRED')
        return data['body_text']
    if isinstance(data.get('extracted_text'), str):
        return data['extracted_text']
    raise TextAIError('TEXT_INVALID_INPUT_FILE')


def main():
    from dotenv import load_dotenv
    p = argparse.ArgumentParser(description='미리 본문 번역·요약 선택 실행')
    p.add_argument('input', type=Path, help='body.txt, cleanup.json, 또는 기존 단어장 결과 JSON')
    p.add_argument('--source-language', required=True, choices=LANGUAGES)
    p.add_argument('--target-language', default='ko', choices=LANGUAGES)
    p.add_argument('--task', default='both', choices=TASKS)
    p.add_argument('--output', type=Path, required=True)
    p.add_argument('--dry-run', action='store_true')
    p.add_argument('--allow-review', action='store_true')
    p.add_argument('--timeout', type=float, default=45)
    p.add_argument('--max-tokens', type=int, default=8192)
    a = p.parse_args()
    if a.output.exists():
        raise TextAIError('TEXT_OUTPUT_EXISTS')
    text = read_input(a.input, a.allow_review)
    load_dotenv(Path(__file__).with_name('.env'))
    args = dict(source_language=a.source_language, target_language=a.target_language,
                task=a.task, model=os.getenv('CLAUDE_MODEL', ''), max_tokens=a.max_tokens)
    if a.dry_run:
        result = {'artifact_kind': 'dry_run_NOT_model_output',
                  'prompt_version': PROMPT_VERSION, 'prompt_sha256': PROMPT_SHA256,
                  'request': build_request(text, **args)}
    else:
        result = generate(text, api_key=os.getenv('ANTHROPIC_API_KEY', ''), timeout=a.timeout, **args)
    a.output.parent.mkdir(parents=True, exist_ok=True)
    with a.output.open('x', encoding='utf-8') as f:
        json.dump(result, f, ensure_ascii=False, indent=2)
    print('저장:', a.output)


if __name__ == '__main__':
    try:
        main()
    except TextAIError as e:
        raise SystemExit(e.code) from None
    except (OSError, ValueError):
        raise SystemExit('TEXT_FILE_OR_DATA_ERROR') from None
