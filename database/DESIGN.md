# 원서 단어장 플랫폼 — DB 설계서 (v2.0)

작성: 비에리 · 최종 수정: 2026-11-24

## 개요 및 설계 원칙

DB는 Supabase(PostgreSQL 17) 위에 테이블 17개로 구성하며, 모든 쓰기는 RPC 함수 26개로만 한다(일부 설정·삭제는 RLS 아래 테이블 직접). 마이그레이션 11개가 모두 적용되어 있고, 테스트 110개를 모두 통과했다(2026-11-24, 실제 Supabase DB). v2에서 책·페이지 버전, RAG 검색, 분석 작업, 퀴즈·복습, 질의응답 기록이 추가되었다. 담당 범위는 계획서 기준 DB 설계·저장/조회/삭제·중복 처리·데이터 테스트이다.

코드와 함수 명세의 기준은 저장소의 `database/` 폴더다: 함수·오류 코드는 `database/RPC.md`, 테스트 결과는 `database/tests/rpc_test_result.md`. 이 문서는 설계와 그 이유를 설명한다.

**지원 언어:** 영어(en), 한국어(ko), 일본어(ja). 중국어는 지원하지 않는다. 뜻을 표시할 언어(meaning_language)는 사용자가 선택하며 기본값은 한국어다. **학습 수준:** beginner / intermediate / advanced, 기본 beginner. **단어 수:** 1~50, 기본 10.

설계 원칙 여덟 가지:

1. **생성 조건을 함께 저장한다.** 학습 수준, 요청 단어 수, 모델명, 프롬프트 버전을 LLM 결과(llm_generations)에 기록해 결과를 재현·비교할 수 있게 한다.
2. **같은 요청은 LLM을 다시 호출하지 않는다. 단, 캐시는 사용자별이다.** 같은 사용자의 같은 본문 + 같은 조건이면 기존 결과를 재사용한다(계획서 ⑤ 요구사항). 로그인 사용자는 RPC를 직접 호출할 수 있어서, 전체 공유 캐시로 두면 한 사용자가 보낸 조작된 결과가 다른 사용자에게 보일 수 있다. 번역·요약도 같은 이유로 사용자별로 저장한다.
3. **단어(표제어)는 별도 테이블로 분리한다.** 서로 다른 책에서 같은 단어가 다른 뜻으로 쓰인 경우를 추적할 수 있게 한다(계획서 활용방안 ②). words만 전체 사용자가 공유한다.
4. **검증 결과를 데이터로 남긴다.** ‘원문 존재 여부(in_source)’는 DB가 직접 계산해 항목별로 저장한다. ‘의미 타당성(meaning_check)’은 백엔드가 서버에서 검사하고, 사용자가 보낸 값은 신뢰하지 않으므로 DB에는 unchecked로 남는다.
5. **로그인 방식이 바뀌어도 스키마는 바뀌지 않게 한다.** Supabase 익명 인증으로 시작하고, 나중에 이메일/소셜 로그인을 연결해도 같은 user id를 유지한다.
6. **실패는 결과 대신 로그로 남긴다.** 오류 결과는 저장하지 않고, OCR·LLM·의미 검사·DB 저장 실패는 error_logs에 기록한다. 로그에는 본문이나 LLM 출력을 넣지 않는다.
7. **(v2) 원문은 덮어쓰지 않고 버전으로 남긴다.** 책 페이지의 원문을 수정하면 새 버전 행을 만들고 이전 버전과 연결한다. 검색·색인은 최신 버전만 쓰고, 예전 버전에 연결된 단어장·질의응답 이력은 그대로 남는다.
8. **(v2) 재전송에 안전하게, 판정은 DB가 한다.** 분석 작업·퀴즈 제출·질의응답 저장은 클라이언트가 만든 ID(request_id, submission_id)로 중복을 막고, 같은 ID에 다른 내용이 오면 충돌로 거부한다. 퀴즈 정답은 사용자에게 보이지 않게 저장하고 DB가 채점한다.

## ERD

```mermaid
erDiagram
    profiles ||--o{ source_pages : "user_id"
    profiles ||--o{ llm_generations : "user_id"
    profiles ||--o{ vocab_lists : "user_id"
    profiles ||--o{ page_text_results : "user_id"
    profiles ||--o{ error_logs : "user_id"
    profiles ||--o{ user_words : "user_id"
    profiles ||--o{ books : "user_id"
    books ||--o{ source_pages : "book_id (v1 페이지는 NULL)"
    source_pages |o--o{ source_pages : "prev_page_id (이전 버전)"
    books ||--o{ analysis_jobs : "book_id"
    source_pages |o--o{ analysis_jobs : "page_id"
    books ||--o{ quiz_attempts : "book_id"
    quiz_attempts ||--o{ quiz_questions : "attempt_id"
    quiz_attempts ||--o{ quiz_answers : "attempt_id"
    quiz_questions ||--o| quiz_answers : "question_id"
    words ||--o{ quiz_questions : "word_id"
    books ||--o{ qa_logs : "book_id"
    qa_logs ||--o{ qa_log_sources : "qa_id"
    page_chunks |o--o{ qa_log_sources : "paragraph_id (삭제 시 NULL)"
    source_pages ||--o{ vocab_lists : "page_id"
    source_pages ||--o{ page_text_results : "page_id"
    source_pages |o--o{ error_logs : "page_id (삭제 시 NULL)"
    source_pages ||--o{ page_chunks : "page_id"
    profiles ||--o{ page_chunks : "user_id"
    llm_generations ||--o{ vocab_lists : "generation_id"
    vocab_lists ||--o{ vocab_entries : "list_id"
    words ||--o{ vocab_entries : "word_id"
    words ||--o{ user_words : "word_id"

    profiles {
        uuid id PK "auth.users.id"
        text default_level
        int default_word_count
        text meaning_language
        text learning_language "v2"
    }
    books {
        uuid id PK
        uuid user_id FK
        text title
        text language
    }
    source_pages {
        uuid id PK
        uuid user_id FK
        uuid book_id FK "v2, NULL = v1 페이지"
        int page_number "v2"
        int version "v2, 기본 1"
        uuid prev_page_id FK "v2"
        text language
        text image_hash
        text ocr_text
        text confirmed_text
        text content_hash
    }
    llm_generations {
        uuid id PK
        uuid user_id FK
        text content_hash
        text meaning_language
        text level
        int requested_count
        text llm_model
        text prompt_version
        jsonb entries
    }
    vocab_lists {
        uuid id PK
        uuid user_id FK
        uuid page_id FK
        uuid generation_id FK
        text title
        timestamptz saved_at "NULL = 미저장"
    }
    vocab_entries {
        uuid id PK
        uuid list_id FK
        bigint word_id FK
        text surface_form
        text context_meaning
        text example_sentence
        boolean in_source
        text meaning_check
        text pos "v2"
        int source_offset "v2"
    }
    words {
        bigint id PK
        text language
        text lemma
        text reading "ja만"
    }
    page_text_results {
        uuid id PK
        uuid user_id FK
        uuid page_id FK
        text target_language
        text task
        text translation
        text summary
        text status
    }
    error_logs {
        bigint id PK
        uuid user_id FK
        uuid page_id FK
        text source "backend / frontend / ai"
        text stage
        text error_code
        jsonb details
    }
    user_words {
        uuid user_id PK
        bigint word_id PK
        int seen_count
        text status
        int correct_count "v2"
        int wrong_count "v2"
        int review_stage "v2, 0~4"
        timestamptz next_review_at "v2"
    }
    page_chunks {
        bigint id PK
        uuid user_id FK
        uuid page_id FK
        int chunk_index
        text content
        vector embedding
        text embed_model
    }
    analysis_jobs {
        uuid id PK
        uuid user_id FK
        uuid request_id "UNIQUE (user_id, request_id)"
        uuid book_id FK
        uuid page_id FK
        text status
        text stage
        jsonb result
        text error_code
    }
    quiz_attempts {
        uuid id PK
        uuid user_id FK
        uuid book_id FK
        text status "open / submitted"
        uuid submission_id "UNIQUE (user_id, submission_id)"
        int correct_count
    }
    quiz_questions {
        uuid id PK
        uuid attempt_id FK
        int position
        bigint word_id FK
        text prompt
        jsonb choices
        text correct_choice_id "사용자 조회 불가"
    }
    quiz_answers {
        bigint id PK
        uuid attempt_id FK
        uuid question_id FK "UNIQUE"
        text selected_choice_id
        boolean is_correct
    }
    qa_logs {
        uuid id PK
        uuid user_id FK
        uuid request_id "UNIQUE (user_id, request_id)"
        uuid book_id FK
        text question
        text answer
        text llm_model
    }
    qa_log_sources {
        uuid qa_id PK
        int rank PK
        bigint paragraph_id FK
        uuid page_id
        int page_number
        int version
        float similarity
    }
```

