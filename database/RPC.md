# DB RPC 함수 명세

담당: 비에리 · 보안 수정: 이상민 (rpc_hardening) · 최종 수정: 2026-11-24

적용된 마이그레이션 (Supabase Pre-Miri에 모두 적용됨):

1. `20261016034206_init.sql` — 스키마 v0.3
2. `20261016054854_rpc_functions.sql` — RPC 함수 5개
3. `20261019090000_rpc_hardening.sql` — 사용자별 캐시, 입력 검증, 동시 요청 처리
4. `20261021033701_default_level_beginner.sql` — 기본 레벨 beginner
5. `20261021113846_page_text_results.sql` — 번역·요약 저장 (⑥ ⑦)
6. `20261021125245_security_index_fixes.sql` — 트리거 함수 API 호출 차단, 외래키 인덱스 (Supabase advisor)
7. `20261021130852_error_logs.sql` — 실패 로그 (⑧)
8. `20261022164917_error_logs_source.sql` — 실패 로그를 백엔드·프론트·AI 모두 사용 (source 컬럼)
9. `20261122124029_books_rag.sql` — v2: 책·페이지 번호·원문 버전, RAG 문단 저장과 검색 (⑨–⑬, pgvector)
10. `20261124112809_quiz_jobs.sql` — v2: 분석 작업, 퀴즈·채점, 복습 이력, 책 삭제 시 단어 이력 정리 (⑭–⑯, ⑱–㉑)
11. `20261124141615_words_qa.sql` — v2: 품사·원문 위치, 학습 언어, 질의응답 기록, 학습 연속일, 중단 작업 정리 (⑰, ㉒–㉕)

## 기본 규칙

- 모든 쓰기는 아래 함수로만 합니다. 테이블 직접 insert는 거부됩니다. (예외: 책 이름 변경·삭제, 프로필 설정 수정, 단어장·페이지 삭제는 테이블에서 직접)
- **사용자 JWT로 호출합니다** (익명 로그인 사용자도 가능). anon 키만으로는 호출할 수 없습니다.
- **예외 — service_role 전용 함수 2개**: `create_quiz`(⑱), `expire_stale_analysis_jobs`(⑰). 정답 등록과 전체 사용자 정리는 사용자 JWT로 할 수 없습니다. service_role 키는 **백엔드 서버 환경변수에만** 두고, 앱·저장소·로그에는 절대 넣지 않습니다.
- 각 함수 호출은 하나의 트랜잭션입니다. 오류가 나면 아무것도 저장되지 않습니다.
- 모든 함수가 내부에서 `auth.uid()`로 소유권을 확인합니다. 다른 사용자의 page_id·list_id는 사용할 수 없습니다.
- 파라미터 이름은 모두 `p_`로 시작합니다.

```js
// 백엔드: anon(publishable) 키 + 사용자 토큰을 헤더에
const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
  global: { headers: { Authorization: `Bearer ${userAccessToken}` } },
})
const { data, error } = await supabase.rpc('upsert_source_page', {
  p_language: 'en', p_ocr_text: ocr, p_confirmed_text: checked, p_image_hash: hash,
})
```

### 버전 확인

`db_contract_version()` → `2`. 백엔드는 쓰기 전에 이 값을 확인하고, 함수가 없거나 값이 다르면 503을 반환합니다.
⑥ 이후 v2까지 함수·컬럼을 추가만 했고 기존 함수의 입력·반환은 바뀌지 않았으므로 버전은 2 그대로입니다. (② ④는 내부 동작만 바뀌었습니다: 책 페이지 지원, 품사·원문 위치 저장)

## 전체 흐름

```
업로드 → ① find_page_by_image ─ 있음 → OCR 생략
              │ 없음
              ↓
           OCR → 사용자 확인 → ② upsert_source_page
              ↓
         ③ get_cached_generation ─ cache_hit → LLM 생략
              │ 없음 (반환된 설정값으로 LLM 호출)
              ↓
           LLM → ④ create_vocab_list → 화면 표시 → 저장 버튼 → ⑤ save_vocab_list

번역·요약 (페이지 단위, 단어장과 별도):
   ② 이후 → ⑥ get_cached_text_result ─ cache_hit → LLM 생략
                    │ 없음
                    ↓
                 번역·요약 LLM 성공 → ⑦ save_text_result

어느 단계든 실패하면 (별도 호출) → ⑧ log_error
```

### v2 흐름 (책 단위, 자동 분석)

```
책 선택/생성 → ⑨ create_book
촬영 → ⑭ create_analysis_job (request_id, book_id) → job_id
     → OCR → ⑩ register_book_page (OCR 텍스트를 confirmed_text로) → page_id
     → ⑮ update_analysis_job(running, stage, page_id)  ← 단계마다, 오래 걸리면 몇 분마다
     → ③ ④ 단어장 (pos·source_offset 포함)  → ⑦ 요약
     → 문단 임베딩 → ⑪ save_page_chunks
     → ⑮ update_analysis_job(done, result)       실패 시 ⑮(failed, error_code) + ⑧ log_error
앱 화면 복원 → ⑯ get_analysis_job(job_id)

원문 수정 → ⑩ register_book_page (같은 page_number) → 새 버전 page_id → 다시 분석·색인
질문 → 질문 임베딩 → ⑫ match_book_paragraphs → LLM 답변 → ㉒ save_qa_log
퀴즈 → (백엔드, service_role) ⑱ create_quiz → ⑲ get_quiz → ⑳ submit_quiz (전체 1번)
복습 → ㉑ get_review_words · 연속일 ㉕ get_study_streak
```

## ① find_page_by_image — OCR 전에 호출

| 파라미터 | 타입 | 필수 | 설명 |
| --- | --- | --- | --- |
| p_image_hash | text | O | 업로드 파일의 SHA-256 (16진수 64자) |

