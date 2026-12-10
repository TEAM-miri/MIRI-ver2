"""AI-04. Supply only authorized current paragraphs from the selected book."""
import argparse
import json
import math
import os
from pathlib import Path
from urllib.error import URLError
from urllib.request import Request, urlopen

if __package__:
    from .local_ai import generate
    from .text_tools import segment_text
else:
    from local_ai import generate
    from text_tools import segment_text

MODEL = 'qwen3-embedding:0.6b'
DIM = 1024
INSTRUCTION = 'Instruct: Retrieve book passages that directly answer the question.\nQuery: '


def embed(texts):
    url = os.getenv('MIRI_OLLAMA_URL', 'http://127.0.0.1:11434').rstrip('/')
    body = dict(model=MODEL, input=texts, truncate=False)
    request = Request(url + '/api/embed', json.dumps(body).encode(),
                      {'Content-Type': 'application/json'})
    with urlopen(request, timeout=120) as response:
        vectors = json.load(response)['embeddings']
    if len(vectors) != len(texts):
        raise ValueError('AI_INVALID_EMBEDDING_COUNT')
    normalized = []
    for vector in vectors:
        if len(vector) != DIM or not all(type(x) in (int, float) and math.isfinite(x) for x in vector):
            raise ValueError('AI_INVALID_EMBEDDING')
        norm = math.hypot(*vector)
        if not norm or not math.isfinite(norm):
            raise ValueError('AI_INVALID_EMBEDDING_NORM')
        normalized.append([x / norm for x in vector])
    return normalized


def query_vector(question):
    if not question.strip():
        raise ValueError('AI_EMPTY_QUESTION')
    return embed([INSTRUCTION + question])[0]


def answer_from_hits(question, hits, *, language='ko'):
    """Hits must be authorized, ready, current and sorted by descending score.
    DB rows carry source_id, page, text. Page labels come only from these rows.
    """
    selected = {}
    budget = int(os.getenv('MIRI_MAX_INPUT_CHARS', '12000')) - len(question)
    for hit in hits:
        sid = str(hit['source_id'])
        if sid in selected:
            raise ValueError('AI_DUPLICATE_SOURCE_ID')
        if not sid.strip() or not hit['text'].strip() or hit['page'] is None:
            raise ValueError('AI_INVALID_PASSAGE')
        if len(hit['text']) <= budget:
            selected[sid] = hit
            budget -= len(hit['text'])
    try:
        response = generate('answer', question, meaning_language=language,
                            passages={sid: hit['text'] for sid, hit in selected.items()})
    except (OSError, ValueError, KeyError, TypeError) as exc:
        raise RuntimeError('AI_ANSWER_FAILED') from exc
    response['sources'] = [{k: selected[sid][k] for k in ('source_id', 'page', 'text')}
                           for sid in dict.fromkeys(response['source_ids'])]
    return response


def index_page(client, page_id, confirmed_text):
    """Use the page_id and confirmed text from the same register_book_page call."""
    paragraphs = [part['text'] for part in segment_text(confirmed_text)]
    if not paragraphs:
        raise ValueError('EMPTY_TEXT')
    chunks = []
    for start in range(0, len(paragraphs), 32):
        batch = paragraphs[start:start + 32]
        for index, (content, vector) in enumerate(zip(batch, embed(batch)), start):
            chunks.append(dict(chunk_index=index, content=content, embedding=vector))
    return client.rpc('save_page_chunks', dict(p_page_id=str(page_id), p_embed_model=MODEL,
                                               p_chunks=chunks)).execute().data


def ask_book(client, book_id, question, language='ko'):
    """Pass a request-scoped synchronous Supabase client authenticated as the reader."""
    params = dict(p_book_id=str(book_id), p_embed_model=MODEL)
    pages = client.rpc('get_book_pages', params).execute().data
    pending = [p['page_number'] for p in pages if not p['indexed']]
    rows = []
    if any(p['indexed'] for p in pages):
        search = dict(params, p_query_embedding=query_vector(question), p_match_count=3)
        rows = client.rpc('match_book_paragraphs', search).execute().data
    hits = [dict(source_id=str(row['paragraph_id']), page=row['page_number'], text=row['content'])
            for row in rows]
    result = answer_from_hits(question, hits, language=language)
    by_id = {str(row['paragraph_id']): row for row in rows}
    for source in result['sources']:
        row = by_id[source['source_id']]
        source.update(paragraph_id=row['paragraph_id'], page_id=row['page_id'],
                      version=row['version'], chunk_index=row['chunk_index'])
    result['metadata']['pending_pages'] = pending
    if pending and not result['source_ids']:
        result['metadata']['status'] = 'index_pending'
    return result


def demo(args):
    hits = []
    pages = set()
    for page, filename in args.page:
        page = int(page)
        if page < 1 or page in pages:
            raise ValueError('AI_INVALID_OR_DUPLICATE_PAGE')
        pages.add(page)
        source = Path(filename).read_text(encoding='utf-8-sig')
        for part in segment_text(source):
            hits.append(dict(source_id=f"{page}-{part['source_id']}", page=page, text=part['text']))
    if not hits:
        raise ValueError('AI_EMPTY_SOURCE')
    question = args.question.strip()
    query = query_vector(question)
    for start in range(0, len(hits), 32):
        batch = hits[start:start+32]
        vectors = embed([hit['text'] for hit in batch])
        for hit, vector in zip(batch, vectors):
            hit['score'] = sum(a*b for a,b in zip(query, vector))
    top = sorted(hits, key=lambda h: -h['score'])[:3]
    result = answer_from_hits(question, top, language=args.language)
    return dict(book_id=args.book, embedding_model=MODEL, dimensions=DIM,
                retrieved=[{k:h[k] for k in ('source_id','page','score')} for h in top], **result)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description='Local test using confirmed pages of ONE book')
    parser.add_argument('--book', required=True)
    parser.add_argument('--page', nargs=2, action='append', required=True, metavar=('PAGE','FILE'))
    parser.add_argument('--question', required=True)
    parser.add_argument('--language', choices=['ko','en','ja'], default='ko')
    try:
        print(json.dumps(demo(parser.parse_args()), ensure_ascii=False, indent=2))
    except (URLError, RuntimeError, OSError, ValueError) as exc:
        raise SystemExit(str(exc)) from None
