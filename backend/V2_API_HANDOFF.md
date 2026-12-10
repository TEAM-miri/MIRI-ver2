# v2 백엔드 연결 계약 — 2026-11-24

이 변경은 backend/와 백엔드 테스트만 포함한다. 통합 실행에는 AI YONG-RAG edc0b40 계열(추천 모듈 포함), DB feat/db-v2-rag cd7d08d 마이그레이션 09·10이 별도로 필요하다. 프론트 코드는 이 커밋에 포함하지 않는다.

## 인증과 서버 설정

기존 경로, 작업 생성·조회, 퀴즈 조회·제출, 복습·추천은 사용자 JWT를 전달한다.
퀴즈 생성 RPC create_quiz만 service_role 전용이다. 프로젝트 루트의 로컬 .env 또는 서버 비밀 설정에 SUPABASE_SECRET_KEY(sb_secret_...) 또는 기존 SUPABASE_SERVICE_ROLE_KEY를 설정한다. 새 secret 키는 apikey 헤더로만 보내고 JWT로 보내지 않는다. 앱/EXPO_PUBLIC 변수/Git/응답/로그에 넣지 않는다. 미설정 시 503 QUIZ_SERVER_KEY_NOT_CONFIGURED.
생성 대상 사용자 ID는 인증 결과에서만 가져오고, 서버 키 호출 전 사용자 JWT로 책 소유권을 확인한다. 서버 키로 다른 조회나 제출을 수행하지 않는다.

## 책·페이지·RAG

- GET/POST /api/v1/books: 본인 책 목록/생성.
- DELETE /api/v1/books/{book_id}: 본인 책 삭제, DB cascade, 본인 OCR 캐시 정리. 반복 삭제는 deleted=false.
- GET/POST /api/v1/books/{book_id}/pages: 최신 페이지 목록/등록·수정.
- POST /api/v1/books/{book_id}/pages/{page_id}/index: DB의 확정 원문을 색인.
- POST /api/v1/books/{book_id}/questions: {question, meaning_language}.
- 페이지 ID는 원문 버전 ID. 최신 버전 미색인 시 이전 버전으로 대체하지 않는다.

## 비동기 분석 작업

POST /api/v1/jobs (multipart, HTTP 202): file, request_id(UUID), book_id, page_number, level(beginner/intermediate/advanced), word_count(1~20), meaning_language(ko/en/ja), source_language(선택), include_summary(기본 true).
응답 data: {job_id, status, is_new}.
GET /api/v1/jobs/{job_id}: DB 작업 상태·단계·결과 참조·실패 코드를 조회한다.
상태: pending / running / done / failed. stage: ocr / vocabulary / summary / indexing. OCR·단어 생성·요약·저장·색인에 맞춰 stage를 갱신한다. 단어 저장 검증 중에는 vocabulary가 다시 표시될 수 있다.
같은 사용자·request_id·이미지 SHA256·설정이면 같은 job_id. 다른 내용이면 409 JOB_CONFLICT. 중복 요청은 모델을 다시 실행하지 않는다.

새 작업은 OCR→페이지 등록→단어·요약→단어 의미 검사 및 단어장 생성→문단 색인 순서로 진행한다.
완료 result: page_id, vocabulary_list_id, entry_count, summary_status, indexed, settings(level/meaning_language), llm_model, prompt_version, requested_count.
DB job.result는 10,000자 제한이므로 전체 이미지/원문/단어 배열 대신 기존 결과 ID를 저장한다.
단어장 조회는 GET /api/v1/vocabulary/{vocabulary_list_id}; 사용자 저장 확정은 기존 POST /api/v1/vocabulary/{id}/save. 작업 완료만으로 saved_at을 설정하지 않는다.
요약은 기존 page_text_results 캐시에서 읽는다. summary_status=error이면 단어장만 성공할 수 있다.
실패 후 부분 결과 ID가 있으면 조회 가능하며, 다시 분석하려면 새 request_id를 사용한다.
기존 POST /api/v1/scan 동기 API는 유지한다. 기존 프론트가 자동으로 jobs로 전환되지는 않는다.

운영 제한: workers=1, 프로세스 내 최대 4개 분석 작업, 공통 GPU FIFO/동시성 제한 적용. 작업 전체는 360초 취소 예산을 사용하나 동기 모델 스레드는 종료까지 GPU 슬롯을 보유한다. 정상 종료 시 진행 작업을 failed로 기록한다. 강제 종료/전원 차단 때 업로드 이미지가 소실되므로 자동 재개는 지원하지 않는다. DB worker lease/heartbeat/recovery 계약은 추가 협의 대상이다. 사용자 JWT 만료 시 작업 상태 기록도 실패할 수 있다. 이 기능은 분산 작업 큐가 아니다.