반환: 0행 또는 1행 `{ page_id, language, ocr_text, confirmed_text, content_hash }`
→ 1행이면 OCR을 건너뛰고 이 페이지를 사용합니다. 같은 사용자의 같은 파일만 찾습니다.
→ 페이지당 image_hash는 하나만 저장합니다 (같은 본문의 다른 촬영본은 기억하지 않음).
→ 같은 파일이 여러 행에 있으면(책 페이지의 여러 버전 등) 가장 최근 행을 반환합니다. 책·페이지 번호는 반환하지 않으므로, 책 페이지는 ⑬ get_book_pages로 확인하세요.

## ② upsert_source_page — OCR과 사용자 확인 후 호출

| 파라미터 | 타입 | 필수 | 설명 |
| --- | --- | --- | --- |
| p_language | text | O | 본문 언어: `en` / `ko` / `ja` |
| p_ocr_text | text |  | OCR 원본, 최대 15,000자 (없으면 confirmed_text로 저장) |
| p_confirmed_text | text | O | 사용자가 확인·수정한 본문, 최대 15,000자 |
| p_image_hash | text |  | 파일 해시 (다음 업로드 때 OCR 생략용) |

반환: `{ page_id, content_hash, is_new }`
→ 같은 사용자가 같은 본문(공백·줄바꿈 차이 무시)을 다시 올리면 기존 page_id, `is_new = false`.
→ 같은 본문을 **다른 언어**로 등록하면 `LANGUAGE_MISMATCH`.
→ v1 방식(책 없는 페이지)입니다. **v2 책 페이지는 ⑩ register_book_page를 사용합니다.** 같은 본문 중복 확인은 책 없는 페이지끼리만 합니다 (같은 본문이 다른 책에 있어도 됨).

## ③ get_cached_generation — LLM 호출 전에 호출

| 파라미터 | 타입 | 필수 | 설명 |
| --- | --- | --- | --- |
| p_page_id | uuid | O | ②에서 받은 page_id |
| p_llm_model | text | O | 사용할 모델명 (최대 200자) |
| p_prompt_version | text | O | 프롬프트 버전 (최대 200자) |
| p_meaning_language | text |  | 뜻 언어 `en`/`ko`/`ja` (없으면 사용자 설정, 기본 `ko`) |
| p_level | text |  | `beginner`/`intermediate`/`advanced` (없으면 사용자 설정, 기본 `beginner`) |
| p_requested_count | int |  | 1~50 (없으면 사용자 설정, 기본 10) |

반환 (항상 1행): `{ cache_hit, generation_id, entries, language, meaning_language, level, requested_count }`
- `cache_hit = true` → `entries`가 결과입니다. LLM을 호출하지 않고 ④로 갑니다.
- `cache_hit = false` → **반환된** `language`, `meaning_language`, `level`, `requested_count`로 LLM을 호출합니다 (기본값이 이미 적용된 값).
- **캐시는 사용자별입니다.** 다른 사용자가 같은 본문으로 만든 결과는 재사용하지 않습니다 (사용자가 제출한 데이터가 다른 사용자에게 퍼지지 않도록).

캐시 재사용 조건 — 아래가 모두 같을 때:
`사용자 + 본문(정규화 후 해시) + 본문 언어 + 뜻 언어 + 레벨 + 단어 수 + 모델명 + 프롬프트 버전`

레벨은 `beginner / intermediate / advanced`만 사용합니다 (N1~N5, CEFR, TOPIK 등급은 받지 않음).
AI에 보내는 값, AI 결과의 `metadata.level`, DB에 보내는 `p_level`은 변환 없이 같아야 합니다 (캐시 기준).
언어별 해석은 AI 쪽 `ai/docs/LEVEL_CONTRACT.md` 참고 (예: 일본어 beginner ≈ N5~N4).

## ④ create_vocab_list — LLM 응답 후 (또는 cache_hit 후) 호출

| 파라미터 | 타입 | 필수 | 설명 |
| --- | --- | --- | --- |
| p_page_id | uuid | O | page_id |
| p_llm_model | text | O | ③과 같은 값 |
| p_prompt_version | text | O | ③과 같은 값 |
| p_entries | jsonb | 캐시 미스 시 O | LLM 출력 배열 (아래 형식), 최대 50개. 캐시 히트면 무시됨 |
| p_meaning_language | text |  | ③과 같은 값 |
| p_level | text |  | ③과 같은 값 |
| p_requested_count | int |  | ③과 같은 값 |
| p_title | text |  | 단어장 이름 (없으면 "날짜 단어장") |

`p_entries` 형식 (AI v1.1.1 확정, `ai/vocabulary.py`의 `vocabulary` 배열 그대로):
```json
[
  { "lemma": "歩く", "reading": "あるく", "surface_form": "歩きました",
    "context_meaning": "걷다", "example_sentence": "昨日、公園を歩きました。",
    "source_context": "昨日、公園を歩きました。" }
]
```
- `example_sentence`는 본문 원문 문장입니다 (= `source_context`). AI v1.1부터 새 예문을 만들지 않습니다.
- `source_context`는 보내도 되지만 저장하지 않습니다 (`example_sentence`와 같은 값).
- 모델명·프롬프트 버전: AI 결과의 `metadata.model`, `metadata.prompt_version` (현재 `miri-vocab-1.1.1`).
- 필수 (문자열, 공백만 있으면 안 됨): `lemma`, `surface_form`, `context_meaning`, `example_sentence`
- `reading`: 일본어만, 문자열 또는 null (다른 언어는 무시됨)
- `meaning_check`: 보내도 **항상 `unchecked`로 저장**됩니다. 사용자가 보낸 값은 검증 결과로 신뢰하지 않습니다.
- `pos` (v2, 선택): 품사. 문자열 최대 30자 또는 null. 소문자로 저장됩니다. **영어 소문자로 통일** (`noun`, `verb`, `adjective`, `adverb` …)
- `source_offset` (v2, 선택): `confirmed_text`에서 `surface_form`이 시작하는 위치. 0부터, **유니코드 문자 단위** (= Python 문자열 인덱스. JS 인덱스는 이모지 등에서 다를 수 있음)
  - DB가 그 위치의 글자가 실제 `surface_form`인지 확인합니다(대소문자 무시). 맞으면 그대로, 틀리거나 안 보내면 원문에서 **처음 나오는 위치**로 저장, 원문에 없으면 null.
  - `position`은 그대로 **화면 표시 순서**이고, 원문 위치는 `source_offset`으로 따로 저장합니다.
  - pos·source_offset이 없던 예전 캐시 결과는 pos = null, 위치는 DB가 계산합니다.

