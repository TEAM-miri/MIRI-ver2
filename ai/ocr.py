"""Horizontal / Japanese vertical book OCR. Run: python ocr.py book.jpg
Install: python -m pip install requests python-dotenv wordfreq Pillow
.env: AZURE_VISION_ENDPOINT and AZURE_VISION_KEY
Single-page input only. Quality/layout checks are provisional heuristics.
"""
import time
import io
from pathlib import Path
from urllib.parse import urlparse



# Thresholds below are provisional and must be calibrated on real captures.
RETAKE_MESSAGES = {
    'IMAGE_TOO_DARK': '사진이 너무 어두워요. 밝은 곳에서 다시 촬영해주세요.',
    'IMAGE_TOO_BRIGHT': '사진의 대비가 거의 없어요. 빛 반사를 피해서 다시 촬영해주세요.',
    'MULTIPLE_PAGES_SUSPECTED': '여러 페이지가 의심돼요. 한 페이지만 화면에 담아 다시 촬영해주세요.',
    'NO_TEXT': '글자를 찾지 못했어요. 본문을 크게 담아 다시 촬영해주세요.',
    'LOW_OCR_CONFIDENCE': '글자가 선명하지 않아요. 초점을 맞춰 다시 촬영해주세요.',
}


class OCRError(Exception):
    def __init__(self, code, details=None):
        self.code = code
        self.details = details or {}
        self.retake_required = code in RETAKE_MESSAGES
        super().__init__(code)

    def as_dict(self):
        return {
            'status': 'retake_required' if self.retake_required else 'error',
            'reason': self.code,
            'message': RETAKE_MESSAGES.get(self.code, '이미지 또는 OCR 처리에 실패했습니다.'),
            'details': self.details,
        }


def inspect_image(image_path):
    """Conservative global exposure gate, NOT a blur or glare detector.

    A white page with legible dark text must not fail just for being bright.
    Small-area glare, mild blur and physical page count need further validation.
    """
    try:
        from PIL import Image, ImageOps, UnidentifiedImageError
    except ImportError:
        raise OCRError('DEPENDENCIES_MISSING') from None
    try:
        with Image.open(image_path) as source:
            if getattr(source, 'n_frames', 1) != 1:
                raise OCRError('MULTIPLE_PAGES_SUSPECTED')
            frame = ImageOps.exif_transpose(source).convert('RGB')
            frame.thumbnail((1024, 1024))
            gray = frame.convert('L')
            hist = gray.histogram()
    except (OSError, ValueError, UnidentifiedImageError, Image.DecompressionBombError):
        raise OCRError('IMAGE_INVALID') from None
    total = sum(hist)
    def percentile(fraction):
        count = 0
        for value, frequency in enumerate(hist):
            count += frequency
            if count >= total * fraction:
                return value
        return 255
    low, high = percentile(0.01), percentile(0.99)
    metrics = {'p01': low, 'p99': high, 'contrast_span': high-low,
               'check_version': 'single-page-guard-0.1'}
    if high <= 35 and high-low <= 20:
        raise OCRError('IMAGE_TOO_DARK', metrics)
    if low >= 245 and high-low <= 10:
        raise OCRError('IMAGE_TOO_BRIGHT', metrics)
    return metrics


def validate_single_page(result):
    """Reject suspected spreads using existing coordinate heuristic.

    This can confuse a two-column page with a spread and can miss spreads.
    Azure confidence is a screening signal, not measured OCR accuracy.
    """
    if not isinstance(result, dict) or result.get('status') != 'succeeded':
        raise OCRError('OCR_INVALID_RESPONSE')
    sources = result.get('analyzeResult', {}).get('readResults')
    if not isinstance(sources, list):
        raise OCRError('OCR_INVALID_RESPONSE')
    if len(sources) > 1:
        raise OCRError('MULTIPLE_PAGES_SUSPECTED')
    if not sources or not any(line.get('text', '').strip()
                             for source in sources for line in source.get('lines', [])):
        raise OCRError('NO_TEXT')
    candidates = arrange_pages(result, layout='auto')
    if any(page['layout'] == 'spread' for page in candidates):
        raise OCRError('MULTIPLE_PAGES_SUSPECTED', {'method': 'text_coordinate_gap'})
    scores = [word.get('confidence') for source in sources
              for line in source.get('lines', []) for word in line.get('words', [])]
    scores = [v for v in scores if isinstance(v, (int, float))
              and not isinstance(v, bool) and 0 <= v <= 1]
    low_ratio = sum(v < 0.5 for v in scores)/len(scores) if scores else None
    if len(scores) >= 10 and low_ratio >= 0.6:
        raise OCRError('LOW_OCR_CONFIDENCE', {'low_confidence_ratio': low_ratio})
    return {'status': 'passed', 'layout_method': 'text_coordinate_gap',
            'confidence_count': len(scores), 'low_confidence_ratio': low_ratio,
            'limitation': 'Heuristic screening only; physical page count is not guaranteed.'}


