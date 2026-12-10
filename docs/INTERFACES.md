# 모듈 간 인터페이스

## 앱과 FastAPI

업로드는 `multipart/form-data`를 사용합니다. 사용자 API에는 `Authorization: Bearer <access_token>`을 보냅니다. 앱의 실제 서버 모드는 같은 Supabase 프로젝트의 인증 세션을 사용합니다.

| 기능 | 경로 |
| --- | --- |
| 서버 상태 | `GET /health` |
| 동기 이미지 분석 | `POST /api/v1/scan` |
| 비동기 분석 작업 | `POST /api/v1/jobs`, `GET /api/v1/jobs/{job_id}` |
| 기존 페이지·단어장 | `POST /api/v1/pages`, `POST /api/v1/pages/{page_id}/vocabulary`, `GET /api/v1/vocabulary/{list_id}`, `POST /api/v1/vocabulary/{list_id}/save` |
| 페이지 요약·번역 | `POST /api/v1/text/summary`, `POST /api/v1/text/translation` |
| 책·페이지 | `GET/POST /api/v1/books`, `DELETE /api/v1/books/{book_id}`, `GET/POST /api/v1/books/{book_id}/pages` |
| 검색 색인·질문 | `POST /api/v1/books/{book_id}/pages/{page_id}/index`, `GET/POST /api/v1/books/{book_id}/questions` |
| 추천·복습·연속일 | `GET /api/v1/recommendations`, `GET /api/v1/reviews/due`, `GET /api/v1/study/streak` |
| 퀴즈 | `POST /api/v1/quiz`, `GET /api/v1/quiz/{attempt_id}`, `POST /api/v1/quiz/{attempt_id}/submissions`, `GET /api/v1/quiz-attempts` |

### 이미지 분석

- `file`은 JPEG·PNG·WebP 단일 이미지이며 최대 15 MiB, 2,500만 화소입니다. 앱에서 자르기를 했다면 최종 이미지만 전송합니다.
- `level` 기본 `beginner`, `word_count` 기본 10(1~20), `meaning_language` 기본 `ko`, `include_summary` 기본 `true`입니다. 원문 언어 `source_language`는 생략할 수 있습니다. 언어값은 `en`, `ko`, `ja`입니다.
- 동기 분석에서 책에 넣으려면 `book_id`와 `page_number`를 같이 보냅니다. 두 필드는 기존 `page_id`와 함께 보낼 수 없습니다. 작업 API는 `request_id`, `book_id`, `page_number`를 요구하며 접수 시 HTTP 202를 반환합니다.
- 동기 응답의 `data`에는 `extracted_text`, `vocabulary`, `metadata`, `ocr_review_required`와 요약 관련 필드가 들어갑니다. 단어 항목은 `lemma`, `surface_form`, `reading`(null 허용), `context_meaning`, `example_sentence`, `source_context`를 반환하고, 제공되는 경우 `pos`, `source_offset`도 포함합니다.
- 생성한 뜻이 원문과 맞지 않아 보류되거나 요약 근거가 부족하면, 앱은 오류 또는 검토 상태를 그대로 표시합니다. 단어장을 생성한 뒤 저장 상태를 확정하는 요청은 별도입니다.

### 질문과 퀴즈 재요청

- 동일한 책·질문을 재전송할 때는 같은 질문 `request_id`를 사용할 수 있습니다. 질문이나 답변 언어가 바뀌면 새 ID를 사용합니다. 근거 없는 답변은 이력에 저장하지 않습니다.
- 퀴즈 답안 재전송에는 같은 `submission_id`와 같은 답안을 사용합니다. 서버는 이전 채점 결과를 반환해 복습 이력이 중복 반영되지 않도록 처리합니다.

## 백엔드, AI, DB의 경계

- FastAPI는 인증, 이미지·입력 확인과 오류 매핑을 처리합니다. AI 모듈은 OCR 결과 정제, 문맥 단어·예문 및 의미 검증, 요약과 질문 처리에 사용됩니다. 실제 서버의 AI 모델·환경 설정은 [통합 안내](INTEGRATION.md)를 참고합니다.
- Supabase RLS와 RPC가 사용자 데이터의 조회·저장 범위를 제한합니다. 책 검색은 사용자·책 ID와 최신 페이지 버전으로 범위를 정합니다. 퀴즈 생성 RPC의 서버 전용 키는 프론트에 전달하지 않습니다.

[이미지 분석 응답 모델](../backend/schemas.py) · [v2 연결 계약](../backend/V2_API_HANDOFF.md) · [DB RPC](../database/RPC.md)
