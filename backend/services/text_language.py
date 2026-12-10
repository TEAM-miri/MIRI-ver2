"""Conservative script check, not semantic validation or language detection."""
import re


def matches_requested_script(data, language):
    pattern = {'ko': r'[가-힣]', 'ja': r'[ぁ-ヺ一-鿿]', 'en': r'[A-Za-z]'}[language]
    texts = [row['text'] for field in ('summary_points', 'translation_segments') for row in data.get(field, [])]
    return all(re.search(pattern, text) for text in texts)