모든 데이터는 원서 본문(source_pages)에 매달리고, v2에서는 그 위에 책(books)이 있다. 표제어(words)만 전체 사용자가 공유한다.

페이지를 삭제하면 그 페이지의 단어장·항목·번역·요약·문단이 함께 삭제되고, 실패 로그는 남되 page_id만 비워진다. 질의응답 출처는 남되 paragraph_id만 비워진다(페이지 번호·버전은 유지). 책을 삭제하면 그 책의 모든 데이터가 삭제된다(아래 "삭제"). 단어(words)를 항목에서 분리했기 때문에, 같은 단어가 여러 책에서 다른 뜻으로 쓰인 경우를 word_id 하나로 모아볼 수 있다.

## 테이블 정의

테이블은 17개다. v1 테이블 9개에 v2에서 8개(books, page_chunks, analysis_jobs, quiz_attempts, quiz_questions, quiz_answers, qa_logs, qa_log_sources)를 추가했다. 모든 시간은 `timestamptz`, 기본값 `now()`. 언어 코드는 모든 테이블에서 en / ko / ja만 허용한다.

### profiles — 사용자

| 컬럼 | 타입 | 제약조건 | 설명 |
| --- | --- | --- | --- |
| id | uuid | PK, FK → auth.users(id) ON DELETE CASCADE | Supabase 인증 user id (익명 포함) |
| default_level | text | NULL, CHECK (beginner / intermediate / advanced) | 기본 학습 수준 |
| default_word_count | int | NULL, CHECK 1~50 | 기본 생성 단어 수 |
| meaning_language | text | NOT NULL, 기본 ko, CHECK (en / ko / ja) | 뜻을 표시할 언어 |
| learning_language | text | NULL, CHECK (en / ko / ja) | (v2) 학습하는 책의 언어. 앱에서 직접 수정 |
| created_at | timestamptz | NOT NULL | 가입 시각 |

### source_pages — 원서 페이지 본문

| 컬럼 | 타입 | 제약조건 | 설명 |
| --- | --- | --- | --- |
| id | uuid | PK |  |
| user_id | uuid | NOT NULL, FK → profiles ON DELETE CASCADE | 소유자 |
| language | text | NOT NULL | 본문 언어. CHECK (en / ko / ja) |
| image_hash | text | NULL, 인덱스 (user_id, image_hash) | 업로드 파일의 SHA-256. OCR 호출 전 같은 파일 재업로드 확인용 |
| image_path | text | NULL | 현재 사용하지 않음 (원본 이미지는 저장하지 않는다) |
| ocr_text | text | NOT NULL | OCR 원본 결과 |
| confirmed_text | text | NOT NULL | 사용자가 확인·수정한 본문 (LLM 입력, 최대 15,000자) |
| content_hash | text | NOT NULL | 정규화한 confirmed_text의 SHA-256 |
| created_at | timestamptz | NOT NULL |  |
| book_id | uuid | NULL, (book_id, user_id) 복합 FK → books ON DELETE CASCADE | (v2) 책. NULL = v1 방식 페이지 |
| page_number | int | NULL, 1~100,000. book_id와 함께 NULL / NOT NULL | (v2) 페이지 번호 |
| version | int | NOT NULL, 기본 1 | (v2) 원문 버전 |
| prev_page_id | uuid | NULL, FK → source_pages ON DELETE SET NULL | (v2) 이전 버전 |

중복 규칙: 책 없는 페이지는 UNIQUE(user_id, content_hash) WHERE book_id IS NULL(v1과 동일), 책 페이지는 UNIQUE(book_id, page_number, version). v2에서 원래의 UNIQUE(user_id, content_hash)를 부분 인덱스로 바꿨다. 같은 본문이 다른 책에 있거나 같은 페이지의 이전 버전과 같아도 저장할 수 있어야 하기 때문이다.

### vocab_lists — 단어장 (사용자별)

