# DB RPC 테스트 결과

- 실행일: 2026-10-16
- 환경: Supabase (Pre-Miri), 스키마 v0.3 + RPC 함수 v1
- 실행 방법: database/tests/rpc_test.sql 을 SQL Editor에서 실행
- 결과: 26 / 26 통과

| test | ok   | name                                                                      | detail                                                                                      |
| ---- | ---- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| T01  | true | same text twice -> same page, 1 row                                       | is_new t/f, rows 1                                                                          |
| T02  | true | spaces/line breaks only -> same page                                      | null                                                                                        |
| T14  | true | same image_hash -> existing page returned (skip OCR)                      | null                                                                                        |
| T03a | true | no cache yet -> cache_hit false, defaults resolved                        | hit f, level intermediate, count 10, meaning ko                                             |
| T05  | true | invalid entry -> error, 0 rows saved (rollback)                           | error=INVALID_ENTRY, generations 0, lists 0                                                 |
| T06  | true | duplicate lemma (run / Run) -> kept once                                  | run entries: 1                                                                              |
| T07  | true | sentence in text -> in_source true, invented -> false                     | cold t, fly f                                                                               |
| T08  | true | 10 requested, 6 valid -> list saved with 6 entries                        | entries 6                                                                                   |
| T03  | true | same text + same settings -> cached result                                | null                                                                                        |
| T04  | true | only level changed -> no cache                                            | null                                                                                        |
| T16  | true | only meaning_language changed -> no cache                                 | null                                                                                        |
| T12  | true | 1 unsaved + 2 saved -> my lists shows 2                                   | Chapter 1 p.1, Advanced list                                                                |
| T13  | true | user B, same text -> reuses A's cached result (1 generation)              | B page new t, hit t/t, generations 1                                                        |
| T10  | true | B calls create_vocab_list with A's page -> rejected                       | PAGE_NOT_FOUND                                                                              |
| T09  | true | B reads A's list and entries -> 0 rows                                    | 0 / 0                                                                                       |
| T15  | true | user reads llm_generations directly -> denied                             | permission denied for table llm_generations                                                 |
| T19a | true | direct insert into a table -> denied                                      | permission denied for table source_pages                                                    |
| T11  | true | delete list -> list and entries removed, words kept                       | lists 0, entries 0, words 6                                                                 |
| T11b | true | delete list -> shared cached result kept                                  | null                                                                                        |
| T17a | true | Japanese: only line breaks differ -> same page                            | null                                                                                        |
| T17b | true | Japanese: sentence split by a line break -> in_source true                | null                                                                                        |
| T18a | true | Japanese: 生 (なま) and 生 (せい) -> 2 separate words                           | 2 rows                                                                                      |
| T18b | true | unsupported language zh -> rejected                                       | new row for relation "source_pages" violates check constraint "source_pages_language_check" |
| T19b | true | no signed-in user -> NOT_AUTHENTICATED                                    | NOT_AUTHENTICATED                                                                           |
| T19c | true | anon key (not signed in) cannot call RPCs                                 | permission denied for function find_page_by_image                                           |
| T20  | true | save: title set, saved_at kept on re-save, unknown list -> LIST_NOT_FOUND | null                                                                                        |

---

# DB RPC 테스트 결과 (v2: rpc_hardening + 기본 레벨 beginner 적용 후)

- 실행일: 2026-10-21
- 환경: Supabase (Pre-Miri), 마이그레이션 init + rpc_functions + rpc_hardening + default_level_beginner
- 실행 방법: database/tests/rpc_test.sql 을 SQL Editor에서 실행 (트랜잭션 rollback, 테스트 데이터 남지 않음)
- 결과: 26 / 26 통과
- 변경점:
  - T13: 공유 캐시 재사용 → 사용자별 캐시 분리로 변경
  - T18b: 지원하지 않는 언어 오류가 INVALID_PAGE로 변경
  - 기본 레벨 intermediate → beginner (백엔드 기본값과 통일): T03a, T12, T13 기준 레벨 수정