DB가 자동으로 처리: lemma 소문자·공백 정리, 같은 lemma(+reading) 중복 제거(첫 항목 유지), `requested_count`보다 많으면 자름(나머지도 형식 검증은 함), 예문이 본문에 있는지(`in_source`) 계산.
**필수 필드가 하나라도 잘못되면 전체 오류, 아무것도 저장되지 않습니다.**

반환: `{ list_id, generation_id, entry_count, cache_hit }`
→ 같은 페이지·같은 결과로 다시 호출하면 기존 list_id를 반환합니다 (중복 생성 없음).
→ 같은 페이지에 동시 요청이 와도 단어장은 하나만 만들어집니다 (페이지 잠금).
→ 생성된 단어장은 아직 **미저장** 상태입니다 (내 단어장 목록에 안 보임).

## ⑤ save_vocab_list — 사용자가 저장 버튼을 누를 때

| 파라미터 | 타입 | 필수 | 설명 |
| --- | --- | --- | --- |
| p_list_id | uuid | O | ④에서 받은 list_id |
| p_title | text |  | 이름 변경 (없으면 유지) |

반환: `{ list_id, title, saved_at }` · 다시 저장해도 처음 저장 시각은 유지됩니다.

## ⑥ get_cached_text_result — 번역·요약 LLM 호출 전에 호출

번역·요약은 **페이지 단위**입니다. 레벨·단어 수와 관계없으므로, 같은 페이지로 단어장을 다른 레벨로 다시 만들어도 번역·요약은 다시 만들 필요가 없습니다.

| 파라미터 | 타입 | 필수 | 설명 |
| --- | --- | --- | --- |
| p_page_id | uuid | O | page_id |
| p_task | text | O | `translate` / `summarize` / `both` |
| p_llm_model | text | O | 모델명 |
| p_prompt_version | text | O | 번역·요약 프롬프트 버전 (현재 `miri-text-1.0.0`) |
| p_target_language | text |  | 번역·요약 언어 (없으면 사용자의 뜻 언어, 기본 `ko`) |

반환 (항상 1행): `{ cache_hit, result_id, translation, summary, details, status, target_language }`
- `cache_hit = true` → 저장된 결과를 사용하고 LLM을 호출하지 않습니다.
- 캐시도 사용자별입니다.

## ⑦ save_text_result — 번역·요약 LLM 성공 후 호출

| 파라미터 | 타입 | 필수 | 설명 |
| --- | --- | --- | --- |
| p_page_id | uuid | O | page_id |
| p_task | text | O | `translate` / `summarize` / `both` |
| p_llm_model | text | O | ⑥과 같은 값 |
| p_prompt_version | text | O | ⑥과 같은 값 |
| p_status | text | O | `ok` / `needs_review` (AI 결과의 `metadata.status`) |
| p_translation | text | translate·both 시 O | 전체 번역 (최대 60,000자) |
| p_summary | text | summarize·both 시 O | 요약 (최대 10,000자) |
| p_details | jsonb |  | `translation_segments`, `summary_points`, `source_segments`, `warnings` 등 (객체, 최대 500KB) |
| p_target_language | text |  | ⑥과 같은 값 |

반환: `{ result_id, is_new }` · 같은 조건으로 이미 저장돼 있으면 기존 행을 반환하고 덮어쓰지 않습니다 (`is_new = false`).
- **오류·시간 초과 결과는 저장하지 않습니다.** `p_status`는 `ok` / `needs_review`만 받습니다.
- task와 내용이 맞아야 합니다: translate는 번역만, summarize는 요약만, both는 둘 다.
- `needs_review`(OCR 불확실 등)는 저장하되, 앱에서 `details.warnings`를 함께 보여주세요.
- `reading_pipeline`(단어장 + 요약) 결과의 요약은 `p_task = 'summarize'`, `p_summary = summary`, `p_status = summary_metadata.status`, `p_details`에 `summary_points`, `summary_source_segments`, `summary_warnings`를 넣습니다. 단어장 상태(`metadata.status`)가 아니라 `summary_metadata.status`를 써야 합니다. 이 값이 `error` / `disabled` / `no_text`면 저장하지 않습니다.

AI 결과 → 파라미터 매핑 (`ai/text_tools.py`, task=both):
`translation → p_translation`, `summary → p_summary`, `metadata.status → p_status`,
`{translation_segments, summary_points, source_segments, warnings} → p_details`

## ⑧ log_error — 단계가 실패한 뒤 호출 (실패 로그)