| 컬럼 | 타입 | 제약조건 | 설명 |
| --- | --- | --- | --- |
| id | uuid | PK |  |
| user_id | uuid | NOT NULL, FK → profiles ON DELETE CASCADE | 소유자 (RLS·목록 조회용) |
| page_id | uuid | NOT NULL, (page_id, user_id) 복합 FK → source_pages | 생성 근거 본문. 본인 페이지만 참조 가능 |
| generation_id | uuid | NOT NULL, FK → llm_generations | 사용한 LLM 결과 (생성 조건 포함) |
| title | text | NOT NULL | 사용자 표시 이름 |
| saved_at | timestamptz | NULL | 사용자가 저장을 누른 시각. NULL = 미저장 |
| created_at | timestamptz | NOT NULL | 생성 시각 |

UNIQUE(page_id, generation_id) — 같은 페이지·같은 결과로 단어장이 중복 생성되지 않게 한다. 생성 조건(level, 단어 수, 모델, 프롬프트 버전)은 llm_generations로 옮겼다. 인덱스: (user_id, saved_at DESC), (generation_id).

### llm_generations — LLM 결과 캐시 (사용자별)

처음(v0.3)에는 user_id가 없는 전역 공유 캐시였으나, rpc_hardening에서 사용자별 캐시로 바꿨다. 로그인 사용자는 RPC를 직접 호출할 수 있어서, 공유 캐시면 한 사용자가 넣은 결과가 다른 사용자에게 재사용될 수 있기 때문이다. 앱 사용자는 이 테이블을 직접 읽을 수 없고 RPC 함수만 접근한다.

| 컬럼 | 타입 | 제약조건 | 설명 |
| --- | --- | --- | --- |
| id | uuid | PK |  |
| content_hash | text | NOT NULL | 본문 해시 (source_pages와 같은 규칙) |
| language | text | NOT NULL, CHECK (en / ko / ja) | 본문 언어 |
| meaning_language | text | NOT NULL, CHECK (en / ko / ja) | 뜻을 작성한 언어 |
| level | text | NOT NULL, CHECK (beginner / intermediate / advanced) | 적용된 학습 수준 |
| requested_count | int | NOT NULL, CHECK 1~50 | 요청 단어 수 |
| llm_model | text | NOT NULL | 사용 모델명 |
| prompt_version | text | NOT NULL | 프롬프트 버전 |
| entries | jsonb | NOT NULL, 배열 | 검증을 마친 LLM 출력 (항목별 lemma, reading, surface_form, context_meaning, example_sentence, in_source, meaning_check) |
| created_at | timestamptz | NOT NULL |  |
| user_id | uuid | FK → profiles ON DELETE CASCADE | 결과를 만든 사용자. 캐시 키에 포함 (rpc_hardening에서 추가) |

캐시 키: UNIQUE NULLS NOT DISTINCT(user_id, content_hash, language, meaning_language, level, requested_count, llm_model, prompt_version). 같은 사용자·같은 본문이라도 뜻 언어, 레벨, 단어 수, 모델, 프롬프트 버전 중 하나라도 다르면 새로 생성한다. 다른 사용자의 결과는 재사용하지 않는다.

### words — 표제어 사전 (전체 사용자 공유)

| 컬럼 | 타입 | 제약조건 | 설명 |
| --- | --- | --- | --- |
| id | bigint | PK, identity |  |
| language | text | NOT NULL, CHECK (en / ko / ja) | 언어 코드 |
| lemma | text | NOT NULL | 소문자·양끝 공백 제거한 기본형 (예: run, 먹다, 食べる) |
| reading | text | NULL, ja일 때만 허용 | 일본어 가나 읽기 (예: たべる). en·ko는 NULL |

UNIQUE NULLS NOT DISTINCT(language, lemma, reading) — en·ko는 reading이 NULL이어도 (language, lemma)가 중복되지 않고, 일본어는 같은 한자라도 읽기가 다르면 다른 단어로 구분한다.

### vocab_entries — 단어장 항목

| 컬럼 | 타입 | 제약조건 | 설명 |
| --- | --- | --- | --- |
| id | uuid | PK |  |
| list_id | uuid | NOT NULL, FK → vocab_lists ON DELETE CASCADE |  |
| word_id | bigint | NOT NULL, FK → words |  |
| surface_form | text | NOT NULL | 본문 표기 그대로 (예: ran) |
| context_meaning | text | NOT NULL | 해당 문맥에서의 뜻 |
| example_sentence | text | NOT NULL | 원문 예문 |
| position | int | NOT NULL, UNIQUE(list_id, position) | 화면 표시 순서 |
| in_source | boolean | NOT NULL | 예문이 confirmed_text에 존재하는지. 저장 함수가 계산 |
| meaning_check | text | NOT NULL, 기본 unchecked, CHECK (unchecked / pass / fail) | 의미 타당성 검사 결과. 현재 항상 unchecked (검사는 백엔드 서버에서, 설계 원칙 4) |

| pos | text | NULL, 소문자 1~30자 | (v2) 품사. AI가 보낸 값 |
| source_offset | int | NULL, 0 이상 | (v2) surface_form이 confirmed_text에서 시작하는 위치 (유니코드 문자 단위). AI가 보낸 위치가 맞으면 그대로, 아니면 처음 나오는 위치 |

position(화면 표시 순서)과 source_offset(원문 위치)은 따로 저장한다. UNIQUE(list_id, word_id) — 한 단어장 안에서 같은 표제어 중복 금지. 인덱스: (word_id) — 책을 넘나드는 단어 조회용.

### page_text_results — 페이지 번역·요약 (사용자별)

번역·요약은 단어장이 아니라 페이지에 속한다. 본문과 뜻 언어에만 달려 있고 레벨·단어 수와는 무관하기 때문이다. 저장해 두면 단어장을 다시 열 때 LLM을 다시 호출하지 않는다.

| 컬럼 | 타입 | 제약조건 | 설명 |
| --- | --- | --- | --- |
| id | uuid | PK |  |
| user_id | uuid | NOT NULL, FK → profiles ON DELETE CASCADE | 소유자 |
| page_id | uuid | NOT NULL, (page_id, user_id) 복합 FK → source_pages ON DELETE CASCADE | 본인 페이지만 참조 가능 |
| target_language | text | NOT NULL, CHECK (en / ko / ja) | 번역·요약 언어 (= 뜻 언어) |
| task | text | NOT NULL, CHECK (translate / summarize / both) | 작업 종류 |
| llm_model, prompt_version | text | NOT NULL, 1~200자 | 사용 모델·프롬프트 버전 |
| translation | text | NULL, 최대 60,000자 | 전체 번역 |
| summary | text | NULL, 최대 10,000자 | 요약 |
| details | jsonb | NOT NULL, 객체, 최대 500KB | 문단별 번역, 요약 근거, 경고 등 |
| status | text | NOT NULL, CHECK (ok / needs_review) | 오류 결과는 저장하지 않는다 |
| created_at | timestamptz | NOT NULL |  |

