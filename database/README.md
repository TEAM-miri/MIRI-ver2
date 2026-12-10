# 데이터베이스

담당: **비에리**

데이터베이스 설계와 DB 관련 구현을 담당합니다.
백엔드 담당자와 저장할 데이터, 관계, 읽기·쓰기 경계를 먼저 합의합니다.

- DB: **Supabase (PostgreSQL)**. 별도 ORM은 사용하지 않고, Supabase 클라이언트와 RPC 함수로 접근합니다.
- 지원 언어: 영어(en)·한국어(ko)·일본어(ja). 뜻 언어(meaning_language)는 사용자별 선택, 기본 한국어.
- 학습 레벨: beginner / intermediate / advanced (기본 beginner). AI·백엔드와 같은 값을 사용합니다.
- **함수 명세, 오류 코드, 조회 예시: [RPC.md](RPC.md)**
- **설계 문서(테이블·컬럼 설명, 설계 이유, ERD): [DESIGN.md](DESIGN.md)**

## 폴더 구조

```
database/
├── README.md
├── DESIGN.md                  # 설계서 (테이블·ERD·설계 이유·결정 사항)
├── RPC.md                     # 함수 명세 (백엔드·프론트 참고용)
├── supabase/
│   ├── config.toml            # Supabase CLI 설정
│   └── migrations/            # 스키마 변경 기록 (시간순, 이미 적용된 파일은 수정 금지)
│       ├── 20261016034206_init.sql                  # 테이블·RLS·권한
│       ├── 20261016054854_rpc_functions.sql         # RPC 함수 5개
│       ├── 20261019090000_rpc_hardening.sql         # 사용자별 캐시, 입력 검증, 동시 요청 (이상민)
│       ├── 20261021033701_default_level_beginner.sql
│       ├── 20261021113846_page_text_results.sql     # 번역·요약 저장
│       ├── 20261021125245_security_index_fixes.sql  # Supabase advisor 지적 사항
│       ├── 20261021130852_error_logs.sql            # 실패 로그
│       ├── 20261022164917_error_logs_source.sql     # 실패 로그 source (백엔드·프론트·AI)
│       ├── 20261122124029_books_rag.sql             # v2: 책·페이지 버전, RAG 문단·검색 (pgvector)
│       ├── 20261124112809_quiz_jobs.sql             # v2: 분석 작업, 퀴즈·채점, 복습 이력
│       └── 20261124141615_words_qa.sql              # v2: 품사·원문 위치, 학습 언어, 질의응답 기록, 연속일
└── tests/
    ├── rpc_test.sql            # 단어장 함수 테스트 26개
    ├── text_results_test.sql   # 번역·요약 저장 테스트 12개
    ├── error_log_test.sql      # 실패 로그 테스트 13개
    ├── books_rag_test.sql      # 책·페이지 버전·RAG 테스트 20개
    ├── quiz_jobs_test.sql      # 분석 작업·퀴즈·복습 테스트 22개
    ├── words_qa_test.sql       # 품사·학습 언어·질의응답·연속일 테스트 17개
    └── rpc_test_result.md      # 실행 결과 기록
```

## 테이블 요약

| 테이블 | 역할 |
| --- | --- |
| profiles | 사용자 (익명 로그인 포함). auth.users와 1:1. 기본 레벨·단어 수·뜻 언어·학습 언어 |
| books | v2: 사용자별 책 |
| source_pages | 원서 페이지 본문 (OCR 결과·확인한 본문). v2 책 페이지는 책·페이지 번호·버전 포함 |
| llm_generations | 단어장 LLM 결과 캐시 (**사용자별**). 같은 본문 + 같은 조건이면 LLM 재호출 없음 |
| vocab_lists | 사용자별 단어장 (저장 전·후) |
| words | 표제어 사전 (전체 공유, 일본어는 읽기 포함) |
| vocab_entries | 단어장 안의 단어 (문맥상 뜻·원문 예문·원문 포함 여부·품사·원문 위치) |
| page_text_results | 페이지별 번역·요약 (**사용자별**). 다시 열 때 LLM 재호출 없음 |
| error_logs | 실패 로그 (백엔드·프론트·AI 모두 기록, source로 구분). 팀만 대시보드에서 조회, 사용자는 읽을 수 없음 |
| page_chunks | v2 RAG: 페이지 문단과 임베딩 (**사용자별**, 책 한 권·최신 버전만 검색) |
| analysis_jobs | v2: 분석 작업 상태 (pending / running / done / failed, 단계 stage) |
| quiz_attempts · quiz_questions · quiz_answers | v2: 퀴즈 응시·문항(정답은 사용자에게 숨김)·응답 |
| user_words | 사용자별 단어 학습 이력 (정답·오답 수, 복습 단계, 다음 복습 시각). 퀴즈 제출 시 갱신 |
| qa_logs · qa_log_sources | v2: RAG 질문·답변과 근거 문단 |

