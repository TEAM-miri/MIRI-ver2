# 책·페이지·RAG 연결 명세

확인한 원격 소스: `origin/YONG-RAG` 30e121f, `origin/feat/db-v2-rag` af8fa92.
DB 마이그레이션: `20261122124029_books_rag.sql`. 클라우드 마이그레이션은 이 작업에서 실행하지 않았다.

## AI 코드 반영

YONG-RAG의 rag_ai.py, local_ai.py, vocabulary_checks.py를 새 파일로 가져왔다.
기존 ai 파일과 로컬 변경사항은 덮어쓰지 않았다. 새 파일에는 패키지 상대 import,
Ollama URL의 `OLLAMA_BASE_URL` 대체 설정만 추가했다. 기존 vocabulary/text_tools와 함께 사용한다.
이후 Ollama 단어장 생성도 local_vocabulary.py를 통해 연결했다. 최신 호출 옵션은 LOCAL_LLM.md를 참고한다.

AI 함수는 동기형 `client.rpc(...).execute().data`를 요구한다. 백엔드는 AnyIO worker에서
실제 `index_page`/`ask_book`을 실행하고, RPC는 기존 비동기 Database에 연결한다.
사용자 JWT + publishable key를 그대로 사용하며 서비스 키/공유 사용자 세션을 사용하지 않는다.

## API

모든 경로는 사용자 Bearer JWT가 필요하다. 성공 응답은 `status: success`, `data: ...`이다.

| 메서드·경로 | 요청 | 결과 |
| --- | --- | --- |
| POST /api/v1/books | title, language(선택) | book_id |
| GET /api/v1/books/{book_id}/pages | 없음 | 최신 페이지 목록·indexed |
| POST /api/v1/books/{book_id}/pages | page_number, language, ocr_text, confirmed_text(선택), image_hash(선택) | page_id, version, content_hash, is_new |
| POST /api/v1/books/{book_id}/pages/{page_id}/index | 없음 | page_id, indexed, saved_count, is_new (새 저장은 dims 포함) |
| POST /api/v1/books/{book_id}/questions | question(1~2000자), meaning_language(ko/en/ja, 기본 ko) | book_id, answer, sources, metadata |

confirmed_text 생략 시 OCR 원문을 사용한다. 원문 확인 버튼은 필수가 아니다.
수정 시 페이지 등록 RPC를 다시 호출하고 반환된 새 page_id로 분석·색인한다.
색인 요청은 DB에 저장된 해당 버전 원문을 읽는다. 앱이 보낸 임의 원문으로 색인하지 않는다.
이미 색인된 최신 페이지는 재임베딩하지 않는다. 원문 버전이 달라지면 409로 재요청을 안내한다.
문단 길이 4000자/개수 500개 제한을 넘으면 422다. 임의로 자르지 않으며 AI 문단 분할 협의가 필요하다.

질문 응답 sources 필드: book_id, page_id, paragraph_id, page_number, version, chunk_index, content.
DB paragraph_id는 bigint이며 프론트 정밀도 손실을 피하기 위해 문자열로 반환한다.
출처의 원문·페이지 정보는 생성 결과가 아니라 검색 RPC 결과에서 다시 구성한다.
질문 생성 후 최신 페이지를 재조회하여 출처 버전 변경을 감지하면 409로 거부한다.
이는 응답 이후 발생하는 수정까지 잠그는 기능은 아니다.

`metadata.status`: ok / no_evidence / index_pending.
`metadata.pending_pages`에 미색인 페이지 번호를 담는다. 일부 페이지만 색인된 경우
답변이 있더라도 검색 범위가 불완전함을 화면에 표시해야 한다.

## 기존 스캔 연결

`POST /api/v1/scan` multipart에 선택적으로 `book_id`, `page_number`를 **함께** 보낼 수 있다.
기존 `page_id`와 동시에 전달하면 422다. OCR 후 register_book_page 호출, 저장된 원문 재조회,
단어장 생성, 해당 page_id에 요약 캐시 조회·저장 순으로 처리한다.
등록 정보는 `data.metadata.book_page`에 담긴다. 기존 호출자는 기존 흐름을 유지한다.
단어장 저장은 기존 `/api/v1/pages/{page_id}/vocabulary` 흐름을 사용한다.
색인은 위 index API로 별도 요청한다. index 실패가 기존 단어장 응답을 지우지 않는다.

## 실행 설정과 검증 한계

```dotenv
MIRI_OLLAMA_URL=http://127.0.0.1:11434
MIRI_MODEL=qwen3.5:4b
MIRI_MAX_INPUT_CHARS=12000
MIRI_MAX_TOKENS=2048
MIRI_CONTEXT=8192
```

RAG는 MIRI_OLLAMA_URL 우선, 없으면 OLLAMA_BASE_URL을 사용한다.
임베딩 모델은 AI 계약대로 qwen3-embedding:0.6b, 1024차원이다.
기존 단어장/요약의 LLM_PROVIDER·OLLAMA_MODEL 설정은 별도이므로 두 모델 설정을 맞춰야 한다.

기존 로컬 추론 대기열을 공유한다. AI 동기 HTTP 코드는 개별 호출에 120초 제한을 사용한다.
작업을 취소해도 worker가 끝나기 전에 GPU 슬롯을 반환하지 않는다. 따라서 기존 비동기
OLLAMA_TIMEOUT_SECONDS가 RAG 전체 실행 제한을 뜻하지 않는다. 강제 전체 취소가 필요하면
AI 비동기 전송 또는 별도 worker 작업 제어가 필요하다. 여러 worker는 GPU 한도를 공유하지 않는다.

새 jobs/퀴즈 RPC가 없어 `/jobs` 및 새 퀴즈 저장 API는 제공하지 않는다. 질문 이력 저장도 미연결이다.
DB RPC.md는 v1 내용이 남아 있어 신규 규격은 실제 v2 SQL을 기준으로 확인했다.

테스트: `python -m pytest tests/test_book_rag.py -q` 및 전체 `python -m pytest -q`.
모의 Supabase HTTP와 모의 Ollama HTTP로 실제 AI index_page/ask_book 경로를 실행한다.
실제 장비의 모델 품질·성능, 실제 DB RLS는 별도 사용자 JWT로 실환경 검증해야 한다.
2026-11-24 실제 Ollama·Supabase 연결 및 웹 저장·재조회까지 확인했다. 최신 상태와 남은 기능은 REQUIREMENTS_PROGRESS.md를 참고한다.