캐시 키: UNIQUE(page_id, target_language, task, llm_model, prompt_version). task와 내용이 맞아야 한다(CHECK): translate는 번역만, summarize는 요약만, both는 둘 다. 같은 키로 다시 저장하면 덮어쓰지 않고 기존 행을 반환한다.

### error_logs — 실패 로그

파이프라인에서 실패한 단계만 한 행씩 기록한다(팀장 요청). 성공은 기록하지 않는다. 앱 사용자는 본인 로그도 읽을 수 없고, 팀이 Supabase 대시보드에서 확인한다.

| 컬럼 | 타입 | 제약조건 | 설명 |
| --- | --- | --- | --- |
| id | bigint | PK, identity |  |
| user_id | uuid | NOT NULL, FK → profiles ON DELETE CASCADE | 요청한 사용자 |
| page_id | uuid | NULL, FK → source_pages ON DELETE SET NULL | 관련 페이지. OCR 실패처럼 페이지가 없으면 NULL |
| source | text | NOT NULL, 기본 backend, CHECK (backend / frontend / ai) | 오류를 보낸 파트 |
| stage | text | NOT NULL, CHECK (ocr / vocab_llm / text_llm / meaning_check / db_save / app / network / other) | 실패한 단계 (app·network는 주로 프론트) |
| error_code | text | NOT NULL, 1~100자 | 예: TIMEOUT, INVALID_JSON, PAGE_NOT_FOUND |
| error_message | text | NULL, 최대 2,000자 (초과분은 잘림) | 짧은 설명 |
| llm_model, prompt_version | text | NULL, 최대 200자 | LLM 단계일 때만 |
| details | jsonb | NOT NULL, 객체, 최대 20KB | HTTP 상태, 재시도 횟수, 소요 시간 등 |
| created_at | timestamptz | NOT NULL |  |

로그에는 본문·번역·LLM 출력을 넣지 않는다. 실패한 RPC는 트랜잭션 전체가 롤백되어 스스로 기록할 수 없으므로, 백엔드가 오류를 잡은 뒤 `log_error`를 별도로 호출한다. 같은 사용자의 로그는 1분에 30개까지만 저장한다. 인덱스: (user_id, created_at DESC), (page_id), (created_at DESC), (source, created_at DESC). 프론트는 로그인(익명 포함) 후에 잡은 오류만 기록할 수 있다. 오프라인·로그인 전·앱 종료 크래시는 크래시 리포트 도구의 영역이다.

### books — 책 (v2, 사용자별)

| 컬럼 | 타입 | 제약조건 | 설명 |
| --- | --- | --- | --- |
| id | uuid | PK, UNIQUE(id, user_id) |  |
| user_id | uuid | NOT NULL, FK → profiles ON DELETE CASCADE | 소유자 |
| title | text | NOT NULL, 1~200자 | 책 이름 (사용자가 직접 수정 가능) |
| language | text | NULL, CHECK (en / ko / ja) | 정하면 다른 언어 페이지는 등록 불가 |
| created_at | timestamptz | NOT NULL |  |

### page_chunks — RAG 문단·임베딩 (v2, 사용자별)

책 페이지 본문을 문단으로 나눠 임베딩과 함께 저장한다. 질문 임베딩과 코사인 유사도로 비교해 **사용자가 선택한 책 한 권, 페이지별 최신 버전**에서만 검색한다.

| 컬럼 | 타입 | 제약조건 | 설명 |
| --- | --- | --- | --- |
| id | bigint | PK, identity | 문단 ID (paragraph_id) |
| user_id | uuid | NOT NULL, FK → profiles ON DELETE CASCADE | 소유자 |
| page_id | uuid | NOT NULL, (page_id, user_id) 복합 FK → source_pages ON DELETE CASCADE | 출처 페이지(버전) |
| chunk_index | int | NOT NULL, 0 이상 | 페이지 안의 문단 순서 |
| content | text | NOT NULL, 1~4,000자 | 문단 원문 |
| embedding | vector | NOT NULL, 1~4,096차원 | 임베딩 (현재 Qwen3-Embedding-0.6B, 1024차원. 차원은 고정하지 않음) |
| embed_model | text | NOT NULL | 임베딩 모델 이름 (`qwen3-embedding:0.6b`) |
| created_at | timestamptz | NOT NULL |  |

UNIQUE(page_id, embed_model, chunk_index). 최신 버전 페이지만 색인할 수 있다. **벡터 차원을 고정하지 않은 이유**: 모델을 바꿔도 마이그레이션이 필요 없다. 검색은 같은 모델·같은 차원끼리만 비교한다. 지금은 전체 비교로 검색하며, 사용자당 문단이 수천 개를 넘으면 HNSW 인덱스를 추가한다.

### analysis_jobs — 분석 작업 (v2)

촬영 후 자동 분석의 진행 상태. 앱이 화면을 다시 열 때 job_id로 복원한다.

| 컬럼 | 타입 | 제약조건 | 설명 |
| --- | --- | --- | --- |
| id | uuid | PK | job_id |
| user_id | uuid | NOT NULL, FK → profiles ON DELETE CASCADE |  |
| request_id | uuid | NOT NULL, UNIQUE(user_id, request_id) | 클라이언트가 만든 ID (재전송 시 같은 값) |
| book_id | uuid | NULL, 복합 FK → books ON DELETE CASCADE |  |
| page_id | uuid | NULL, 복합 FK → source_pages ON DELETE CASCADE | 페이지 등록 후 연결 |
| request | jsonb | NOT NULL, 객체, 최대 10,000자 | 요청 내용 (충돌 확인용) |
| status | text | NOT NULL, CHECK (pending / running / done / failed) |  |
| stage | text | NULL, CHECK (ocr / vocabulary / summary / indexing) | 진행 단계 (상태와 별도) |
| result | jsonb | NOT NULL, 객체 | 결과 참조 (list_id 등), 갱신 시 병합 |
| error_code, error_message | text | failed일 때만 error_code 필수 | 실패 코드, 사용자 안내 문구 |
| created_at, updated_at, started_at, finished_at | timestamptz |  |  |

done·failed는 최종 상태다. 15분 동안 갱신이 없는 pending·running 작업은 failed / JOB_TIMEOUT으로 처리한다(조회 시 자동, 또는 백엔드가 service_role로 정리).