AZURE_UPLOAD_LIMIT = 4_000_000


def upload_image(image_path):
    """Return a binary stream within this endpoint's upload limit."""
    from PIL import Image, ImageOps

    if Path(image_path).stat().st_size <= AZURE_UPLOAD_LIMIT:
        return open(image_path, 'rb')

    with Image.open(image_path) as source:
        oriented = ImageOps.exif_transpose(source)
        if 'A' in oriented.getbands() or 'transparency' in oriented.info:
            rgba = oriented.convert('RGBA')
            page = Image.new('RGB', rgba.size, 'white')
            page.paste(rgba, mask=rgba.getchannel('A'))
        else:
            page = oriented.convert('RGB')

    buffer = io.BytesIO()
    while True:
        for quality in (92, 85, 78):
            buffer.seek(0)
            buffer.truncate()
            page.save(buffer, format='JPEG', quality=quality, optimize=True)
            if buffer.tell() <= AZURE_UPLOAD_LIMIT:
                buffer.seek(0)
                return buffer
        width, height = page.size
        page = page.resize((max(1, width * 4 // 5), max(1, height * 4 // 5)),
                           Image.Resampling.LANCZOS)


def extract(image_path, endpoint, key, timeout=120):
    """Return original Azure Read JSON. Never log keys or response bodies."""
    inspect_image(image_path)
    import requests

    endpoint = endpoint.strip().rstrip('/')
    if urlparse(endpoint).scheme != 'https' or not urlparse(endpoint).hostname or urlparse(endpoint).username or urlparse(endpoint).query or urlparse(endpoint).fragment or not key.strip():
        raise OCRError('OCR_CONFIG_ERROR')
    headers = {'Ocp-Apim-Subscription-Key': key.strip()}
    deadline = time.monotonic() + timeout

    def request(method, url, **kwargs):
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise OCRError('OCR_TIMEOUT')
        try:
            response = requests.request(method, url, timeout=min(30, remaining),
                                        allow_redirects=False, **kwargs)
        except requests.Timeout:
            raise OCRError('OCR_TIMEOUT') from None
        except requests.RequestException:
            raise OCRError('OCR_CONNECTION_ERROR') from None
        return response

    def check(response):
        if not 200 <= response.status_code < 300:
            raise OCRError(f'OCR_HTTP_{response.status_code}')

    with upload_image(image_path) as image:
        response = request('POST', endpoint + '/vision/v3.2/read/analyze',
                           headers={**headers, 'Content-Type': 'application/octet-stream'},
                           data=image)
    check(response)
    url = response.headers.get('Operation-Location', '')
    if (urlparse(url).scheme != 'https' or
            urlparse(url).netloc != urlparse(endpoint).netloc):
        raise OCRError('OCR_INVALID_RESULT_URL')

    throttle_count = 0
    while time.monotonic() < deadline:
        time.sleep(min(3, max(0, deadline - time.monotonic())))
        response = request('GET', url, headers=headers)
        if response.status_code == 429 and throttle_count < 3:
            throttle_count += 1
            time.sleep(min(5, max(0, deadline - time.monotonic())))
            continue
        check(response)
        try:
            result = response.json()
        except ValueError:
            raise OCRError('OCR_INVALID_RESPONSE') from None
        if not isinstance(result, dict):
            raise OCRError('OCR_INVALID_RESPONSE')
        status = result.get('status')
        if status == 'succeeded':
            try:
                validate_single_page(result)
            except OCRError as error:
                error.raw_result = result
                raise
            return result
        if status == 'failed':
            raise OCRError('OCR_FAILED')
        if status not in ('running', 'notStarted'):
            raise OCRError('OCR_INVALID_RESPONSE')
    raise OCRError('OCR_TIMEOUT')


# OCR 담당: Azure 호출, 좌표 정렬, 원본 저장.
# 정제 담당과의 계약: [{'page_id': str, 'text': str, 'lines': list}, ...]
# 좌표 기반의 단순 좌/우 분리이며, 기울기/책 곡면을 자동 보정하지 않는다.
def arrange_pages(result, single=False, split=None, layout="auto",
                  writing="auto", page_order="auto", language="auto"):
    """Sort OCR lines, never reverse characters inside recognized text.

    Auto detection is a heuristic for upright text-only books. Use explicit
    layout/writing/page_order for mixed layouts, short pages or unusual binding.
    Source lines/word coordinates remain unchanged in the output.
    """
    import math
    from statistics import median
    if split is not None and not 0 < split < 1:
        raise ValueError('split은 0과 1 사이여야 합니다.')
    if layout not in ('auto', 'single', 'spread') or writing not in ('auto', 'horizontal', 'vertical'):
        raise ValueError('잘못된 레이아웃/쓰기 방향입니다.')
    if page_order not in ('auto', 'ltr', 'rtl') or language not in ('auto', 'en', 'ja', 'ko'):
        raise ValueError('잘못된 페이지 방향/언어입니다.')
    if not isinstance(result, dict) or result.get('status') != 'succeeded':
        raise ValueError('완료된 Azure Read v3.2 JSON이 필요합니다.')
    sources = result.get('analyzeResult', {}).get('readResults')
    if not isinstance(sources, list):
        raise ValueError('Azure Read 결과의 readResults 목록이 없습니다.')
    pages = []
    for index, source in enumerate(sources, 1):
        width = float(source['width'])
        if not math.isfinite(width) or width <= 0:
            raise ValueError('페이지 너비가 올바르지 않습니다.')
        height = float(source.get('height', 0))
        if not math.isfinite(height) or height < 0:
            raise ValueError('페이지 높이가 올바르지 않습니다.')
        items = []
        for line_index, original_line in enumerate(source.get('lines', []), 1):
            line = dict(original_line)
            line['source_id'] = f'{index}:line:{line_index}'
            if not line.get('text', '').strip():
                continue
            box = line.get('boundingBox', [])
            if len(box) != 8 or not all(isinstance(v, (int, float)) and math.isfinite(v) for v in box):
                raise ValueError('줄 좌표가 올바르지 않습니다.')
            x, y = sum(box[::2]) / 4, sum(box[1::2]) / 4
            w, h = max(box[::2])-min(box[::2]), max(box[1::2])-min(box[1::2])
            items.append((x, y, w, h, line))
        vertical_weight = sum(len(t[4]['text']) for t in items if t[3] > 1.5*t[2])
        horizontal_weight = sum(len(t[4]['text']) for t in items if t[2] > 1.5*t[3])
        mode = writing if writing != 'auto' else ('vertical' if vertical_weight > horizontal_weight else 'horizontal')
        order = page_order if page_order != 'auto' else ('rtl' if mode == 'vertical' else 'ltr')
        boundary = (split if split is not None else 0.5) * width
        main_items = [t for t in items if (t[3] > 1.5*t[2] if mode == 'vertical' else t[2] > 1.5*t[3]) and len(t[4]['text'].strip()) >= 4]
        centers = sorted(t[0] for t in (main_items or items))
        candidates = [(centers[i]-centers[i-1], i) for i in range(3, len(centers)-2)]
        detected_spread = False
        if candidates:
            gap, i = max(candidates)
            positive_gaps = [b-a for a,b in zip(centers, centers[1:]) if b-a > width*0.005]
            normal_gap = median(positive_gaps) if positive_gaps else width
            detected_spread = gap > width*0.18 if mode == 'horizontal' else (gap > width*0.05 and gap > normal_gap*2.2)
            if detected_spread and split is None:
                boundary = (centers[i]+centers[i-1])/2
        use_single = single or layout == 'single' or (layout == 'auto' and split is None and not detected_spread)
        sides = ['single'] if use_single else (['right','left'] if order == 'rtl' else ['left','right'])
        groups = {side: [] for side in sides}
        for item in items:
            side = 'single' if use_single else ('left' if item[0] < boundary else 'right')
            groups[side].append(item)
        for side, group in groups.items():
            if mode == 'vertical':
                # Cluster fragments from the same column despite small x jitter,
                # then top-to-bottom; whole columns themselves go right-to-left.
                columns = []
                typical_width = median([t[2] for t in group if t[3] > t[2]]) if any(t[3] > t[2] for t in group) else 1
                tolerance = max(1e-6, typical_width*0.6)
                for item in sorted(group, key=lambda t: -t[0]):
                    column = next((c for c in columns if abs(median(t[0] for t in c)-item[0]) <= tolerance), None)
                    if column is None:
                        columns.append([item])
                    else:
                        column.append(item)
                columns.sort(key=lambda c: -median(t[0] for t in c))
                ordered = [t for c in columns for t in sorted(c, key=lambda t: t[1])]
            else:
                ordered = sorted(group, key=lambda t: (t[1], t[0]))
            lines = [t[4] for t in ordered]
            review = []
            if writing == 'auto' or (layout == 'auto' and not single and split is None):
                review.append({'type': 'layout_auto', 'message': '자동 판정된 쓰기 방향과 페이지 구분을 이미지와 비교하세요.'})
            if mode == 'vertical':
                review.append({'type': 'vertical_layout_check', 'message': '후리가나·가로 제목·각주가 섞이면 순서를 확인하세요.'})
            pages.append({'page_id': f'{index}_{side}', 'text': '\n'.join(l['text'] for l in lines),
                          'lines': lines, 'layout': 'single' if use_single else 'spread',
                          'writing': mode, 'page_order': order, 'language': language,
                          'split': boundary/width, 'width': width, 'height': height,
                          'page_bounds': [0 if use_single or side == 'left' else boundary, 0, width if use_single or side == 'right' else boundary, height],
                          'layout_review': review})
    return pages


def main():
    import argparse
    import json
    import os
    from pathlib import Path
    if __package__:
        from .text_cleanup import clean_pages, review_report
    else:
        from text_cleanup import clean_pages, review_report

    parser = argparse.ArgumentParser(description='가로쓰기 / 일본어 세로쓰기 책 OCR 및 정제')
    parser.add_argument('input', type=Path, help='책 이미지 또는 저장된 *_raw.json')
    parser.add_argument('--single', action='store_true', help='호환용 옵션. 모든 입력은 한 페이지 정책으로 검사합니다.')
    parser.add_argument('--split', type=float, default=None, help='좌우 경계 비율 수동 지정')
    parser.add_argument('--layout', choices=['auto', 'single'], default='single')
    parser.add_argument('--writing', choices=['auto', 'horizontal', 'vertical'], default='auto')
    parser.add_argument('--page-order', choices=['auto', 'ltr', 'rtl'], default='auto')
    parser.add_argument('--language', choices=['auto', 'en', 'ja', 'ko'], default='auto', help='정제 언어; Azure OCR에는 언어를 강제하지 않음')
    parser.add_argument('--join-word', action='append', default=[], help='붙여 쓸 것으로 확인한 단어. 반복 지정 가능')
    parser.add_argument('--output-dir', type=Path, help='기본: 입력 파일 옆 outputs 폴더')
    args = parser.parse_args()
    if args.split is not None:
        parser.error('한 페이지 정책에서는 --split을 사용할 수 없습니다.')
    if not args.input.is_file():
        parser.error(f'입력 파일이 없습니다: {args.input}')

    parent = args.input.resolve().parent
    out = args.output_dir or (parent if parent.name == 'outputs' else parent / 'outputs')
    out.mkdir(parents=True, exist_ok=True)
    prefix = out / f'{args.input.stem}_{time.time_ns()}'

    def save(suffix, content):
        path = prefix.with_name(prefix.name + suffix)
        if not isinstance(content, str):
            content = json.dumps(content, ensure_ascii=False, indent=2)
        path.write_text(content, encoding='utf-8')
        print('저장:', path)

    if args.input.suffix.lower() == '.json':
        raw = json.loads(args.input.read_text(encoding='utf-8-sig'))
        print('저장된 OCR 결과 사용 (Azure 재호출 없음)')
    else:
        try:
            from dotenv import load_dotenv
            import requests  # 설치 확인. JSON 재처리에는 필요하지 않음.
        except ImportError:
            raise OCRError('DEPENDENCIES_MISSING') from None
        load_dotenv(Path(__file__).resolve().parent / '.env')
        endpoint = os.getenv('AZURE_VISION_ENDPOINT', '')
        key = os.getenv('AZURE_VISION_KEY', '')
        print('이미지 전송 및 OCR 처리 중:', args.input.name)
        try:
            raw = extract(args.input, endpoint, key)
        except OCRError as error:
            if hasattr(error, 'raw_result'):
                save('_raw.json', error.raw_result)
            save('_error.json', error.as_dict())
            raise
    # 정렬/정제에 실패해도 OCR 원본을 남겨 재호출 비용을 피한다.
    save('_raw.json', raw)
    try:
        quality = validate_single_page(raw)
    except OCRError as error:
        save('_error.json', error.as_dict())
        raise
    save('_quality.json', quality)
    pages = arrange_pages(raw, single=True, layout='single', writing=args.writing,
                          page_order=args.page_order, language=args.language)
    save('_ordered.json', {'schema_version': 3, 'pages': pages,
                           'layout': 'single',
                           'split': args.split})
    save('_ordered.txt', '\n\n'.join(p['text'] for p in pages))
    for p in pages:
        print('판정:', p['page_id'], p['writing'], p['page_order'])
    cleaned = clean_pages(pages, args.join_word)
    save('_cleaned.txt', cleaned['cleaned_text'])
    save('_cleanup.json', cleaned)
    save('_body.txt', cleaned['body_text'])
    save('_review.txt', review_report(cleaned))
    print('\n===== 정제 결과 (판정된 읽기 순서) =====\n')
    print(cleaned['cleaned_text'] or '(인식된 본문이 없습니다.)')
    print('\n상태:', cleaned['status'])
    print('검토 후보:', cleaned['review_count'], '(오류 개수가 아닙니다)')
    print('처리 안내:', cleaned['info_count'])
    print('자동 수정:', cleaned['change_count'])
    if not cleaned['dictionary_available']:
        print('안내: wordfreq를 설치하면 영어 단어 빈도 기반 연결도 사용합니다. pip install wordfreq')


if __name__ == '__main__':
    try:
        main()
    except OCRError as error:
        messages = {
            **RETAKE_MESSAGES,
            'IMAGE_INVALID': '이미지 파일이 손상되었거나 지원하지 않는 형식입니다.',
            'OCR_CONFIG_ERROR': '.env의 AZURE_VISION_ENDPOINT와 AZURE_VISION_KEY를 확인하세요.',
            'OCR_HTTP_401': 'Azure 키 또는 엔드포인트가 맞는지 확인하세요.',
            'OCR_HTTP_403': 'Azure 리소스 접근 권한과 네트워크 설정을 확인하세요.',
            'OCR_HTTP_429': '요청 한도에 도달했습니다. 잠시 후 재시도하세요.',
            'OCR_TIMEOUT': 'OCR 대기 시간이 초과되었습니다.',
            'OCR_CONNECTION_ERROR': 'Azure 연결에 실패했습니다. 인터넷 연결을 확인하세요.',
            'DEPENDENCIES_MISSING': '실행할 Python에 requests, python-dotenv, Pillow를 설치하세요.',
        }
        raise SystemExit(messages.get(error.code, f'OCR 처리 실패: {error.code}')) from None
    except (OSError, UnicodeError, ValueError, KeyError, TypeError, AttributeError) as error:
        raise SystemExit(f'파일 또는 OCR 데이터 처리 실패: {error}') from None