| 파라미터 | 타입 | 필수 | 설명 |
| --- | --- | --- | --- |
| p_stage | text | O | `ocr` / `vocab_llm` / `text_llm` / `meaning_check` / `db_save` / `app` / `network` / `other` |
| p_error_code | text | O | 짧은 코드 (최대 100자). 예: `TIMEOUT`, `INVALID_JSON`, `RATE_LIMITED`, DB 오류면 오류 메시지 그대로 (`PAGE_NOT_FOUND` 등) |
| p_error_message | text |  | 짧은 설명. 2,000자 초과분은 잘림 |
| p_page_id | uuid |  | 관련 페이지 (본인 페이지만). OCR 실패처럼 페이지가 없으면 생략 |
| p_llm_model | text |  | LLM 단계면 모델명 |
| p_prompt_version | text |  | LLM 단계면 프롬프트 버전 |
| p_details | jsonb |  | 기술 정보 객체. 예: `{"http_status":429,"retry":2,"duration_ms":30000}`. 20KB 초과면 버리고 `{"details_dropped":true}` 저장 |
| p_source | text |  | 보낸 파트: `backend`(기본) / `frontend` / `ai` |

stage 고르는 법: OCR 실패 `ocr`, 단어장 LLM `vocab_llm`, 번역·요약 LLM `text_llm`, 의미 검사 `meaning_check`, DB 함수 오류 `db_save`, 앱 화면에서 잡은 오류 `app`, 요청이 서버에 닿지 않음·시간 초과 `network`, 그 밖 `other`.

반환: 로그 id. 같은 사용자가 (모든 source 합쳐서) 1분에 30개를 넘게 보내면 저장하지 않고 `null`을 반환합니다 (오류 아님).
- **실패한 함수는 스스로 로그를 남길 수 없습니다.** 오류가 나면 그 호출 전체가 rollback되기 때문입니다. 백엔드가 오류를 잡은 뒤 ⑧을 **별도 호출**로 보내야 합니다.
- ⑧ 호출도 try/except 안에서 하세요. 로그 저장 실패가 사용자 요청을 실패시키면 안 됩니다.
- 성공은 기록하지 않습니다. 실패만 기록합니다.
- **본문·번역·LLM 출력은 넣지 마세요.** 오류 코드와 기술 정보만 넣습니다.
- 앱 사용자는 이 테이블을 읽을 수 없습니다 (본인 로그도 불가). 팀은 Supabase 대시보드에서 확인합니다.
- 페이지를 삭제해도 로그는 남고 `page_id`만 비워집니다.

```python
# 백엔드 예시
try:
    result = call_llm(...)
except Exception as e:
    try:
        supabase.rpc('log_error', {
            'p_stage': 'vocab_llm', 'p_error_code': type(e).__name__,
            'p_error_message': str(e)[:500], 'p_page_id': page_id,
            'p_llm_model': model, 'p_prompt_version': prompt_version,
            'p_details': {'retry': retry_count},
        }).execute()
    except Exception:
        pass  # 로그 실패는 무시
    raise
```

```js
// 프론트엔드 예시 (앱이 직접 잡은 오류, 로그인된 상태에서만 가능)
try {
  await scanPage(image)
} catch (e) {
  supabase.rpc('log_error', {
    p_stage: 'app', p_error_code: 'SCAN_FAILED',
    p_error_message: String(e).slice(0, 500), p_source: 'frontend',
    p_details: { screen: 'scan', app_version: APP_VERSION },
  }).then(() => {}, () => {})  // 로그 실패는 무시
  showError()
}
```

**프론트에서 기록할 수 없는 오류**: 로그인(익명 포함) 전 오류, 오프라인 상태, 앱이 바로 종료되는 크래시. 이런 오류는 이 테이블이 아니라 크래시 리포트 도구(예: Sentry)로 확인해야 합니다.

팀 확인용 SQL (대시보드 SQL Editor):

```sql
-- 최근 실패 50개
select created_at, source, stage, error_code, error_message, llm_model, details
from error_logs order by created_at desc limit 50;

-- 최근 7일, 파트·단계·코드별 실패 수
select source, stage, error_code, count(*) from error_logs
where created_at > now() - interval '7 days'
group by 1, 2, 3 order by 4 desc;
```

# v2 함수

v2 함수도 모두 사용자 JWT로 호출합니다 (⑰ ⑱만 service_role). 책·페이지·작업·퀴즈·질의응답은 모두 **본인 것만** 사용할 수 있고, 다른 사용자의 ID를 보내면 `..._NOT_FOUND`가 반환됩니다.

## 책·페이지·RAG

### 버전 규칙

- 책 페이지는 `(book_id, page_number, version)`으로 구분합니다. **page_id = 원문 버전 ID**입니다 (버전마다 행이 따로 있음).
- 원문을 수정하면 새 버전 행이 생기고 이전 버전과 연결됩니다(`prev_page_id`). 이전 버전도 삭제되지 않습니다.
- RAG 검색·색인·페이지 목록은 **최신 버전만** 사용합니다.
- 단어장(④)·요약(⑦)은 page_id로 저장하므로 자동으로 해당 버전에 연결됩니다.

## ⑨ create_book — 책 생성

| 파라미터 | 타입 | 필수 | 설명 |
| --- | --- | --- | --- |
| p_title | text | O | 책 이름, 1~200자 |
| p_language | text |  | 책 언어 `en`/`ko`/`ja`. 정하면 다른 언어 페이지는 등록 불가 |

반환: `book_id` (uuid)

책 이름 변경·삭제는 테이블에서 직접 합니다 (본인 책만, 이름 외 컬럼은 수정 불가):
```js
supabase.from('books').update({ title: '새 이름' }).eq('id', bookId)
supabase.from('books').delete().eq('id', bookId)   // 아래 "책 삭제" 참고
supabase.from('books').select('id, title, language, created_at').order('created_at', { ascending: false })
```

## ⑩ register_book_page — 책 페이지 등록·수정

| 파라미터 | 타입 | 필수 | 설명 |
| --- | --- | --- | --- |
| p_book_id | uuid | O | 본인 책 |
| p_page_number | int | O | 1~100,000 |
| p_language | text | O | `en`/`ko`/`ja` (책 언어가 있으면 같아야 함) |
| p_ocr_text | text |  | OCR 원본, 최대 15,000자 |
| p_confirmed_text | text | O | 본문, 최대 15,000자. 자동 분석이면 OCR 텍스트를 그대로 |
| p_image_hash | text |  | 파일 SHA-256 (16진수 64자) |