## 저장 데이터에 대한 결정

- **본문 텍스트는 저장합니다** (`ocr_text`, `confirmed_text`). 조건만 바꿔 다시 생성할 때 재촬영·OCR 비용을 막고, AI 결과 검증과 OCR 정확도 평가에 원문이 필요하기 때문입니다.
- **원본 이미지는 저장하지 않습니다.** 같은 파일 재업로드 확인용 해시(`image_hash`)만 남깁니다.
- **캐시는 사용자별입니다.** 로그인 사용자는 RPC를 직접 호출할 수 있어서, 한 사용자가 보낸 결과가 다른 사용자에게 재사용되지 않도록 했습니다.
- **오류 결과는 저장하지 않습니다.** 번역·요약은 `ok` / `needs_review`만 저장합니다. 실패는 결과 대신 `error_logs`에 기록합니다.
- **원문을 수정하면 새 버전으로 저장합니다.** 이전 버전은 남기고, 검색·색인은 최신 버전만 사용합니다. 예전 질의응답 이력도 유지됩니다.
- **퀴즈 정답은 DB가 채점합니다.** 정답은 백엔드가 service_role 키로만 등록하고, 사용자는 제출 전 정답을 볼 수 없습니다.
- **실패 로그에는 본문·번역·LLM 출력을 넣지 않습니다.** 오류 코드와 기술 정보(HTTP 상태, 재시도 횟수 등)만 남깁니다. 실패한 함수는 rollback되어 스스로 기록할 수 없으므로, 백엔드가 오류를 잡은 뒤 `log_error`를 따로 호출합니다.

## 품질 검사

- **원문 포함 여부 (`in_source`)**: DB가 자동 계산합니다. 예문을 본문과 같은 규칙(NFKC + 모든 공백·줄바꿈 제거)으로 정규화해 비교합니다.
- **의미 타당성 (`meaning_check`)**: 백엔드가 서버에서 AI 의미 검사를 실행하고, fail·uncertain이면 단어장을 저장하지 않습니다. 사용자가 보낸 검사 결과는 신뢰하지 않으므로 DB 컬럼은 `unchecked`로 유지합니다. 결과를 DB에 기록하려면 서버 전용 쓰기 경로가 필요하며, 이번 범위에서는 제외했습니다.

## 주요 규칙

- **모든 테이블에 RLS 적용.** 사용자는 본인 데이터만 조회·삭제할 수 있습니다.
- **쓰기는 RPC 함수로만 합니다.** 테이블에 직접 insert하면 거부되는 것이 정상입니다.
- **사용자 JWT로 호출합니다.** 예외: `create_quiz`, `expire_stale_analysis_jobs`는 service_role 전용이며, 키는 백엔드 서버 환경변수에만 둡니다.
- 로그인은 Supabase 익명 인증으로 시작합니다. 비회원도 실제 user id를 받습니다. 정식 계정으로 전환할 때는 새로 가입하지 않고 계정을 연결해야 같은 데이터가 유지됩니다.

### RPC 함수 (모두 적용·테스트 완료)