## 퀴즈·추천의 후보 설정

llm_generations 직접 조회는 금지되어 있다. 기존 get_cached_generation RPC로 사용자 요청 설정과 저장된 generation_id가 일치하는지 확인한다.
후보는 선택 책의 최신 페이지에 연결된 최근 저장 단어장 20개 중 해당 설정에 일치하는 항목이다. 저장 확정(saved_at), 원문 포함(in_source)이 필요하다. 서로 다른 뜻 언어를 섞지 않는다.
공통 입력: book_id, meaning_language, level, llm_model, prompt_version, requested_count(생성 당시 요청 수).
설정을 생략/추측하지 말고 스캔 또는 작업 결과의 값을 보낸다. 기존 임의 단어장의 설정을 앱에서 복원하려면 안전한 단어장 설정 조회 RPC를 DB에 요청하는 것이 좋다.

POST /api/v1/quiz: 공통 입력 + question_count(기본5, 1~20). 서버가 저장된 단어의 뜻으로 객관식 4지선다를 구성한다. 선택지 부족 시 data.status=not_enough_words. 충분하면 data={attempt_id, questions:[get_quiz RPC 행]}.
GET /api/v1/quiz/{attempt_id}: 본인 응시. questions의 prompt/choices(id,text) 등을 사용. 제출 전 정답은 null.
POST /api/v1/quiz/{attempt_id}/submissions:
{ "submission_id":"UUID", "answers":[{"question_id":"UUID", "selected_choice_id":"선택지ID 또는 null"}] }
- 서버/DB가 채점. is_correct, 정답, 복습 날짜 입력은 받지 않는다.
- submit_quiz RPC 한 번으로 전체 답안 저장·채점·학습 이력·복습 갱신.
- 같은 ID·같은 내용: 기존 결과(is_new=false).
- 같은 ID·다른 내용: 409 SUBMISSION_CONFLICT.
- 같은 응시·새 ID: 409 ALREADY_ANSWERED. 재학습은 새 응시.
- 답 순서 무관, 문항 누락/중복/다른 문항/잘못된 선택지는 거부. null은 미응답(오답).
응답 data={attempt_id, submission_id, results:[submit_quiz RPC 행]}. results는 question_id, word_id, selected_choice_id, correct_choice_id, is_correct, correct_count, question_count, is_new.
GET /api/v1/quiz-attempts?book_id=...&limit=20&offset=0: 본인 응시 이력. 상세는 attempt id로 조회.
GET /api/v1/reviews/due?book_id=...&limit=20: get_review_words RPC 결과를 data.words에 반환. 날짜·정오답 수는 DB 값 사용.
GET /api/v1/recommendations: 공통 입력을 쿼리로 전달, limit 선택. 실제 quiz_answers 및 user_words 이력을 AI recommend에 전달. 빈 이력은 기본 추천이며 DB 실패를 빈 이력으로 바꾸지 않는다. 결과 캐시는 두지 않아 다음 요청부터 새 이력이 반영된다.

프론트 현재 제안(POST /quiz/submissions, choice_id, attempt_id 없는 화면 상태)과 다르므로 이 계약으로 연결해야 한다. 프론트 QUIZ_READY/LEARNING_READY도 아직 mock 조건이다. 이 백엔드 커밋만으로 앱의 해당 기능이 켜지지는 않는다.

## 검증

실제 Supabase+Ollama: 일본어 248페이지 등록·1024차원 색인·근거 답변·no_evidence·책 검색 격리·수정 전후 버전 격리·동일 내용 등록/색인 재사용 통과.
작업: 사진 한 장으로 pending→running→done, 단어 4개 생성·의미 검사·DB 생성·요약 저장·색인 완료. 같은 ID 재전송 동일 job_id, 다른 설정 409 확인.
추천: 실제 저장 단어 5개 반환. 복습 조회 200(현재 테스트 계정은 복습 대상 없음).
퀴즈: 실제 서버 비밀 설정 후 5문항 생성, 제출 전 정답 null, 4정답·1오답 채점 확인. 동시 재전송은 is_new=true/false로 한 번만 반영되고, 답 순서 변경 재전송도 기존 결과를 반환했다. 다른 답안은 SUBMISSION_CONFLICT, 새 제출 ID는 ALREADY_ANSWERED. 정오답 수가 한 번만 증가하고 next_review_at이 저장됐다. 다른 사용자 조회는404, 사용자 JWT의 퀴즈 생성·정답 직접 조회는403. 테스트 책 삭제 시 작업·퀴즈·단독 단어 이력 삭제, 다른 책에 남은 공통 단어 이력 보존까지 실제 DB에서 확인했다.
DB의 SQL 테스트 20개/추가 퀴즈 테스트를 이 백엔드 작업에서 실행했다고 주장하지 않는다.