### quiz_attempts · quiz_questions · quiz_answers — 퀴즈 (v2)

객관식만 다룬다. 퀴즈는 책 한 권 기준이고, 재학습은 새 응시로 구분한다.

| 테이블 | 주요 컬럼 | 제약조건 |
| --- | --- | --- |
| quiz_attempts | id, user_id, book_id, status(open / submitted), question_count, correct_count, submission_id, submitted_at | (book_id, user_id) FK → books CASCADE, UNIQUE(user_id, submission_id), 제출 시 submission_id·correct_count·submitted_at 필수 |
| quiz_questions | id, attempt_id, position, word_id, prompt, choices(jsonb 2~6개), correct_choice_id | UNIQUE(attempt_id, position), UNIQUE(attempt_id, word_id). **correct_choice_id는 사용자 조회 권한 없음** (컬럼 단위 권한) |
| quiz_answers | id, attempt_id, question_id, selected_choice_id(NULL = 미응답), is_correct | UNIQUE(question_id) — 문항당 응답 1개 = 같은 응시의 같은 문항이 두 번 반영되지 않음 |

퀴즈 생성(정답 등록)은 service_role 전용 함수로만 한다. 제출은 응시 전체를 submission_id 하나로 한 번에 하며, 응답 저장·채점·user_words 갱신이 한 트랜잭션이다.

### user_words — 사용자별 단어 학습 이력

v1에서 테이블만 만들어 두었고, v2에서 퀴즈 제출 시 채워진다.

| 컬럼 | 타입 | 제약조건 | 설명 |
| --- | --- | --- | --- |
| user_id | uuid | PK(user_id, word_id), FK → profiles |  |
| word_id | bigint | FK → words |  |
| seen_count | int | NOT NULL, 기본 1 |  |
| status | text | NOT NULL, 기본 learning, CHECK (learning / known) | 사용자가 ‘아는 단어’로 표시 (앱에서 직접 수정) |
| first_seen_at, last_seen_at | timestamptz | NOT NULL |  |
| correct_count, wrong_count | int | NOT NULL, 기본 0 | (v2) 정답·오답 수 |
| review_stage | int | NOT NULL, 0~4 | (v2) 복습 단계 |
| last_reviewed_at, next_review_at | timestamptz | NULL | (v2) 마지막 복습, 다음 복습 시각 |

복습 간격: 정답이면 단계 +1(최대 4) → 1 / 3 / 7 / 14일 후, 오답·미응답이면 단계 0 → 1일 후.

### qa_logs · qa_log_sources — 질의응답 기록 (v2)

| 테이블 | 주요 컬럼 | 제약조건 |
| --- | --- | --- |
| qa_logs | id, user_id, request_id, book_id, question(1~2,000자), answer(1~20,000자), llm_model | UNIQUE(user_id, request_id), (book_id, user_id) FK → books CASCADE |
| qa_log_sources | qa_id, rank(1~20), paragraph_id, page_id, page_number, version, similarity | PK(qa_id, rank), paragraph_id FK → page_chunks ON DELETE SET NULL |

출처의 page_id·page_number·version은 저장 시점의 **스냅샷**이다. 원문이 새 버전이 되어도 예전 질문은 그대로 남고, 조회 시 그 출처가 최신 버전인지(is_latest) 함께 알려 준다.

## 핵심 동작

모든 쓰기는 Postgres 함수(Supabase RPC)를 통해서만 하며, 각 함수는 하나의 트랜잭션이다. 중간에 실패하면 전체가 롤백되므로 항목이 일부만 들어간 단어장은 생기지 않는다. 모든 함수는 내부에서 auth.uid()로 소유권을 확인한다. 파라미터·반환값·오류 코드의 전체 명세는 `database/RPC.md`에 있다.

### 저장 흐름

1. **OCR 전 확인** — `find_page_by_image(image_hash)`: 같은 사용자가 같은 파일을 올린 적이 있으면 기존 page를 반환하고 OCR을 건너뛴다. 같은 페이지를 새로 찍은 사진은 바이트가 달라 걸리지 않는다.
2. **본문 등록** — `upsert_source_page(language, ocr_text, confirmed_text, image_hash)`: DB가 confirmed_text를 정규화(NFKC, 모든 공백·줄바꿈 제거. 띄어쓰기가 없는 일본어도 같은 규칙)한 뒤 SHA-256을 계산한다. 같은 사용자의 같은 본문이면 기존 page_id를 반환한다. 같은 본문을 다른 언어로 등록하면 거부(LANGUAGE_MISMATCH).
3. **캐시 확인** — `get_cached_generation(page_id, llm_model, prompt_version, meaning_language, level, requested_count)`: 같은 사용자가 같은 본문·조건으로 만든 결과가 있으면 반환하고, 백엔드는 LLM을 호출하지 않는다. 생략한 조건은 프로필 값, 없으면 기본값(ko, beginner, 10)으로 채워 반환한다.
4. **단어장 생성** — `create_vocab_list(page_id, llm_model, prompt_version, entries, …)`: 캐시 미스면 먼저 llm_generations에 결과를 기록한다(in_source는 본문·예문을 같은 규칙으로 정규화한 뒤 비교, lemma 중복 제거 포함). 그다음 단어장을 만들고 결과를 vocab_entries로 복사하며 words를 upsert한다. saved_at은 NULL이다. 같은 요청이 동시에 여러 번 와도 행 잠금(FOR UPDATE)으로 단어장은 하나만 생긴다.
5. **사용자 저장** — `save_vocab_list(list_id, title)`: saved_at을 기록한다. (학습 이력 user_words는 v2에서 퀴즈 제출 시 갱신한다.)
6. **번역·요약 캐시 확인** — `get_cached_text_result(page_id, task, llm_model, prompt_version, target_language)`: 저장된 번역·요약이 있으면 반환하고 LLM을 생략한다.
7. **번역·요약 저장** — `save_text_result(page_id, task, llm_model, prompt_version, status, translation, summary, details, target_language)`: LLM 성공 후 호출한다. status는 ok / needs_review만 받는다.
8. **실패 기록** — `log_error(stage, error_code, error_message, page_id, llm_model, prompt_version, details)`: 어느 단계든 실패하면 백엔드가 별도 호출로 기록한다. 로그 저장 실패가 사용자 요청을 실패시키지 않도록 try/except 안에서 호출한다.

그 밖에 `db_contract_version()`(현재 2)으로 백엔드가 DB 버전을 확인한다. v2까지 함수·컬럼을 추가만 했으므로 버전은 2 그대로다.

