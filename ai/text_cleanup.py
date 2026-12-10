"""English / Japanese / Korean OCR cleanup. No translation or spelling invention."""
import argparse
import json
import re
from pathlib import Path


def clean_text(raw_text, join_words=(), remove_lines=(), evidence_text=None, language="auto"):
    requested_language = language
    if language == 'auto':
        if re.search(r'[ぁ-ゟ゠-ヿ]', raw_text):
            language = 'ja'
        elif re.search(r'[가-힣]', raw_text):
            language = 'ko'
        elif re.search(r'[一-鿿]', raw_text):
            language = 'ja'  # Han-only text is ambiguous; recorded below for review.
        else:
            language = 'en'
    if language not in ('en', 'ja', 'ko'):
        raise ValueError('지원 언어: auto, en, ja, ko')
    allowed = {word.casefold() for word in join_words}
    evidence = evidence_text if evidence_text is not None else raw_text
    # Exact tokens elsewhere in the OCR are evidence, not spelling corrections.
    seen = {w.casefold() for w in re.findall(r"(?<![A-Za-z-])[A-Za-z]+(?:-[A-Za-z]+)*(?![A-Za-z-])", evidence)}
    try:
        from wordfreq import zipf_frequency
    except ImportError:
        zipf_frequency = None

    def join_reason(left, right):
        joined, hyphenated = (left + right).casefold(), (left + '-' + right).casefold()
        if joined in allowed:
            return 'explicit_override'
        if hyphenated in seen:
            return None
        # Productive prefixes can change meaning: re-cover vs recover, re-sign vs resign.
        if left.casefold() in {'re', 'co', 'non', 'anti', 'pre', 'post', 'ex', 'self'}:
            return None
        if joined in seen:
            return 'same_document_word'
        if zipf_frequency and zipf_frequency(joined, 'en') >= 3.0:
            # A lexical heuristic, not a guarantee of the original spelling.
            return 'dictionary_candidate'
        return None
    if language != 'en':
        zipf_frequency = None
    removed_ids = set(remove_lines)
    original = raw_text.splitlines()
    nonempty = [i for i, text in enumerate(original, 1) if text.strip()]
    edges = set(nonempty[:1] + nonempty[-1:])
    changes, review, excluded, blocks = [], [], [], []
    current = ''
    source_lines = []
    if requested_language == 'auto' and language == 'ja' and not re.search(r'[ぁ-ゟ゠-ヿ]', raw_text):
        review.append({'type': 'language_check', 'message': '한자만 있는 텍스트의 언어를 확인하세요.'})

    def flush():
        nonlocal current, source_lines
        if current:
            blocks.append({'id': f'b{len(blocks)+1}', 'text': current,
                           'source_lines': source_lines[:]})
        current, source_lines = '', []

    for number, raw_line in enumerate(original, 1):
        line = re.sub(r'[ \t]+', ' ', raw_line).strip()
        if number in removed_ids:
            flush()
            excluded.append({'line': number, 'text': raw_line,
                             'reason': 'explicit_exclusion'})
            continue
        # Numeric-only lines may be chapter numbers or meaningful text: keep them.
        if number in edges and re.fullmatch(r'\*\s*[\d\s*]*\d[\d\s*]*\*', line):
            flush()
            excluded.append({'line': number, 'text': raw_line,
                             'reason': 'decorated_edge_page_number_heuristic'})
            continue
        if not line:
            flush()
            continue
        if re.fullmatch(r'\d+', line):
            review.append({'line': number, 'type': 'numeric_line', 'text': line})
            flush()
            current, source_lines = line, [number]
            flush()
            continue
        if not current:
            current, source_lines = line, [number]
            continue
        left = re.search(r'([A-Za-z]+)-$', current)
        right = re.match(r'([A-Za-z]+)', line)
        if language == 'en' and left and right:
            joined = left.group(1) + right.group(1)
            reason = join_reason(left.group(1), right.group(1))
            if reason:
                current = current[:-1] + line
                if reason == 'dictionary_candidate':
                    review.append({'type': 'automatic_join_check',
                                   'lines': [source_lines[-1], number],
                                   'candidate': joined,
                                   'message': '단어 빈도 기반 추정입니다. 원본과 비교하세요.'})
                changes.append({'type': 'dehyphenation', 'reason': reason,
                                'lines': [source_lines[-1], number],
                                'before': left.group(1) + '-\n' + right.group(1),
                                'after': joined})
            else:
                # Keep the hyphen: it may be a real compound (e.g. well-known).
                review.append({'type': 'hyphen_review',
                               'lines': [source_lines[-1], number],
                               'hyphenated': left.group(1) + '-' + right.group(1),
                               'joined_candidate': joined})
                current += line
            source_lines.append(number)
            continue
        # A new opening quotation is only a candidate block boundary.
        # No claim is made that these blocks recover the original paragraphs.
        if line.startswith(('"', '“')) and re.search(r'[.!?。！？]["”\x27’）)」』]*$', current):
            flush()
            current, source_lines = line, [number]
        else:
            changes.append({'type': 'join_line_break',
                            'lines': [source_lines[-1], number]})
            separator = '' if language == 'ja' and not (re.search(r'[A-Za-z0-9]$', current) and re.match(r'[A-Za-z0-9]', line)) else ' '
            current += separator + line
            source_lines.append(number)
    flush()
    text = '\n\n'.join(block['text'] for block in blocks)
    # Do not invent corrections. Propose only against words present in this document.
    from difflib import get_close_matches
    known = sorted(set(re.findall(r"\b[A-Z][a-z]{4,}\b", evidence)))
    for match in re.finditer(r"\b([A-Z][a-z]{1,})\.\s+([a-z]{2,})\b", text):
        if match.group(1) in {'Mr', 'Mrs', 'Ms', 'Dr', 'Prof', 'St', 'Jr', 'Sr'}:
            continue
        fragment = match.group(1) + match.group(2)
        candidate = get_close_matches(fragment, known, n=1, cutoff=0.84)
        if candidate:
            review.append({'type': 'spelling_candidate', 'before': match.group(0),
                           'candidate': candidate[0],
                           'message': '문서 내 다른 표기를 근거로 한 후보입니다. 원본 대조 전에는 적용하지 않습니다.'})
    if text.count('"') % 2 or re.search(r'"{2,}', text):
        review.append({'type': 'quotation_check', 'message': '따옴표 누락/중복 또는 페이지를 넘는 인용인지 확인하세요.'})
    for opening, closing in [('(', ')'), ('「', '」'), ('『', '』')]:
        if text.count(opening) != text.count(closing):
            review.append({'type': 'bracket_check', 'pair': opening + closing,
                           'message': '괄호 누락 또는 다음 페이지로 이어지는 문장인지 확인하세요.'})
    has_letters = any(c.isalpha() for c in text)
    if text and not re.search(r'[.!?。！？]["”\x27’）)」』]*$', text):
        review.append({'type': 'possibly_incomplete_ending',
                       'message': 'Do not invent missing continuation or punctuation.'})
    return {'status': ('needs_review' if review else 'ok') if has_letters else 'no_text',
            'dictionary_available': zipf_frequency is not None or language != 'en',
            'language': language,
            'can_generate': has_letters, 'raw_text': raw_text,
            'cleaned_text': text, 'blocks': blocks,
            'changes': changes, 'excluded_lines': excluded,
            'review_items': review,
            'notes': ['Language-aware cleanup; no translation or automatic spelling replacement.',
                      'Blocks are heuristic, not verified original paragraphs.',
                      'Spelling, grammar and reading order are not corrected.']}