반환: `{ page_id, version, content_hash, is_new }`
- 최신 버전과 같은 본문(공백·줄바꿈 차이 무시) → 그 버전 반환, `is_new = false`. **재전송해도 중복 저장 없음.**
- 다른 본문 → 새 버전(version + 1) 생성, `is_new = true`. 새 page_id로 다시 분석·색인합니다.
- 같은 책에 동시 요청이 와도 같은 버전이 두 번 생기지 않습니다 (책 잠금).

## ⑪ save_page_chunks — 문단·임베딩 저장 (색인)

| 파라미터 | 타입 | 필수 | 설명 |
| --- | --- | --- | --- |
| p_page_id | uuid | O | 책 페이지의 **최신 버전** |
| p_embed_model | text | O | 임베딩 모델. **`qwen3-embedding:0.6b`로 통일** |
| p_chunks | jsonb | O | `[{"chunk_index":0, "content":"문단", "embedding":[1024개 숫자]}, ...]` (1~500개) |

반환: `{ saved_count, is_new, dims }`
- 이전 버전이면 `OUTDATED_VERSION`, 책 없는 페이지면 `PAGE_NOT_IN_BOOK`.
- 한 호출 안의 임베딩은 차원이 같아야 합니다. 문단 1~4,000자, chunk_index는 0 이상·중복 없음.
- 같은 페이지 + 같은 모델로 이미 저장돼 있으면 **덮어쓰지 않고** 기존 개수 반환 (`is_new = false`).
- 벡터 차원은 고정하지 않았습니다 (현재 1024). 모델을 바꾸면 새 모델 이름으로 다시 저장하면 되고, 모델이 다른 벡터끼리는 섞이지 않습니다.

## ⑫ match_book_paragraphs — RAG 검색

| 파라미터 | 타입 | 필수 | 설명 |
| --- | --- | --- | --- |
| p_book_id | uuid | O | 사용자가 선택한 책 한 권 |
| p_query_embedding | vector | O | 질문 임베딩. JSON 배열 그대로 (`[0.01, ...]`) |
| p_match_count | int |  | 1~20, 기본 3 |
| p_embed_model | text |  | 기본 `qwen3-embedding:0.6b` |

반환 (유사도 높은 순): `{ paragraph_id, page_id, page_number, version, chunk_index, content, similarity }`
- 본인 책·**페이지별 최신 버전만**·같은 모델·같은 차원만 검색합니다. `similarity`는 1에 가까울수록 비슷.
- 최신 버전이 아직 색인 전이면 그 페이지는 결과에 나오지 않습니다 (이전 버전으로 대체하지 않음).
- `paragraph_id`는 ㉒ save_qa_log의 출처로 그대로 보냅니다.

```python
chunks = [{"chunk_index": i, "content": t, "embedding": embed(t)} for i, t in enumerate(paragraphs)]
supabase.rpc('save_page_chunks', {'p_page_id': page_id, 'p_embed_model': 'qwen3-embedding:0.6b', 'p_chunks': chunks}).execute()

hits = supabase.rpc('match_book_paragraphs', {
    'p_book_id': book_id, 'p_query_embedding': embed(question),
}).execute().data   # → LLM에 content와 page_number(출처)를 함께 전달
```

## ⑬ get_book_pages — 페이지 목록·색인 상태

| 파라미터 | 타입 | 필수 | 설명 |
| --- | --- | --- | --- |
| p_book_id | uuid | O | 본인 책 |
| p_embed_model | text |  | 기본 `qwen3-embedding:0.6b` |

반환 (page_number 순, 최신 버전만): `{ page_id, page_number, version, language, content_hash, created_at, paragraph_count, indexed }`
→ `indexed = false`인 페이지가 아직 검색되지 않는 페이지입니다.

### 책 삭제

`books`에서 삭제하면 함께 삭제: 모든 버전의 페이지, 문단·벡터, 단어장·항목, 번역·요약, 분석 작업, 퀴즈(응시·문항·응답), 질의응답 기록.
단어 학습 이력(user_words): **그 책에만 있던 단어는 삭제**, 다른 책(또는 책 없는 페이지)에도 있는 단어는 **유지**합니다.

## 분석 작업

상태: `pending` → `running` → `done` / `failed`. 진행 단계 `stage`는 상태와 별도: `ocr` / `vocabulary` / `summary` / `indexing`.

## ⑭ create_analysis_job — 분석 시작 시 (OCR 전)

| 파라미터 | 타입 | 필수 | 설명 |
| --- | --- | --- | --- |
| p_request_id | uuid | O | 클라이언트가 만든 ID. 재전송 시 같은 값 |
| p_book_id | uuid |  | 본인 책 |
| p_request | jsonb |  | 요청 내용 (학습 설정 등), 객체, 최대 10,000자 |

반환: `{ job_id, status, is_new }`
- 같은 request_id + 같은 book_id·request → 기존 job 반환 (`is_new = false`). JSON 키 순서는 무관.
- 같은 request_id인데 내용이 다르면 `JOB_CONFLICT`.

## ⑮ update_analysis_job — 단계 진행·완료·실패

| 파라미터 | 타입 | 필수 | 설명 |
| --- | --- | --- | --- |
| p_job_id | uuid | O |  |
| p_status | text | O | `running` / `done` / `failed` |
| p_stage | text |  | `ocr` / `vocabulary` / `summary` / `indexing` (없으면 유지) |
| p_page_id | uuid |  | 페이지 등록 후 연결. 작업의 책 안 페이지만, 한 번 연결하면 변경 불가 |
| p_result | jsonb |  | 결과 참조. 기존 result에 **병합**. 예: `{"list_id": "...", "text_result_id": "..."}` |
| p_error_code | text | failed 시 O | 최대 100자. 예: `OCR_FAILED` |
| p_error_message | text |  | **사용자 안내 문구**, 최대 1,000자 |