### v2 흐름 (책 단위, 자동 분석)

1. **책** — `create_book`. 사용자가 선택한 책 한 권이 RAG 검색과 퀴즈의 범위다.
2. **분석 작업** — `create_analysis_job(request_id, book_id)`로 시작하고, 단계마다 `update_analysis_job`으로 상태·단계·결과를 기록한다. 앱은 `get_analysis_job`으로 화면을 복원한다.
3. **페이지 등록** — `register_book_page(book_id, page_number, …)`. 원문 확인을 필수로 하지 않으므로 OCR 텍스트를 그대로 confirmed_text로 넣는다. 최신 버전과 같으면 그 버전을 반환하고, 다르면 새 버전을 만든다. 같은 책에 동시 요청이 와도 책 행 잠금으로 버전 번호가 겹치지 않는다.
4. **단어장·요약** — v1과 같다(`create_vocab_list`, `save_text_result`). page_id가 버전이므로 결과가 자동으로 그 버전에 연결된다. 품사(pos)와 원문 위치(source_offset)도 저장한다.
5. **색인** — `save_page_chunks`. 최신 버전만 가능하다.
6. **질문** — `match_book_paragraphs(book_id, 질문 임베딩)`로 문단을 찾고, 답변 후 `save_qa_log`로 질문·답변·근거 문단을 저장한다.
7. **퀴즈** — 백엔드가 service_role로 `create_quiz`, 앱은 `get_quiz`로 문항(정답 제외)을 받고, 백엔드가 `submit_quiz`를 한 번 호출한다. DB가 채점하고 user_words의 복습 상태를 갱신한다.
8. **복습·연속일** — `get_review_words`, `get_study_streak`(퀴즈 제출일, 한국 시간).

생성과 저장을 나눈 이유: LLM 결과는 저장 여부와 관계없이 llm_generations에 남으므로 같은 조건으로 다시 요청해도 재호출이 없고, 사용자는 결과를 확인한 뒤 원할 때만 저장한다. 항목을 단어장별로 복사하므로 항목을 지워도 캐시에는 영향이 없다.

### 조회

- **내 단어장 목록**: saved_at IS NOT NULL, saved_at 최신순. 제목, 날짜, 항목 수를 반환한다.
- **단어장 상세**: vocab_entries + words를 position 순으로 반환한다. LLM 호출 없음.
- **단어별 모아보기**(활용방안 ②): word_id로 내 단어장 전체의 항목을 모아 책별 뜻·예문을 비교한다.
- 번역·요약 다시 보기: 단어장의 page_id로 page_text_results를 최신순 조회한다. LLM 호출 없음.
- 실패 로그: 팀만 Supabase 대시보드(SQL Editor)에서 조회한다. 앱에서는 조회할 수 없다.
- (v2) 책의 페이지 목록·색인 상태: `get_book_pages`. 질의응답 이력: `get_qa_logs`. 단어장 생성 설정: `get_vocab_list_settings`.

### 삭제

- 단어장 삭제 → 항목이 CASCADE로 함께 삭제된다.
- 항목 단건 삭제 → 허용. position에 빈 번호가 생겨도 정렬에는 문제가 없다.
- 본문 삭제 → 그 본문의 단어장·항목·번역·요약이 모두 삭제된다. 실패 로그는 남고 page_id만 NULL이 된다.
- words는 공유 테이블이라 삭제하지 않는다.
- (v2) 책 삭제 → 모든 버전의 페이지와 그 단어장·항목·번역·요약·문단, 분석 작업, 퀴즈, 질의응답 기록이 함께 삭제된다. 단어 학습 이력(user_words)은 **그 책에만 있던 단어만 삭제**하고, 다른 책(또는 책 없는 페이지)에도 있는 단어는 정답·오답·복습 이력을 유지한다(삭제 직전에 트리거가 계산).
- 미저장 결과·오래된 로그 정리: 일정 기간이 지난 saved_at IS NULL 단어장과 오래된 로그를 주기적으로 삭제한다. 기간은 미정이며 아직 구현하지 않았다.

### 중복 처리 규칙

| 상황 | 처리 | 근거 제약 |
| --- | --- | --- |
| 같은 파일을 다시 업로드 | OCR 생략, 기존 page 재사용 | 인덱스 (user_id, image_hash) |
| 같은 본문을 다시 등록 (같은 사용자, 책 없는 페이지) | 기존 page 재사용 | UNIQUE(user_id, content_hash) WHERE book_id IS NULL |
| 같은 본문 + 같은 조건 (같은 사용자) | 캐시 결과 재사용, LLM 미호출 | llm_generations 캐시 키 UNIQUE (user_id 포함) |
| 같은 본문 + 같은 조건 (다른 사용자) | 재사용하지 않고 새로 생성 | 캐시 키에 user_id 포함 |
| 같은 page에서 같은 결과로 다시 요청 (동시 요청 포함) | 기존 단어장 반환 | UNIQUE(page_id, generation_id) + 행 잠금 |
| 한 단어장 안에 같은 단어 (ran / running) | lemma 기준 첫 항목만 유지 | UNIQUE(list_id, word_id) |
| 여러 단어장에 같은 단어 | words는 공유, 뜻·예문은 항목별로 따로 저장 | UNIQUE(language, lemma, reading) |
| 같은 페이지·언어·작업·모델의 번역·요약을 다시 저장 | 덮어쓰지 않고 기존 행 반환 | page_text_results 캐시 키 UNIQUE |
| (v2) 같은 책 페이지에 같은 원문 재등록 | 최신 버전 반환 | 최신 버전 content_hash 비교 |
| (v2) 같은 책 페이지에 다른 원문 | 새 버전 생성 | UNIQUE(book_id, page_number, version) + 책 잠금 |
| (v2) 같은 문단 색인 재전송 | 기존 개수 반환 | UNIQUE(page_id, embed_model, chunk_index) |
| (v2) 분석 작업·질의응답 재전송 (같은 ID, 같은 내용 / 다른 내용) | 기존 행 반환 / 충돌 | UNIQUE(user_id, request_id) |
| (v2) 퀴즈 재제출 (같은 submission_id·같은 답안 / 다른 답안 / 다른 ID) | 저장된 결과 / SUBMISSION_CONFLICT / ALREADY_ANSWERED | UNIQUE(user_id, submission_id), UNIQUE(question_id) + 응시 잠금 |

## 사용자 식별과 보안

Supabase 익명 인증으로 시작하고, 모든 테이블에 RLS를 적용한다. 앱과 백엔드는 anon(publishable) 키 + 사용자 JWT로만 접근한다.