## 후속 회귀 검증

2026-11-24: AI edc0b40를 로컬에 반영하고 패키지 import/URL 호환 변경을 보존했다. AI 파일은 백엔드 커밋에 포함하지 않는다. 새 단어 생성의 prompt_version을 edc0b40으로 변경해 이전 검증 정책의 캐시와 분리했다. 일본어 뜻 3개 요청에서 유효 항목 1개가 반환됐고, 일본어 뜻을 확인했다. 요청 수는 항상 채워지는 수가 아니다.

실제 한국어 요약 요청에 영어가 반환되는 문제가 있어 명백한 출력 문자 체계 불일치를 검사하고 한 번만 언어를 강조해 재시도한다. 재실패는502이며 정상 결과로 저장하지 않는다. 스캔 요약 재저장에도 같은 검사를 적용한다. DB text cache의 버전 키에 -lang1을 붙여 이전 결과와 분리한다. 이는 의미·역할·내용 완전성 검증이 아니다. 재시험에서 한국어 요약 및 248페이지 RAG 답·출처를 확인했다. 후속 변경에서 Ollama 요약 경로에 AI local_ai.review_summary를 연결했다(아래 참고).

프론트는 아직 QUIZ_READY/LEARNING_READY=USE_MOCK이며 이 문서의 신규 경로와 응답 구조로 별도 연결해야 한다. 서버 환경의 비밀 키는 프론트에 전달하지 않는다.

## 다단계 요약 검토 및 미연결 경로 점검

현재 Ollama 요약 경로: 초안 생성 → 출력 언어 확인 → AI review_summary → 독립 요약/주체·사건·확실성 검토/필요 시 재작성 → 최종 형식·근거 ID·언어 확인 → DB 저장.
단독 POST /text/summary, /scan의 요약, /jobs의 요약이 같은 경로를 사용한다. 기존 Anthropic 경로에는 로컬 Qwen 전용 검토를 적용하지 않는다.
AI 검토 알고리즘은 복제하지 않고 요청별 함수 컨텍스트에서 call_model만 백엔드 비동기 모델 전송으로 연결한다. 공유 전역 함수 교체 없이 기존 GPU 큐·시간 제한·오류 처리를 적용한다. 검토 요청 옵션 temperature=0/num_ctx=8192/2048 토큰, 검토 추가 호출 최대12회·90초 예산. 검토된 요약을 만드는 scan/summary HTTP 예산은180초, 사진 파이프라인 요약 예산은최대120초이다. 프론트도 이에 맞게 시간 제한을 조정하거나 jobs 조회를 사용해야 한다.

summary_metadata 또는 단독 응답 metadata에 review_version, review_status(passed/no_supported_points), review_model_calls를 추가한다. passed는 남은 항목이 검토를 통과했다는 뜻이며, 일부 제외·경고가 있으면 status=needs_review를 유지한다. 모든 항목이 제외되면 summary=null과 경고를 반환하고 DB에 저장하지 않는다. 검토 통신/형식 오류는502, 시간 초과는504. 사진 분석은 요약 오류 시 기존 단어 결과를 유지한다. 내용의 완전성이나 절대적 정확도를 보장하지 않는다.

캐시 키에는 miri-summary-review-edc0b40를 추가해 검토 전 캐시와 분리한다. 조회 시 검토 버전·상태를 확인하며 캐시 응답에도 검토 정보를 보존한다. 클라이언트의 passed 표시는 증거로 신뢰하지 않는다: 스캔 요약 재저장은 서버 캐시와 대조하거나 서버에서 재검토하고 결과가 달라지면422/409로 거부한다.

비동기 작업에서는 단계 변경 callback과 log_error 후처리도 연결했다. 작업 종료 후에도 실패 이벤트를 사용자 JWT로 기록하며 원문·모델 원본·키는 넣지 않는다. 로그 RPC 실패는 작업 결과를 바꾸지 않는다.