반환: `{ job_id, status, stage }`
- 허용: pending → running / failed, running → running(단계 변경) / done / failed. **done·failed는 최종 상태** (재시도는 새 request_id).
- 그 외 전이는 `INVALID_JOB_STATE`.
- **오래 걸리는 단계(LLM 등) 중에는 몇 분마다 `running`으로 다시 호출하세요.** 15분 동안 갱신이 없으면 중단된 작업으로 처리됩니다(⑰).

## ⑯ get_analysis_job — 상태 조회 (폴링·화면 복원)

| 파라미터 | 타입 | 필수 | 설명 |
| --- | --- | --- | --- |
| p_job_id | uuid | O |  |

반환: `{ job_id, request_id, status, stage, book_id, page_id, result, error_code, error_message, created_at, updated_at }`
→ 15분 이상 갱신이 없는 pending·running 작업은 조회할 때 `failed` / `JOB_TIMEOUT` / "분석이 중단되었어요. 다시 시도해 주세요."로 바뀝니다.

## ⑰ expire_stale_analysis_jobs — 중단된 작업 정리 (**service_role 전용**)

| 파라미터 | 타입 | 필수 | 설명 |
| --- | --- | --- | --- |
| p_user_id | uuid |  | 없으면 전체 사용자 |
| p_job_id | uuid |  | 특정 작업만 |
| p_minutes | int |  | 기준 시간(분), 기본 15 |

반환: 정리한 작업 수. 백엔드 서버 시작 시나 주기적으로 호출합니다. 자동 재개는 이번 범위에서 제외.

## 퀴즈·복습

- **객관식만.** 정답은 퀴즈 생성 시 백엔드가 등록하고 **DB가 채점**합니다. 앱은 제출 전에 정답을 받을 수 없고, 사용자 JWT로는 정답을 조회·변경할 수 없습니다.
- 퀴즈는 **책 한 권** 기준입니다. 재학습은 새 응시(attempt)로 구분합니다.
- 제출은 **응시 전체를 한 번에**, submission_id 하나로 합니다.

## ⑱ create_quiz — 퀴즈 생성 (**service_role 전용**)

| 파라미터 | 타입 | 필수 | 설명 |
| --- | --- | --- | --- |
| p_user_id | uuid | O | 퀴즈를 풀 사용자 |
| p_book_id | uuid | O | 그 사용자의 책 |
| p_questions | jsonb | O | 1~50문항 (아래 형식, 배열 순서 = 문항 번호) |

```json
[
  { "word_id": 12, "prompt": "zqxfox의 뜻은?",
    "choices": [{"id": "a", "text": "여우"}, {"id": "b", "text": "늑대"}],
    "correct_choice_id": "a" }
]
```
- 선택지 2~6개, 선택지 id 1~50자·중복 없음, text 1~500자, prompt 1~1,000자.
- word_id는 **그 사용자의 그 책 단어장에 있는 단어**만. 한 퀴즈에 같은 단어 중복 불가.

반환: `{ attempt_id, question_count }`

## ⑲ get_quiz — 문항 조회

| 파라미터 | 타입 | 필수 | 설명 |
| --- | --- | --- | --- |
| p_attempt_id | uuid | O |  |

반환 (문항 순): `{ attempt_id, book_id, attempt_status, question_id, question_no, word_id, prompt, choices, selected_choice_id, correct_choice_id, is_correct }`
→ **제출 전에는 selected_choice_id·correct_choice_id·is_correct가 null.** 제출 후에는 정답과 채점 결과가 함께 나옵니다.

## ⑳ submit_quiz — 전체 제출 (백엔드에서 **1번만** 호출)

| 파라미터 | 타입 | 필수 | 설명 |
| --- | --- | --- | --- |
| p_attempt_id | uuid | O |  |
| p_submission_id | uuid | O | 제출 묶음 ID. 재전송 시 같은 값 |
| p_answers | jsonb | O | `[{"question_id":"...", "selected_choice_id":"a"}, ...]` |

반환 (문항별 행): `{ question_id, word_id, selected_choice_id, correct_choice_id, is_correct, correct_count, question_count, is_new }`

- 모든 문항을 **정확히 1번씩**. 순서 무관. `selected_choice_id = null`은 미응답(오답 처리).
- 확인 순서:
  1. 같은 submission_id + 같은 응시 + 같은 답안 → **저장된 결과 반환** (`is_new = false`). ALREADY_ANSWERED보다 먼저 적용.
  2. 같은 submission_id인데 응시나 답안이 다름 → `SUBMISSION_CONFLICT`
  3. 이미 제출된 응시에 다른 submission_id → `ALREADY_ANSWERED` (재학습은 새 응시)
  4. 문항 누락·중복, 다른 응시의 문항, 없는 선택지 → `INVALID_ANSWERS`
- **응답 저장 + 정오답·복습 상태 갱신이 한 트랜잭션**입니다. 동시에 같은 제출이 두 번 와도 한 번만 반영됩니다.
- 복습 간격: 정답이면 단계 +1(최대 4) → 다음 복습 1 / 3 / 7 / 14일 후, 오답·미응답이면 단계 0 → 1일 후.

## ㉑ get_review_words — 복습할 단어

| 파라미터 | 타입 | 필수 | 설명 |
| --- | --- | --- | --- |
| p_book_id | uuid |  | 있으면 그 책 단어장에 있는 단어만 |
| p_limit | int |  | 1~100, 기본 20 |