### 익명 인증

- 앱 첫 실행 시 익명 로그인 → auth.users에 사용자 생성 → 트리거가 profiles 행을 만든다.
- 나중에 이메일/소셜 로그인을 붙이면 같은 user id에 계정을 **연결**한다(`updateUser({ email })` / `linkIdentity`). 새로 가입(`signUp`)하면 다른 user id가 되어 기존 단어장이 연결되지 않는다. Supabase에서 manual linking을 켜야 한다.
- 익명 로그인은 기본적으로 IP당 시간당 30회로 제한된다. 데모처럼 한 곳에서 여러 명이 동시에 쓸 때는 미리 올려 둔다.
- 한계: 익명 상태에서 앱을 삭제하거나 기기를 바꾸면 단어장을 복구할 수 없다. 시제품 범위에서는 허용 가능한지 팀 확인 필요.

### RLS 정책

| 테이블 | 읽기 | 쓰기 |
| --- | --- | --- |
| profiles | 본인 행만 (id = auth.uid()) | 본인 행 수정만 |
| source_pages | user_id = auth.uid() | 함수 통해서만, 본인 행 삭제 허용 |
| llm_generations | 불가 (함수만 접근) | 함수 통해서만 |
| vocab_lists | user_id = auth.uid() | 함수 통해서만, 본인 행 삭제 허용 |
| vocab_entries | 상위 단어장의 user_id = auth.uid() | 함수 통해서만, 본인 항목 삭제 허용 |
| words | 모두 허용 | 함수 통해서만 |
| page_text_results | user_id = auth.uid() | 함수 통해서만 |
| error_logs | 불가 (팀만 대시보드에서) | log_error 함수로만 |
| user_words | user_id = auth.uid() | status만 수정, 나머지는 submit_quiz |
| books | user_id = auth.uid() | create_book, 이름 변경·삭제 허용 |
| page_chunks | user_id = auth.uid() | save_page_chunks |
| analysis_jobs | user_id = auth.uid() | 작업 함수 |
| quiz_attempts · quiz_answers | user_id = auth.uid() | create_quiz(service_role), submit_quiz |
| quiz_questions | user_id = auth.uid(), **correct_choice_id 제외** | create_quiz(service_role)만 |
| qa_logs · qa_log_sources | user_id = auth.uid() | save_qa_log |

쓰기 함수는 SECURITY DEFINER로 만들되, 함수 안에서 auth.uid()로 소유권을 직접 확인하고 search_path를 고정한다. anon 키만으로는(로그인 없이) 호출할 수 없다. 내부 함수(회원가입 트리거, 정규화·설정 함수)는 API로 호출할 수 없도록 권한을 막았다. Supabase advisor에 남은 경고(SECURITY DEFINER 함수, 익명 사용자 정책, 정책 없는 llm_generations·error_logs)는 이 설계에 따른 의도된 항목이다.

### 백엔드 접근 방식 (확정)

- **확정: 사용자 JWT 전달.** 백엔드가 앱에서 받은 사용자 토큰으로 RPC를 호출한다. RLS가 그대로 적용되어 백엔드 버그가 있어도 다른 사용자 데이터를 건드릴 수 없다.
- **(v2) service_role은 함수 2개에만.** `create_quiz`(정답 등록)와 `expire_stale_analysis_jobs`(전체 사용자 정리)는 사용자 JWT로 호출할 수 없다. 사용자가 정답을 만들거나 볼 수 있으면 채점이 의미가 없기 때문이다. 키는 백엔드 서버 환경변수에만 두고 앱·저장소에는 절대 포함하지 않는다. 유출되면 대시보드에서 즉시 교체한다.

## DB 테스트 결과

테스트 110개를 모두 통과했다(v1 51개 2026-10-23, v2 59개 2026-11-22~24, 실제 Supabase DB). v2 적용 후 v1 테스트도 다시 실행해 모두 통과했다. 처음 계획한 pgTAP 대신, 테스트 파일을 Supabase SQL Editor에 붙여넣어 실행하는 방식으로 바꿨다. 각 파일은 하나의 트랜잭션에서 실행한 뒤 롤백하므로 테스트 데이터가 남지 않는다. 사용자 A·B 두 테스트 계정으로 권한을 확인하고, 테스트 문장은 직접 작성한 것만 쓴다.

| 파일 | 항목 수 | 확인 내용 | 결과 |
| --- | --- | --- | --- |
| rpc_test.sql | 26 | 단어장 함수 전체: 본문 등록·중복, 캐시 적중·미스, 생성·저장, 트랜잭션 롤백, in_source 계산, 다른 사용자 접근 차단, 삭제, 일본어 처리, 설정값 검증 | 26/26 통과 |
| text_results_test.sql | 12 | 번역·요약 저장·캐시, task와 내용 일치, 오류 결과 거부, 다른 사용자·직접 insert·anon 차단, 페이지 삭제 시 함께 삭제 | 12/12 통과 |
| books_rag_test.sql | 20 | 책 생성, 페이지 등록·같은 원문 재등록·새 버전, v1 페이지 호환, 최신 버전만 색인·검색, 책 단위 검색, 모델·차원 분리, 1024차원, 페이지 목록·색인 상태, 다른 사용자·anon 차단, 책 삭제 시 함께 삭제 | 20/20 통과 |
| quiz_jobs_test.sql | 22 | 분석 작업 생성·재전송·충돌·상태 전이·실패, 퀴즈 생성 권한(service_role), 정답 숨김, 채점, 재전송 시 저장된 결과, SUBMISSION_CONFLICT·ALREADY_ANSWERED, 복습 간격, 책 삭제 시 단어 이력 규칙 | 22/22 통과 |
| words_qa_test.sql | 17 | 품사·원문 위치(AI 위치 검증), 단어장 설정 조회, 학습 언어, 질의응답 저장·재전송·충돌·버전 변경 후 유지, 연속일, 중단 작업 정리, 다른 사용자·anon 차단 | 17/17 통과 |
| error_log_test.sql | 13 | 실패 기록, 잘못된 값 거부, 긴 메시지 자르기, 1분 30개 제한, 사용자 조회·직접 insert·anon 차단, 페이지 삭제 후 로그 유지, source(backend·frontend·ai) 구분 | 13/13 통과 |

별도로 실제 AI 출력(v1.1.1) 샘플로 단어장 생성과 캐시 재사용을 확인했고, 로컬 DB에서 동시 요청 3개가 단어장 1개만 만드는 것, 같은 퀴즈 제출 2개가 동시에 와도 한 번만 반영되는 것을 확인했다. 실행 기록: `database/tests/rpc_test_result.md`.