실제248페이지: 약32초, 추가 검토4회 후 근거 p4에 연결된 수술 성공·퇴원 요약이 남았다. status=needs_review, review_status=passed. DB 저장→재조회 캐시와 사진 파이프라인의 동일 캐시 재사용을 확인했다.

전체 대조 결과: OCR 정렬·정리/품질 검사, 단어 생성·출처 검사·의미 재검증, 번역, 요약 다단계 검토, 페이지 색인·RAG, 추천, 퀴즈·복습, 작업 상태, 오류 RPC가 백엔드 호출 경로에 연결되어 있다. 선택형 Claude 이미지 재검토와 CLI 배치/평가 스크립트는 의도적으로 자동 호출하지 않는다.
남은 외부 계약: RAG 질문 이력 영구 저장, pos/source_offset DB 필드, 단어장 설정 조회 RPC, 작업 강제 종료 복구/lease. 프론트 신규 API 연결·Android UI 전체 시험은 별도 작업이다. DB 계약이 없는 기능을 임의 RPC나 임시 메모리 저장으로 완료 처리하지 않는다.

후속 사진 시험: OCR→vocabulary→summary→indexing 단계 표시와 단어4개 저장·색인을 실제 작업에서 확인했다. 초안 형식 오류를 발견해 최신 AI와 같이 summary_points/warnings만 요청하도록 수정하고 생성 옵션도 temperature=0/num_ctx=8192/2048 토큰으로 정렬했다. 수정 후 사진 원문에서는 다단계 검토가 모든 항목을 제외(no_supported_points)해 요약을 저장하지 않았다. 이는 정상 요약 생성 성공이 아니라 검토 결과 보류이다. job.result의 summary_available, summary_review_status로 요약 유무를 구분한다. 기본 요약 검토/빈 결과/오류/캐시/클라이언트 재검토·작업 로그를 자동 시험했다.

같은 사진 OCR 원문을 AI local_ai.generate(summary)로 직접 실행한 비교 시험도 summary_points=[]/needs_review였다. 추가 진단은 p2·p4 unsupported, p3 independent missing_text. 백엔드 호출 누락과는 구분하며 AI 담당자의 검토 품질 조정 대상이다. 원본 사진·원문·실험 JSON은 커밋하지 않는다.


## 2026-11-25 DB 확장 연동 (DB 7ad5680 / FE 53020c0 / AI edc0b40)

이 절이 앞의 'DB 계약 없음', '프론트 USE_MOCK만 지원' 설명을 대체한다. DB 문서·마이그레이션과 프론트 최신 소스는 로컬 동기화했으며 백엔드 커밋에는 넣지 않는다.

- POST /api/v1/books/{book_id}/questions: 기존 요청에 선택 UUID request_id 추가. 정상 답변은 save_qa_log로 자동 저장하며 data.history={saved,qa_id,is_new}와 data.request_id 반환. request_id 생략 시 서버 생성. 이미 저장된 동일 request_id/book/question은 모델 재호출 없이 이력 응답(history_replay=true). 질문 또는 답변 언어를 바꾸면 새 ID를 사용해야 한다(DB에 요청 언어 없음). 동시 생성의 완전한 single-flight나 no_evidence 캐시는 제공하지 않는다.
- RAG 출처의 similarity는 실제 DB 검색값을 전달한다. no_evidence/index_pending은 null 답변을 억지 문자열로 저장하지 않으며 history={saved:false,reason:no_answer}. 저장 실패에도 답변은 유지하고 history.saved=false 및 QA_CONFLICT/history_unavailable 사유 제공. 프론트는 저장 실패를 사용자에게 안내해야 한다.
- GET /api/v1/books/{book_id}/questions?limit=20&before=<timezone-aware ISO>: data.logs와 next_before. RPC의 is_latest, 삭제된 문단의 null content/paragraph_id를 그대로 보존한다. cursor는 DB의 created_at 방식이며 같은 시각의 다수 행에 대한 복합 cursor는 DB 추가 협의 대상이다.
- POST /api/v1/pages/{page_id}/vocabulary: entries에 선택 pos(영문 소문자), source_offset(0 기반 Unicode 문자 인덱스) 허용. jobs 저장도 필드 보존. GET /vocabulary/{id}에도 반환. DB가 실제 surface_form 위치를 확인하고 틀리면 첫 위치로 보정한다. JS UTF-16 인덱스를 그대로 보내지 않는다.
- GET /api/v1/vocabulary/{list_id}/settings: get_vocab_list_settings의 단일 행을 data로 반환. 퀴즈·추천 후보도 이 RPC로 저장 설정을 검증하며 기존 HTTP 요청 설정 필드는 유지하므로 현재 프론트와 호환된다.
- GET /api/v1/study/streak: current_streak,longest_streak,studied_today,last_study_date. 한국 시간 계산은 DB가 담당한다.
- profiles.learning_language는 사용자 JWT로 프론트에서 직접 수정하는 DB 계약이다. 별도 백엔드 우회 API를 만들지 않았다.
- jobs는 120초마다 사용자 JWT로 현재 running stage를 갱신한다. 15분 만료와 최종 상태 보호는 DB 담당. get_analysis_job은 조회 시 만료 정리. JOB_MAINTENANCE_ON_STARTUP=true일 때 서버 시작 시 서버 전용 키로 expire_stale_analysis_jobs를 호출한다. 수동 정리는 python -m backend.services.job_maintenance. 정리 실패는 비밀 값 없이 기록하고 API 시작을 막지 않는다. 자동 재개는 지원하지 않는다.
- 비동기 OCR 실패도 IMAGE_TOO_DARK 등 재촬영 사유를 error_code로 보존한다. 프론트는 추가 오류 코드 표시를 연결할 수 있다.