def geometry(line):
    """Axis-aligned extents and short edge length (less sensitive to page tilt)."""
    import math
    b = line.get('boundingBox', [])
    if len(b) != 8 or not all(isinstance(v, (int, float)) and math.isfinite(v) for v in b):
        raise ValueError('정제 입력의 boundingBox는 유한한 숫자 8개여야 합니다.')
    x0, x1, y0, y1 = min(b[::2]), max(b[::2]), min(b[1::2]), max(b[1::2])
    edges = [math.hypot(b[2]-b[0], b[3]-b[1]), math.hypot(b[4]-b[2], b[5]-b[3])]
    return x0, y0, x1, y1, max(1e-6, min(edges))


def classify_lines(page):
    """Separate layout candidates without deleting source lines.

    body_text excludes candidates; cleaned_text retains them in labeled sections.
    Not a learned layout model: candidates always require image verification.
    """
    from statistics import median
    lines = page.get('lines', [])
    if not lines:
        return [], []
    records = []
    for i, original in enumerate(lines, 1):
        line = dict(original)
        line.setdefault('source_id', f"{page['page_id']}:line:{i}")
        g = geometry(line)
        records.append({'line': line, 'g': g, 'role': 'body', 'reason': None})
    vertical = page.get('writing') == 'vertical'
    main = [r for r in records if (r['g'][3]-r['g'][1] > 1.5*(r['g'][2]-r['g'][0]) if vertical else r['g'][2]-r['g'][0] > 1.5*(r['g'][3]-r['g'][1])) and len(r['line']['text'].strip()) >= 6]
    if not main:
        return records, [{'type': 'layout_sparse', 'message': '본문 기준을 정하기에 텍스트가 적어 모든 줄을 보존했습니다.'}]
    size = median(r['g'][4] for r in main)
    dominant = [r for r in main if r['g'][4] >= size*0.88] or main
    body_top = median(r['g'][1] for r in dominant) if vertical else min(r['g'][1] for r in dominant)
    height = page.get('height', 0)
    bottom = max(r['g'][3] for r in dominant)
    bounds = page.get('page_bounds', [0, 0, page.get('width', 0), height])
    page_width = bounds[2]-bounds[0]
    notices = []
    for r in records:
        x0, y0, x1, y1, char_size = r['g']
        text = r['line']['text'].strip()
        numeric = bool(re.fullmatch(r'[\s*＊·・—–-]*\d+[\s*＊·・—–-]*', text))
        horizontal = x1-x0 > 1.5*(y1-y0)
        outside_body = y1 < body_top - size*0.5 or y0 > bottom + size*0.8
        near_edge = bool(height and (y1 < height*0.12 or y0 > height*0.88))
        # Large chapter numbers are retained; ambiguous small numbers are candidates.
        if numeric and char_size <= size*1.2 and ((near_edge and outside_body) or y0 > bottom + size*0.8):
            r.update(role='page_number_candidate', reason='small_isolated_margin_number')
        elif vertical and horizontal:
            if y1 < body_top or (height and y1 < height*0.12):
                r.update(role='header_candidate', reason='horizontal_text_above_vertical_body')
            else:
                r.update(role='mixed_direction_candidate', reason='horizontal_text_in_vertical_layout')
        elif not vertical and not numeric and near_edge and outside_body and char_size < size*0.85:
            r.update(role='header_candidate', reason='small_isolated_margin_text')
        elif vertical and char_size < size*0.55:
            r.update(role='ruby_candidate', reason='small_text_near_vertical_body')
        # Chapter headings remain in their original position, separated from paragraphs.
        elif numeric:
            r.update(role='heading', reason='numeric_heading_preserved')
    if not vertical:
        active = [r for r in records if r['role'] == 'body']
        for i, r in enumerate(active):
            if not i:
                continue
            g, prev = r['g'], active[i-1]['g']
            marker = bool(re.match(r'^(?:\d{1,2}[ .）)]?\s+|[*†‡])', r['line']['text']))
            low = g[1] > (height*0.58 if height else body_top+(bottom-body_top)*0.65)
            gap = g[1]-prev[3]
            if marker and low and g[4] < size*0.88 and gap > size*0.8:
                for tail in active[i:]:
                    if tail['g'][4] <= size*0.95:
                        tail.update(role='footnote_candidate', reason='small_lower_block_with_marker_and_gap')
                break
    for r in records:
        if r['role'].endswith('_candidate'):
            notices.append({'type': 'layout_candidate', 'source_id': r['line']['source_id'],
                            'role': r['role'], 'text': r['line']['text'], 'reason': r['reason'],
                            'message': '본문과 분리해 별도 보존했습니다. 원본 이미지와 비교하세요.'})
    return records, notices