| 함수 | 역할 |
| --- | --- |
| find_page_by_image | 같은 파일 재업로드 시 OCR 생략 |
| upsert_source_page | 본문 등록 (같은 본문이면 기존 페이지 반환) |
| get_cached_generation | 단어장 캐시 조회 (있으면 LLM 생략) |
| create_vocab_list | 단어장 생성 |
| save_vocab_list | 사용자 저장 |
| get_cached_text_result | 번역·요약 캐시 조회 (있으면 LLM 생략) |
| save_text_result | 번역·요약 저장 |
| log_error | 실패 로그 기록 (백엔드·프론트·AI가 오류 처리 중 호출) |
| create_book | v2: 책 생성 |
| register_book_page | v2: 책 페이지 등록·수정 (수정하면 새 버전) |
| save_page_chunks | v2 RAG: 최신 버전 페이지의 문단·임베딩 저장 |
| match_book_paragraphs | v2 RAG: 책 한 권에서 질문과 비슷한 문단 검색 |
| get_book_pages | v2: 책의 페이지 목록·색인 상태 |
| create_analysis_job / update_analysis_job / get_analysis_job | v2: 분석 작업 생성·진행·조회 |
| expire_stale_analysis_jobs | v2: 15분 이상 멈춘 작업 정리 (service_role) |
| create_quiz | v2: 퀴즈 생성·정답 등록 (service_role) |
| get_quiz / submit_quiz | v2: 퀴즈 조회 / 전체 제출·채점 (재전송 안전) |
| get_review_words | v2: 복습할 단어 |
| save_qa_log / get_qa_logs | v2: 질의응답 기록 저장 / 책별 이력 |
| get_vocab_list_settings | v2: 단어장 생성 설정 조회 |
| get_study_streak | v2: 학습 연속일 |
| db_contract_version | 백엔드가 DB 버전 확인 (현재 2) |

## 테스트

`tests/` 의 SQL 파일을 Supabase SQL Editor에 붙여넣고 실행하면 결과가 표로 나옵니다. 트랜잭션 전체를 rollback하므로 테스트 데이터는 남지 않습니다. 테스트에는 직접 작성한 문장만 사용합니다.

## 처음 설정하기

Node.js가 필요합니다. 저장소 루트에서 실행합니다.

```bash
npx supabase login
npx supabase link --project-ref <project-ref> --workdir database
npx supabase migration list --workdir database
```

project-ref와 DB 비밀번호는 DB 담당자에게 따로 받습니다. 채팅방이나 저장소에 올리지 않습니다.

## 스키마를 바꿀 때

1. 새 마이그레이션 파일을 만듭니다: `npx supabase migration new <변경-이름> --workdir database`
2. 파일에 `ALTER TABLE` 등 변경 SQL을 작성합니다. **이미 적용된 마이그레이션 파일은 수정하지 않습니다.**
3. Pull Request로 올리고, 영향을 받는 담당자(백엔드·AI)에게 검토를 요청합니다.
4. 먼저 확인합니다: `npx supabase db push --workdir database --remote --dry-run` (적용될 파일만 나오는지 확인)
5. 적용합니다: `npx supabase db push --workdir database --remote`
   - `--remote`가 없으면 로컬 DB(Docker)에 연결하려고 해서 실패합니다.
   - 로그인 역할 오류가 나면 PowerShell에서 `$env:SUPABASE_DB_PASSWORD="..."`를 먼저 설정합니다 (비밀번호는 저장소·채팅방에 올리지 않음).
6. `tests/` 의 테스트를 다시 실행하고 결과를 기록합니다.

Supabase 대시보드에서 테이블을 직접 수정하지 않습니다. 저장소와 실제 DB가 달라집니다.

## 남은 과제

- 저장하지 않은 단어장·페이지, 오래된 로그 자동 삭제 (보관 기간 미정)
- 각 파트에서 `log_error` 호출 연결 (백엔드·프론트·AI 담당자)
- v2 함수 연결 (백엔드·AI): 책·페이지, RAG, 분석 작업, 퀴즈, 질의응답
- 의미 검사 결과의 DB 기록 (서버 전용 쓰기 경로 필요)
- 사용자별 문단이 많아지면 RAG 검색용 벡터 인덱스(HNSW) 추가

## 커밋하면 안 되는 것

- 실제 DB 파일·덤프, DB 비밀번호, `service_role` 키, `.env` 파일
- `service_role` 키는 백엔드 서버에서만 사용하며, 프론트엔드 앱에 절대 넣지 않습니다.