검증: 백엔드/AI 자동 495개와 하위 22개 통과, 최신 프론트 테스트166개/lint/typecheck 통과. 실제 Supabase에서 Q&A 생성·동일 요청 재저장·충돌, 모델 없이 완료 질문 재조회, 이전 원문 버전의 is_latest=false, 삭제 문단의 null content/paragraph_id와 페이지 번호 보존, 품사/Unicode 위치 보정, 생성 설정/streak 조회를 검증했다. 임시 테스트 책은 정리했다. DB 시험용 문단 임베딩은 고정 벡터이며 실제 모델 검색 품질 검증이 아니다. 새 Ollama 추론은 /api/tags HTTP 502로 재검증하지 못했다.

최신 프론트에 jobs/quiz/learning API 코드는 존재하지만 실제 모드에서는 EXPO_PUBLIC_API_V1 및 기능별 JOBS/QUIZ/LEARNING 플래그가 필요하다. 추가 프론트 인계: 질문 request_id와 서버 이력 조회, 단어장 설정 RPC 기반 복구, pos/source_offset 저장 전달·조회 표시, streak·learning_language 화면 연결. 프론트 API가 생겼다는 것과 전체 UI 실연동 검증 완료는 구분한다.
# 단어 생성 실패 진단 (BE-FIN)

요약을 요청한 경우 단어 0개라도 요약·색인은 계속 처리한다. HTTP 성공 또는 작업 `done`은 모든 부분 결과의 성공을 뜻하지 않는다. 프론트는 아래 단어 상태를 별도로 표시해야 한다.

- 스캔 응답 `data.metadata.vocabulary_status`: `complete` / `partial` / `failed`.
- `vocabulary_error_code`: 후보가 없으면 `VOCABULARY_NO_CANDIDATES`, 후보가 모두 제외되면 `VOCABULARY_ALL_REJECTED`. 성공 시 null.
- `vocabulary_error_message`: 실패 시 사용자용 재시도 안내.
- `rejection_counts`: 사유별 제외 건수. `model_candidate_count`, `returned_word_count`, `missing_word_count`, `model_calls`와 함께 진단에 사용한다. 후보 수는 두 호출의 합계이므로 요청 개수보다 많을 수 있다.
- 작업 조회 `data.result`에도 `vocabulary_status`, `vocabulary_error_code`, `vocabulary_error_message`가 저장된다. 위 개수 필드와 `rejection_counts`는 `vocabulary_diagnostics`에 저장된다.
- 기존 `metadata.status=no_candidates`는 호환성을 위해 유지한다. 단어만 요청한 경우의 422 정책도 유지한다.

서버 로그에는 요청 ID·시도 번호·후보/통과 건수·제외 코드별 건수만 남긴다. 원문·단어·읽기 원본·키·JWT는 기록하지 않는다. 일본어 읽기 오류는 유효한 문장 ID를 복원하여 최대 한 번의 보충 호출에 수정 대상으로 전달한다. 읽기 검사는 완화하지 않는다.

프론트 담당자 적용 사항: `failed`면 빈 목록 안내 대신 `vocabulary_error_message`를 표시하고, 성공한 요약은 계속 표시한다. 이번 변경에는 프론트 코드를 포함하지 않는다.