## 팀 결정 사항

20개 중 18개가 확정됐다. 남은 것은 보관 기간(미정)과 조회 경로 최종 확인이며, 둘 다 DB 스키마를 바꾸지 않는다.

| # | 결정 항목 | 합의 대상 | 결과 | 상태 |
| --- | --- | --- | --- | --- |
| 1 | LLM 출력 JSON 형식 | 서용준 | AI v1.1.1. 항목마다 lemma, surface_form, context_meaning, example_sentence, 일본어는 reading. example_sentence는 본문 문장 그대로 | 확정 |
| 2 | 백엔드의 DB 접근 방식 | 이상민 | 사용자 JWT 전달, service_role 미사용 | 확정 |
| 3 | 조회 경로 | 이상민, 일라이아스 | 쓰기는 백엔드가 RPC로, 단어장 조회는 앱에서 테이블 직접(RLS). RPC.md에 예시 있음 | 팀 확인 필요 |
| 4 | 로그인 방식 | 전원 | 익명 인증으로 시작, 정식 계정은 계정 연결로 전환 | 확정 |
| 5 | 원서 이미지 보관 | 전원 | 저장하지 않음. 재업로드 확인용 image_hash만 저장 | 확정 |
| 6 | 미저장 결과·로그 보관 기간 | 전원 | 기간을 정한 뒤 주기적 삭제 작업 등록 | 미정 |
| 7 | 학습 수준 값 | 서용준 | beginner / intermediate / advanced, 기본 beginner (AI와 같은 값) | 확정 |
| 8 | 생성 단어 수 범위 | 서용준 | 1~50, 기본 10 | 확정 |
| 9 | 지원 언어 | 전원 | 영어·한국어·일본어 (중국어 제외). 뜻 언어는 사용자별, 기본 한국어 | 확정 |
| 10 | LLM 캐시 범위 | 이상민 | 사용자별 캐시 (전체 공유 캐시에서 변경) | 확정 |
| 11 | 번역·요약 저장 | 서용준, 이상민 | 페이지 단위·사용자별 저장, 오류 결과는 저장 안 함 | 확정 |
| 12 | 실패 로그 | 팀장 | 실패만 기록, 백엔드·프론트·AI 모두 사용(source로 구분), 팀만 대시보드에서 조회 | 확정 |
| 13 | 의미 검사 결과의 DB 기록 | 서용준, 이상민 | 이번 범위에서 제외. 검사는 백엔드가 하고 fail·uncertain은 저장하지 않음 | 확정 |
| 14 | (v2) 원문 수정 | 전원 | 새 버전 행으로 저장, 최신 버전만 사용, 이전 이력 유지 | 확정 |
| 15 | (v2) RAG 검색 범위 | 전원 | 사용자가 선택한 책 한 권 | 확정 |
| 16 | (v2) 임베딩 모델 | 서용준 | Qwen3-Embedding-0.6B (`qwen3-embedding:0.6b`), 1024차원 | 확정 |
| 17 | (v2) 책 삭제 | 전원 | 책의 모든 데이터 삭제. 다른 책에도 있는 단어의 이력은 유지, 그 책에만 있던 단어의 이력은 삭제 | 확정 |
| 18 | (v2) 품사·원문 위치 | 전원 | position은 화면 순서, 원문 위치(source_offset)와 품사(pos)는 따로 저장 | 확정 |
| 19 | (v2) 퀴즈 | 이상민 | 객관식, DB 채점, 정답은 service_role로만 등록, 전체 제출 1회(submission_id), 재학습은 새 응시, 책 단위 | 확정 |
| 20 | (v2) 분석 작업 | 이상민 | pending / running / done / failed + stage, request_id로 중복 방지, 15분 미갱신 시 JOB_TIMEOUT | 확정 |

## 남은 과제

DB 쪽에서 더 바꿀 것은 없다. 아래는 다른 파트나 설정에서 해야 하는 일이다.

- [ ] v2 함수 연결: 책·페이지, RAG, 분석 작업, 퀴즈, 질의응답 (이상민, 서용준, 일라이아스)
- [ ] 백엔드 서버에 service_role 키 설정, 중단 작업 정리 주기 호출 (이상민)
- [ ] AI 단어장 출력에 pos(영어 소문자) 추가, source_offset 기준 확인 (서용준)

- [ ] 백엔드에서 `save_text_result` / `get_cached_text_result` 호출 연결 (이상민)
- [ ] 백엔드·프론트·AI 각 파트의 예외 처리에서 `log_error` 호출 (각 담당자). 이 작업 전까지 error_logs는 비어 있다
- [ ] Supabase 대시보드: manual linking 켜기, 데모 전 익명 로그인 제한 상향
- [ ] 보관 기간을 정한 뒤 미저장 단어장·오래된 로그 자동 삭제 (2단계)
- [ ] 앱에 본문 확인·수정 단계 추가 (confirmed_text는 사용자가 확인했다는 전제)

## 변경 이력

| 날짜 | 마이그레이션 | 변경 내용 |
| --- | --- | --- |
| 2026-11-24 | words_qa | 품사·원문 위치, 학습 언어, 질의응답 기록, 학습 연속일, 단어장 설정 조회, 중단 작업 정리 |
| 2026-11-24 | quiz_jobs | 분석 작업, 퀴즈(응시·문항·응답)·채점, 복습 이력, 책 삭제 시 단어 이력 정리 |
| 2026-11-22 | books_rag | 책, 페이지 번호·원문 버전, pgvector, page_chunks, RAG 검색(책 단위·최신 버전) |
| 2026-10-23 | error_logs_source | 실패 로그에 source(backend / frontend / ai), stage app·network 추가 |
| 2026-10-21 | error_logs | 실패 로그 테이블과 log_error 함수 추가 |
| 2026-10-21 | security_index_fixes | 트리거 함수 API 호출 차단, 외래키 인덱스 3개 |
| 2026-10-21 | page_text_results | 번역·요약 저장 테이블과 함수 2개 추가 |
| 2026-10-21 | default_level_beginner | 기본 레벨을 beginner로 변경 |
| 2026-10-19 | rpc_hardening (이상민) | 사용자별 캐시, 입력 검증 강화, 동시 요청 처리, db_contract_version |
| 2026-10-16 | rpc_functions | 단어장 RPC 함수 5개 |
| 2026-10-16 | init | 스키마 v0.3 (테이블 7개, RLS, 회원가입 트리거) |