def prepare_records(records, writing):
    """Return paragraph-aware text and mapping to immutable Azure source IDs."""
    from statistics import median
    if not records:
        return '', {}
    typical = median(r['g'][4] for r in records) or 1
    output, mapping = [], {}
    base_start = min(r['g'][0] if writing != 'vertical' else r['g'][1] for r in records)
    previous = None
    for r in records:
        x0, y0, x1, y1, size = r['g']
        text = r['line']['text']
        boundary = False
        if previous:
            px0, py0, px1, py1, _ = previous['g']
            if writing == 'vertical':
                same_column = abs((x0+x1-px0-px1)/2) < typical*0.6
                boundary = not same_column and y0-base_start > typical*0.8 and py0-base_start <= typical*0.5
            else:
                boundary = y0-py1 > typical*0.8 or (x0-base_start > typical*0.9 and px0-base_start <= typical*0.5)
            if previous['role'] == 'heading' or r['role'] == 'heading':
                boundary = True
            # A line-end hyphen is stronger evidence of continuation than indentation.
            if re.search(r'[A-Za-z]-$', previous['line']['text']) and re.match(r'[a-z]', text):
                boundary = False
        if boundary:
            output.append('')
        output.append(text)
        mapping[len(output)] = r['line']['source_id']
        previous = r
    return '\n'.join(output), mapping