추가 로컬 검증 (PostgreSQL 16):
- 사용자가 meaning_check=pass 제출 → unchecked로 저장
- 같은 본문을 다른 언어로 등록 → LANGUAGE_MISMATCH
- 잘못된 레벨 → INVALID_SETTINGS / lemma에 숫자 → INVALID_ENTRY
- 같은 페이지에 동시 요청 3개 → 단어장 1개, 오류 없음
- 사용자 삭제 시 해당 사용자의 캐시·단어장 모두 삭제

| test | ok   | name                                                                      | detail                                            |
| ---- | ---- | ------------------------------------------------------------------------- | ------------------------------------------------- |
| T01  | true | same text twice -> same page, 1 row                                       | is_new t/f, rows 1                                |
| T02  | true | spaces/line breaks only -> same page                                      | null                                              |
| T14  | true | same image_hash -> existing page returned (skip OCR)                      | null                                              |
| T03a | true | no cache yet -> cache_hit false, defaults resolved                        | hit f, level beginner, count 10, meaning ko       |
| T05  | true | invalid entry -> error, 0 rows saved (rollback)                           | error=INVALID_ENTRY, generations 0, lists 0       |
| T06  | true | duplicate lemma (run / Run) -> kept once                                  | run entries: 1                                    |
| T07  | true | sentence in text -> in_source true, invented -> false                     | cold t, fly f                                     |
| T08  | true | 10 requested, 6 valid -> list saved with 6 entries                        | entries 6                                         |
| T03  | true | same text + same settings -> cached result                                | null                                              |
| T04  | true | only level changed -> no cache                                            | null                                              |
| T16  | true | only meaning_language changed -> no cache                                 | null                                              |
| T12  | true | 1 unsaved + 2 saved -> my lists shows 2                                   | Chapter 1 p.1, Advanced list                      |
| T13  | true | user B, same text -> separate generation                                  | B page new t, hit f/f, generations 2              |
| T10  | true | B calls create_vocab_list with A's page -> rejected                       | PAGE_NOT_FOUND                                    |
| T09  | true | B reads A's list and entries -> 0 rows                                    | 0 / 0                                             |
| T15  | true | user reads llm_generations directly -> denied                             | permission denied for table llm_generations       |
| T19a | true | direct insert into a table -> denied                                      | permission denied for table source_pages          |
| T11  | true | delete list -> list and entries removed, words kept                       | lists 0, entries 0, words 6                       |
| T11b | true | delete list -> shared cached result kept                                  | null                                              |
| T17a | true | Japanese: only line breaks differ -> same page                            | null                                              |
| T17b | true | Japanese: sentence split by a line break -> in_source true                | null                                              |
| T18a | true | Japanese: 生 (なま) and 生 (せい) -> 2 separate words                           | 2 rows                                            |
| T18b | true | unsupported language zh -> rejected                                       | INVALID_PAGE                                      |
| T19b | true | no signed-in user -> NOT_AUTHENTICATED                                    | NOT_AUTHENTICATED                                 |
| T19c | true | anon key (not signed in) cannot call RPCs                                 | permission denied for function find_page_by_image |
| T20  | true | save: title set, saved_at kept on re-save, unknown list -> LIST_NOT_FOUND | null                                              |

---

# DB 테스트 결과 (v3: 번역·요약 저장 추가 후)

- 실행일: 2026-10-21
- 환경: Supabase (Pre-Miri), 마이그레이션 5개 (init ~ page_text_results)
- 결과: 38 / 38 통과
  - rpc_test.sql (단어장): 26 / 26 — 기존 기능 회귀 없음
  - text_results_test.sql (번역·요약): 12 / 12