반환 (복습 예정 시각 순): `{ word_id, lemma, language, correct_count, wrong_count, review_stage, last_reviewed_at, next_review_at }`
→ `next_review_at`이 지났고 `status = learning`인 단어만. 사용자가 "아는 단어"로 표시하면(`user_words.status = 'known'`, 앱에서 직접 수정 가능) 제외됩니다.

## 질의응답 기록

## ㉒ save_qa_log — 답변 생성 후 저장

| 파라미터 | 타입 | 필수 | 설명 |
| --- | --- | --- | --- |
| p_request_id | uuid | O | 재전송 시 같은 값 |
| p_book_id | uuid | O | 본인 책 |
| p_question | text | O | 1~2,000자 |
| p_answer | text | O | 1~20,000자 |
| p_llm_model | text | O | 답변 모델 (예: `qwen3:4b`) |
| p_sources | jsonb |  | `[{"paragraph_id": 12, "similarity": 0.83}, ...]` 0~20개, 표시 순서대로 (⑫ 결과 그대로) |

반환: `{ qa_id, source_count, is_new }`
- 페이지 ID·번호·버전은 DB가 paragraph_id로 찾아서 저장합니다. 출처는 그 책의 문단만 가능.
- 같은 request_id + 같은 내용 → 기존 qa_id (`is_new = false`), 내용이 다르면 `QA_CONFLICT`.

## ㉓ get_qa_logs — 책별 질의응답 이력

| 파라미터 | 타입 | 필수 | 설명 |
| --- | --- | --- | --- |
| p_book_id | uuid | O |  |
| p_limit | int |  | 1~100, 기본 20 |
| p_before | timestamptz |  | 다음 페이지: 마지막 행의 created_at |

반환 (최신순): `{ qa_id, question, answer, llm_model, created_at, sources }`
`sources`: `[{"rank", "paragraph_id", "page_id", "page_number", "version", "similarity", "content", "is_latest"}]`
- 원문이 수정돼 새 버전이 생겨도 **예전 질문 이력은 유지**합니다. 그 출처의 `is_latest`가 false → "이전 버전 기준" 표시.
- 페이지를 삭제하면 출처의 page_number·version은 남고 `paragraph_id`·`content`는 null.
- 출처 선택 시 `page_id` / `page_number`로 해당 페이지 화면으로 이동합니다.

## 기타

## ㉔ get_vocab_list_settings — 단어장 생성 설정

| 파라미터 | 타입 | 필수 | 설명 |
| --- | --- | --- | --- |
| p_list_id | uuid | O | 본인 단어장 |

반환: `{ list_id, page_id, generation_id, language, meaning_language, level, requested_count, llm_model, prompt_version, created_at }`
→ 저장 당시 설정을 그대로 다시 쓸 때 사용합니다.

## ㉕ get_study_streak — 학습 연속일

파라미터 없음. 반환: `{ current_streak, longest_streak, studied_today, last_study_date }`
- 퀴즈를 제출한 날 기준, **한국 시간**. 마지막 학습일이 오늘이나 어제면 연속이 유지됩니다.

## 학습 언어

`profiles.learning_language` (`en` / `ko` / `ja`, 없으면 null). 다른 프로필 설정처럼 앱에서 직접 수정합니다:
```js
supabase.from('profiles').update({ learning_language: 'en' }).eq('id', userId)
```

## 조회·삭제 (함수 없이 테이블 직접, RLS로 본인 데이터만)

```js
// 내 단어장 목록
supabase.from('vocab_lists').select('id, title, saved_at')
  .not('saved_at', 'is', null).order('saved_at', { ascending: false })

// 단어장 상세
supabase.from('vocab_entries')
  .select('position, surface_form, context_meaning, example_sentence, in_source, pos, source_offset, words(lemma, reading)')
  .eq('list_id', listId).order('position')

// 삭제 (항목은 자동 삭제)
supabase.from('vocab_lists').delete().eq('id', listId)

// 단어장을 다시 열 때 번역·요약 (LLM 호출 없음)
// vocab_lists의 page_id로 조회, 최신 결과 사용
supabase.from('page_text_results')
  .select('task, target_language, translation, summary, details, status, created_at')
  .eq('page_id', pageId).order('created_at', { ascending: false })
```
페이지를 삭제하면 그 페이지의 번역·요약도 함께 삭제됩니다.

## 오류 메시지