def clean_pages(pages, join_words=(), language='auto'):
    if not isinstance(pages, list):
        raise ValueError('pages는 목록이어야 합니다.')
    evidence = '\n'.join(p['text'] for p in pages)
    results = []
    informational = {'layout_auto', 'vertical_layout_check', 'possibly_incomplete_ending', 'numeric_line', 'automatic_join_check'}
    for page in pages:
        records, layout_reviews = classify_lines(page)
        body = [r for r in records if r['role'] in ('body', 'heading')]
        prepared, mapping = prepare_records(body, page.get('writing', 'horizontal')) if records else (page['text'], {})
        lang = language if language != 'auto' else page.get('language', 'auto')
        result = clean_text(prepared, join_words, evidence_text=evidence, language=lang)
        result['body_text'] = result['cleaned_text']
        result['input_text'] = prepared
        result['raw_text'] = page['text']
        result['page_id'] = page['page_id']
        result['writing'] = page.get('writing', 'horizontal')
        result['page_order'] = page.get('page_order', 'ltr')
        result['source_line_map'] = {str(k): v for k,v in mapping.items()}
        result['source_lines'] = [r['line'] for r in records]
        for block in result['blocks']:
            block['source_ids'] = [mapping[n] for n in block['source_lines'] if n in mapping]
        for collection in ('changes', 'review_items', 'excluded_lines'):
            for entry in result[collection]:
                numbers = entry.get('lines', [entry['line']] if 'line' in entry else [])
                entry['source_ids'] = [mapping[n] for n in numbers if n in mapping]
        result['annotations'] = []
        labels = {'page_number_candidate': '쪽번호 후보', 'header_candidate': '머리글 후보',
                  'mixed_direction_candidate': '다른 쓰기 방향의 텍스트', 'ruby_candidate': '후리가나 후보',
                  'footnote_candidate': '각주 후보'}
        for role, label in labels.items():
            selected = [r for r in records if r['role'] == role]
            if not selected:
                continue
            # Side material is kept verbatim, not silently discarded or spell-corrected.
            annotation = {'role': role, 'label': label,
                          'text': '\n'.join(r['line']['text'] for r in selected),
                          'source_ids': [r['line']['source_id'] for r in selected]}
            result['annotations'].append(annotation)
        result['review_items'].extend(layout_reviews)
        result['review_items'].extend(page.get('layout_review', []))
        for r in body:
            words = r['line'].get('words', [])
            uncertain = [{'text': w.get('text', ''), 'confidence': w['confidence']}
                         for w in words if isinstance(w.get('confidence'), (int, float)) and w['confidence'] < 0.8]
            if uncertain:
                result['review_items'].append({'type': 'low_ocr_confidence', 'source_id': r['line']['source_id'],
                                              'words': uncertain, 'message': '낮은 인식 신뢰도는 오류 확정이 아닙니다.'})
        result['info_items'] = [e for e in result['review_items'] if e['type'] in informational]
        result['review_items'] = [e for e in result['review_items'] if e['type'] not in informational]
        result['status'] = ('needs_review' if result['review_items'] else 'ok') if result['can_generate'] else 'no_text'
        result['cleaned_text'] = result['body_text']
        for annotation in result['annotations']:
            result['cleaned_text'] += f"\n\n[{annotation['label']}]\n{annotation['text']}"
        result['cleaned_text'] = result['cleaned_text'].strip()
        results.append(result)
    return {'schema_version': 4,
            'status': ('needs_review' if any(p['review_items'] for p in results) else 'ok') if any(p['can_generate'] for p in results) else 'no_text',
            'can_generate': any(p['can_generate'] for p in results),
            'dictionary_available': all(p['dictionary_available'] for p in results),
            'body_text': '\n\n'.join(p['body_text'] for p in results if p['body_text']),
            'cleaned_text': '\n\n'.join(p['cleaned_text'] for p in results if p['cleaned_text']),
            'pages': results,
            'review_count': sum(len(p['review_items']) for p in results),
            'info_count': sum(len(p['info_items']) for p in results),
            'change_count': sum(len(p['changes']) for p in results),
            'notes': ['검토 개수는 오류 개수가 아닙니다.',
                      'body_text는 자동 분류 후보를 제외합니다. annotations와 원본을 확인하세요.',
                      '이 모듈은 번역·요약·철자 복원 모델이 아닙니다.']}