추가 로컬 검증 (PostgreSQL 16):
- AI 실제 결과(일본어·영어 번역+요약)를 save_text_result로 저장 → 다시 열 때 cache_hit, 같은 텍스트 반환 (LLM 재호출 없음)
- 테스트용 제약 조건을 일부러 제거했을 때 해당 테스트가 실패하는 것 확인 (테스트가 실제로 검사함)

## 번역·요약 테스트 결과

| test | ok   | name                                                    | detail                                                |
| ---- | ---- | ------------------------------------------------------- | ----------------------------------------------------- |
| TR01 | true | save translation + summary (both) -> new row            | null                                                  |
| TR02 | true | same settings -> cache hit with stored text             | hit t, lang ko, status needs_review                   |
| TR03 | true | other language or prompt version -> no cache            | null                                                  |
| TR04 | true | same key saved again -> 1 row, original kept            | is_new f, rows 1                                      |
| TR05 | true | task/content mismatch rejected; summarize-only accepted | INVALID_TEXT_RESULT / INVALID_TEXT_RESULT             |
| TR06 | true | status error -> rejected                                | INVALID_STATUS                                        |
| TR07 | true | B reads/saves on A's page -> PAGE_NOT_FOUND             | PAGE_NOT_FOUND / PAGE_NOT_FOUND                       |
| TR08 | true | B reads page_text_results -> 0 rows                     | 0 rows                                                |
| TR09 | true | direct insert -> denied                                 | permission denied for table page_text_results         |
| TR10 | true | A reads own results for the page                        | 2 rows                                                |
| TR11 | true | delete page -> its results deleted                      | 0 rows left                                           |
| TR12 | true | anon key cannot call text RPCs                          | permission denied for function get_cached_text_result |

## v4 — 2026-10-21 (보안·인덱스 수정 후 재실행)

적용: `20261021125245_security_index_fixes.sql`

- `handle_new_user`, `rls_auto_enable`: anon·authenticated 실행 권한 없음 확인 (회원가입 트리거는 정상 동작)
- 외래키 인덱스 3개 생성 확인, Supabase advisor의 "unindexed foreign keys" 경고 해소
- 재실행 결과: `rpc_test.sql` 26/26, `text_results_test.sql` 12/12 → **38/38 통과**
- 남은 advisor 항목은 의도된 설계 (SECURITY DEFINER RPC, 익명 사용자 정책, llm_generations 정책 없음) — 마이그레이션 파일 주석 참고

## v5 — 2026-10-21 (실패 로그 추가)

적용: `20261021130852_error_logs.sql` (`error_logs` 테이블, `log_error` 함수)

- `error_log_test.sql` **10/10 통과** (Supabase SQL Editor, rollback)
- 확인 항목: 실패 기록, 페이지 없는 로그, 잘못된 stage/code 거부, 긴 메시지 자르기, 다른 사용자 페이지 거부, 1분 30개 제한, 사용자 조회·직접 insert 차단, anon 호출 차단, 페이지 삭제 후 로그 유지
- 기존 테스트 영향 없음 (로컬 재실행 통과)
- advisor 신규 항목 2개는 의도된 설계: `error_logs` RLS 정책 없음 (사용자 조회 불가), `log_error` SECURITY DEFINER (유일한 쓰기 경로)

## v6 — 2026-10-23 (실패 로그 source 추가)

적용: `20261022164917_error_logs_source.sql` (`source` 컬럼: backend / frontend / ai, stage `app`·`network` 추가, `log_error`에 `p_source`)

- `error_log_test.sql` **13/13 통과** (Supabase SQL Editor, rollback). 신규: EL10 frontend·ai 기록, EL11 `p_source` 없는 기존 호출 → backend, EL12 잘못된 source 거부
- 기존 호출 호환 확인: 마이그레이션 전에 백엔드가 남긴 실제 로그 1건(`HTTP_500`, request_id `rpc-smoke-…`, 2026-10-22)이 그대로 유지되고 `source = backend`로 채워짐 → 백엔드 `log_error` 연동 확인
- `db_contract_version()` 2 유지 (기존 호출 변경 없음)