| 메시지 | 의미 | 처리 |
| --- | --- | --- |
| NOT_AUTHENTICATED | 로그인 안 됨 (JWT 없음) | 익명 로그인 후 재시도 |
| INVALID_PAGE | 지원하지 않는 언어이거나 본문이 15,000자 초과 | 입력값 확인 |
| EMPTY_TEXT | 본문이 비어 있음 | 재촬영 안내 |
| LANGUAGE_MISMATCH | 같은 본문을 다른 언어로 등록 | 언어 선택 확인 |
| PAGE_NOT_FOUND | 없는 페이지 또는 다른 사용자 페이지 | 처음부터 다시 |
| MISSING_MODEL_INFO | 모델명·프롬프트 버전 없음 또는 너무 김 | 백엔드 버그 |
| INVALID_SETTINGS | 지원하지 않는 레벨·뜻 언어·단어 수 | 입력값 확인 |
| INVALID_ENTRIES / INVALID_ENTRY | LLM 출력 형식 오류, 50개 초과 | LLM 재호출 또는 오류 안내 |
| NO_VALID_ENTRIES | 사용할 단어가 0개 | "선별할 단어가 없습니다" 안내 |
| LIST_NOT_FOUND | 없는 단어장 또는 다른 사용자 단어장 | 목록 새로고침 |
| INVALID_TASK | task가 translate / summarize / both가 아님 | 백엔드 버그 |
| INVALID_STATUS | ok / needs_review가 아닌 결과를 저장하려 함 | 오류 결과는 저장하지 않음 |
| INVALID_TEXT_RESULT | task와 내용 불일치, 길이 초과, details 형식 오류 | 매핑 확인 |
| INVALID_LOG | ⑧의 stage·source가 목록에 없거나 error_code가 비어 있음 | 호출 코드 버그 |
| INVALID_CHUNKS | ⑪의 p_chunks 형식 오류 (빈 배열, 500개 초과, 필드 누락, chunk_index 중복, 문단 길이) | 매핑 확인 |
| INVALID_EMBEDDING | 임베딩이 숫자 배열이 아니거나, 한 호출 안에서 차원이 다르거나, 4,096차원 초과 | 임베딩 코드 확인 |
| INVALID_BOOK | 책 이름이 비었거나 200자 초과, 지원하지 않는 언어 | 입력값 확인 |
| BOOK_NOT_FOUND | 없는 책 또는 다른 사용자 책 | 책 목록 새로고침 |
| PAGE_NOT_IN_BOOK | 책 없는 페이지를 색인하려 함 | ⑩으로 등록한 페이지 사용 |
| OUTDATED_VERSION | 최신이 아닌 버전을 색인하려 함 | 최신 page_id 사용 (⑬) |
| INVALID_JOB | 작업 입력 오류 (request_id 없음, 상태·단계 값, failed인데 error_code 없음 등) | 호출 코드 확인 |
| JOB_NOT_FOUND | 없는 작업 또는 다른 사용자 작업 | — |
| JOB_CONFLICT | 같은 request_id로 다른 요청, 이미 다른 페이지가 연결된 작업 | 새 request_id |
| INVALID_JOB_STATE | 허용되지 않는 상태 변경 (done·failed 이후 등) | 새 request_id로 재시도 |
| JOB_TIMEOUT | (예외가 아니라 작업의 error_code) 15분 동안 갱신 없음 | 새 request_id로 재시도 |
| INVALID_QUIZ | 퀴즈 형식 오류, 책에 없는 단어, 정답이 선택지에 없음 | 생성 코드 확인 |
| QUIZ_NOT_FOUND | 없는 응시 또는 다른 사용자 응시 | — |
| INVALID_ANSWERS | 문항 누락·중복, 다른 응시 문항, 없는 선택지, submission_id 없음 | 답안 확인 |
| SUBMISSION_CONFLICT | 같은 submission_id로 다른 응시·답안 | 새 submission_id |
| ALREADY_ANSWERED | 이미 제출한 응시에 다른 submission_id | 새 응시 생성 |
| INVALID_QA | 질문·답변 길이, 출처 형식, 다른 책 문단, 출처 중복 | 입력값 확인 |
| QA_CONFLICT | 같은 request_id로 다른 질의응답 | 새 request_id |

## 백엔드 API

백엔드 엔드포인트(`/api/v1/scan` 등)와 요청·응답 형식은 백엔드 문서가 기준입니다: `backend/README.md`, `backend/HANDOFF.md` (main).
이 문서는 DB 함수 계약만 다룹니다.

## 의미 타당성 검사 (meaning_check)

- 백엔드가 서버에서 AI 의미 검사(`ai/meaning_validation.py`)를 실행하고, fail · uncertain · 검사 오류면 ④를 호출하지 않습니다 (저장 안 함).
- DB의 `meaning_check`는 `unchecked`로 유지합니다. 사용자가 보낸 값은 신뢰하지 않기 때문입니다.
- 사용자가 RPC를 직접 호출하는 경로까지 검사를 강제하지는 않습니다. 결과 기록과 강제에는 서버 전용 쓰기 경로가 필요하며, 이번 범위에서는 제외했습니다.

## 남은 과제

- **번역·요약 저장 연결**: DB는 준비됨(⑥ ⑦). 백엔드가 ⑥ ⑦을 호출해야 다시 열 때 LLM을 호출하지 않습니다. 요약 상태는 `summary_metadata.status`를 사용합니다.
- **요약 단계별 호출 비용**: 단어장 + 요약이면 Claude 2회 호출입니다. 번역까지 따로 부르면 3회입니다. ⑥ 캐시를 먼저 확인하세요.
- **본문 확인 UI**: DB의 confirmed_text는 사용자가 본문을 확인했다는 전제입니다. 앱에 확인·수정 단계가 필요합니다.
- **⑧ 실패 로그 연결**: DB는 준비됨. 백엔드·프론트·AI가 각자 오류 처리 부분에서 ⑧을 호출해야 로그가 쌓입니다.
- **미저장 데이터·오래된 로그 자동 삭제**: 보관 기간 미정, 아직 구현 전.
- **v2 연결**: DB는 준비됨(⑨–㉕). 백엔드·AI가 연결 중입니다.
- **퀴즈 생성 키**: ⑰ ⑱은 service_role 키가 필요합니다. 백엔드 서버에만 설정합니다.
- 로그인 사용자는 RPC를 직접 호출할 수 있으므로, 백엔드 호출 제한만으로 DB 사용량을 제한할 수는 없습니다.

## 테스트

- `database/tests/rpc_test.sql`: 단어장 함수 26개 항목
- `database/tests/text_results_test.sql`: 번역·요약 저장 12개 항목
- `database/tests/error_log_test.sql`: 실패 로그 13개 항목
- `database/tests/books_rag_test.sql`: 책·페이지 버전·RAG 20개 항목
- `database/tests/quiz_jobs_test.sql`: 분석 작업·퀴즈·복습 22개 항목
- `database/tests/words_qa_test.sql`: 품사·원문 위치·학습 언어·질의응답·연속일·중단 작업 17개 항목

모두 Supabase SQL Editor에 붙여넣고 실행하면 결과가 표로 나옵니다. 트랜잭션 전체를 rollback하므로 테스트 데이터는 남지 않습니다. 결과는 `database/tests/rpc_test_result.md`에 기록합니다.