def review_report(result):
    output = [f"상태: {result['status']}", f"검토 후보: {result['review_count']} (오류 개수가 아님)",
              f"처리 안내: {result['info_count']}", f"변경 기록: {result['change_count']}"]
    for page in result['pages']:
        output.append('\n페이지: ' + page['page_id'])
        for category in ('review_items', 'info_items'):
            output.append('검토 후보' if category == 'review_items' else '처리 안내')
            for item in page[category]:
                output.append(json.dumps(item, ensure_ascii=False))
    return '\n'.join(output)


def main():
    import time
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('input', type=Path, help='*_ordered.json 권장. TXT에는 좌표 기반 분류가 적용되지 않습니다.')
    parser.add_argument('--join-word', action='append', default=[])
    parser.add_argument('--language', choices=['auto', 'en', 'ja', 'ko'], default='auto')
    args = parser.parse_args()
    source = args.input.read_text(encoding='utf-8-sig')
    if args.input.suffix.lower() == '.json':
        data = json.loads(source)
        if not isinstance(data, dict) or not isinstance(data.get('pages'), list):
            parser.error('ocr.py에서 저장한 *_ordered.json 파일을 입력하세요.')
        pages = data['pages']
    else:
        pages = [{'page_id': 'text', 'text': source, 'lines': [], 'layout_review': [
            {'type': 'layout_auto', 'message': 'TXT 입력에는 좌표가 없어 머리글/각주 분류 및 문단 복원을 적용하지 않았습니다.'}]}]
    result = clean_pages(pages, args.join_word, args.language)
    out = args.input.parent if args.input.parent.name == 'outputs' else args.input.parent / 'outputs'
    out.mkdir(parents=True, exist_ok=True)
    prefix = out / (args.input.stem + '_' + str(time.time_ns()))
    for suffix, content in [('_cleaned.txt', result['cleaned_text']), ('_body.txt', result['body_text']),
                            ('_cleanup.json', json.dumps(result, ensure_ascii=False, indent=2)),
                            ('_review.txt', review_report(result))]:
        path = prefix.with_name(prefix.name + suffix)
        path.write_text(content, encoding='utf-8')
        print('저장:', path)
    print(f"상태: {result['status']} / 검토 후보: {result['review_count']} / 처리 안내: {result['info_count']}")
    if not result['dictionary_available']:
        print('wordfreq 미설치: 문서 내 반복 단어만 자동 연결합니다.')


if __name__ == '__main__':
    try:
        main()
    except (OSError, UnicodeError, ValueError, KeyError, TypeError, AttributeError) as error:
        raise SystemExit(f'파일 처리 실패: {error}') from None
