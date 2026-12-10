# MIRI 백엔드

담당: 이상민. 2026-10-21 기준.

FastAPI에서 사용자 인증, 이미지 검사, Azure OCR, Claude 단어장 생성, 사용자 JWT 기반 DB RPC 저장·조회를 연결합니다. 최신 AI 계약과 검증 결과는 [인계서](HANDOFF.md)를 참고하세요.

## 코드 구성

- `main.py`: 앱 생성, 공통 미들웨어, 이미지 분석 API.
- `schemas.py`: 이미지 분석 응답 모델.
- `db_routes.py`: 페이지·단어장 저장 및 조회 API.
- `summary_routes.py`, `summary_schemas.py`: 요약 API와 요청·응답 모델.
- `services/`: OCR, 이미지 검증, Claude 호출, 요약, DB 통신.
- `auth.py`, `rate_limit.py`, `request_tracking.py`, `upload_limit.py`: 인증·호출 제한·요청 추적·업로드 제한.

AI 구현은 `../ai/`의 실행 코드를 사용하며 `ai/evaluation/`은 평가 자료만 보관합니다. 요약은 백엔드 API까지 구현되어 있고 앱 요약 UI는 아직 연결되지 않았습니다. `Miri_AI_v11_Full.zip`의 v1.1.1 공통 난이도·프롬프트와 단어장＋요약 통합 계약을 반영했습니다. 서버는 동기 AI CLI 대신 비동기 전송을 사용합니다.

## 실행

저장소 루트에서 실행합니다. Python 3.14에서 검증했습니다.

```powershell
py -3.14 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r backend/requirements-dev.txt
.\.venv\Scripts\python.exe -m uvicorn backend.main:app --reload
```

루트 `.env`를 직접 작성하거나 기존 파일에 필요한 변수만 추가하세요. 운영 환경변수가 `.env`보다 우선하며, `.env`는 Git 제외 대상입니다. 운영 설치는 `backend/requirements.txt`를 사용합니다. Swagger: http://localhost:8000/docs

- `AZURE_VISION_ENDPOINT`, `AZURE_VISION_KEY`: Azure Read v3.2.
- `ANTHROPIC_API_KEY`: Claude 키.
- `ANTHROPIC_MODEL`: 생성 모델. 없으면 `CLAUDE_MODEL`, 둘 다 없으면 `claude-haiku-5-5`. 실제 응답의 모델 ID를 캐시 키로 사용합니다.
- `CLAUDE_VALIDATION_MODEL`: 선택. 의미 검증 모델. 비어 있으면 생성 모델 설정을 사용합니다.
- `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`: 프로젝트 URL과 publishable 키(기존 anon 키도 지원). service_role/secret 키를 사용하지 않습니다.
- `CORS_ORIGINS`: 쉼표로 구분한 웹 origin. 기본 localhost:3000, localhost:5173. Expo 웹 origin은 별도로 추가합니다.
- `SCAN_REQUESTS_PER_MINUTE`: 사용자당 60초 동안 이미지 분석·단어장 생성·본문 요약 API의 합산 제한. 기본 5회.
- `SCAN_TIMEOUT_SECONDS`: 이미지 분석 및 본문 요약 요청의 전체 제한. 기본 90초.

## 이미지 분석

`POST /api/v1/scan`, multipart/form-data. `Authorization: Bearer <사용자 access token>` 필수.

- `file`: JPEG/PNG/WebP 단일 정지 이미지, 최대 15 MiB·2,500만 화소. 전체 multipart 최대 16 MiB.
- 사진 자르기는 앱에서 완료한 뒤 최종 JPEG를 같은 `file` 필드에 업로드합니다. 별도 crop API나 좌표 필드는 없습니다. 서버의 이미지 검사·OCR·단어장·요약은 이 파일의 영역만 기준으로 처리합니다. 잘라낸 바깥 영역은 서버에 전달되지 않습니다.
- 다른 영역으로 다시 자르면 이미지 바이트가 달라져 이전 OCR 캐시를 사용하지 않습니다. 동일한 최종 파일의 재전송은 기존 OCR 캐시 정책을 따릅니다. 자른 영역에 본문이 없거나 너무 어두운 경우 기존 재촬영 오류가 그대로 반환됩니다.
- `level`: beginner/intermediate/advanced. 기존 앱의 초급/중급/고급도 호환 입력으로 받아 AI 호출 전에 공통 값으로 변환합니다. 기본 초급. N3 등 등급 입력은 거부합니다.
- AI 팀의 fin 일본어 테스트 파일에 있는 N3는 현재 저장 API의 난이도가 아닙니다. 파일을 저장하려고 난이도만 바꾸면 생성 설정과 캐시 키가 달라지므로, 앱의 공통 난이도로 다시 생성해야 합니다.
- `word_count`: 1~20, 기본 10. 최대 개수이며 후보가 부족하면 적게 반환합니다.
- `source_language`: 선택, en/ko/ja. 생략 시 본문 문자로 추정합니다. 한자만 있는 본문은 일본어 후보로 처리하고 검토 안내를 표시합니다.
- `meaning_language`: en/ko/ja, 기본 ko. 단어 뜻과 통합 요약의 언어에 함께 적용됩니다.
- `include_summary`: boolean, 기본 true. false면 단어장만 생성합니다. 기본 분석은 OCR 후 Claude를 단어장·요약 순서로 최대 2회 호출합니다.

```json
{
  "status": "success",
  "data": {
    "extracted_text": "She ran to school.",
    "ocr_review_required": false,
    "vocabulary": [{
      "lemma": "run",
      "surface_form": "ran",
      "reading": null,
      "context_meaning": "달리다",
      "source_context": "She ran to school.",
      "example_sentence": "She ran to school."
    }],
    "metadata": {
      "model": "claude-haiku-5-5",
      "prompt_version": "miri-vocab-1.1.1",
      "source_language": "en",
      "meaning_language": "ko",
      "level": "beginner",
      "requested_word_count": 10
    }
  }
}
```

예시는 핵심 단어장 필드만 표시합니다. 실제 응답은 추가로 `summary`, `summary_points`, `summary_source_segments`, `summary_warnings`, `summary_metadata`를 반환합니다. `summary_metadata.status`는 ok/needs_review/error/disabled입니다. 실패·비활성 시 summary는 null이며 이미 생성한 단어장은 유지합니다. metadata.status는 단어장 상태(ok/no_candidates)이고 요약 상태와 별개입니다. 단어 후보가 없어도 요약은 반환할 수 있으므로 프론트는 빈 vocabulary만으로 전체 분석을 실패 처리하지 않도록 후속 연결이 필요합니다.

metadata에는 `pipeline_version=miri-reading-1.0.0`, `include_summary`, `pipeline_ms`도 포함됩니다. 단어장 RPC에는 기존 entries와 설정만 전달하며 요약 필드는 보내지 않습니다. 서버는 통합 결과를 캐시하지 않으며 기존 단어장 캐시를 통합 응답으로 재사용하지 않습니다.

요약은 최대 45초와 전체 분석의 남은 시간 중 짧은 제한을 적용합니다. 인증·업로드 시간도 전체 제한에 포함됩니다. 요약 시간 소진 시 summary_metadata.status=error로 반환하며, 단어장 생성 자체가 전체 제한 내 완료되지 않으면 504입니다.

예시는 핵심 필드만 표시합니다. 실제 metadata에는 schema_version, prompt_sha256, requested_model, status, api_called, llm_ms, usage도 포함됩니다.

`ai/ocr.py`의 읽기 순서 정렬과 `ai/text_cleanup.py`의 정제를 사용합니다. OCR 변경/검토 후보가 있으면 `ocr_review_required=true`입니다. 이미지 보정 Claude 호출은 기본 흐름에 추가하지 않았습니다.

AI v1.1의 구조화 출력, 표제어 중복, 일본어 읽기, 원문 포함, 활용형 포함, `example_sentence == source_context`를 검사합니다. 본문은 의미 검증과 같은 12,000자 상한을 적용하며 조용히 잘라내지 않습니다. 생성과 의미 검증은 각각 전체 45초 제한, 자동 재시도 없음입니다. OCR 제출 429는 최대 3회, 결과 조회는 최대 10회입니다.

## 원문 요약

`POST /api/v1/text/summary`, JSON. `Authorization: Bearer <사용자 access token>` 필수입니다.
앱은 scan 응답의 `extracted_text`와 `metadata.source_language`를 사용합니다. OCR 검토 안내가 있으면 사진과 본문을 먼저 비교하세요. 요약에는 추가 Claude 호출 1회가 발생하며 OCR·단어장 생성은 다시 실행하지 않습니다.

```json
{
  "text": "She visited the library.\n\nShe borrowed a book.",
  "source_language": "en",
  "target_language": "ko"
}
```

- `text`: 공백만 있는 입력은 거부, 최대 12,000자. 양끝 공백은 제거합니다.
- `source_language`: en/ko/ja 필수. `target_language`: en/ko/ja, 기본 ko.
- 응답: `status: "success"`, `data.extracted_text`, `source_segments`, `summary`, `summary_points`, `warnings`, `metadata`.
- `summary_points`: 최대 3개 `{ "text": "요약 문장", "source_ids": ["p1", "p2"] }`. `source_segments`에서 원문 구간을 찾을 수 있습니다. 존재하지 않는 참조·중복 참조·미요청 번역·잘린 응답은 502로 거부합니다.
- `summary`는 요약 문장을 줄바꿈으로 합친 표시용 문자열입니다. AI가 요약 없이 경고만 반환하면 null이며 `metadata.status`는 `needs_review`입니다. HTTP 200만으로 유효한 요약이 있다고 판단하지 말고 경고를 표시하세요.
- `metadata`: 실제 model, 요청 모델, prompt_version(`miri-text-1.0.0`), prompt_sha256, source/target_language, task(`summarize`), summary_scope(`provided_excerpt_only`), status, 소요 시간·usage를 포함합니다.

사용자가 제공한 본문만 요약합니다. 참조 검증은 구조 검증이며 요약의 의미 정확성을 보장하지 않습니다. page_id를 전달하면 요약 결과를 DB에 저장하고 캐시로 재사용합니다. 프론트는 별도로 이 API를 호출하고 결과·경고를 표시해야 하며 `/scan`은 이제 기본 요약을 포함합니다. 이 별도 API는 원문 수정 후 요약만 다시 요청할 때도 사용할 수 있습니다. Swagger `/docs`에서도 호출할 수 있습니다.

## 원문 번역

`POST /api/v1/text/translation`, JSON. 사용자 JWT가 필요하며 이미지 분석·요약과 호출 제한을 공유합니다.

```json
{
  "text": "She visited the library.\n\nShe borrowed a book.",
  "source_language": "en",
  "target_language": "ko"
}
```

입력은 요약과 동일하게 최대 12,000자이며 en/ko/ja를 지원합니다. target_language 기본값은 ko입니다. 기존 OCR의 extracted_text와 metadata.source_language를 전달하되, OCR 경고가 있으면 사진과 본문을 먼저 확인하세요.

응답은 `status: success`, `data.extracted_text`, `source_segments`, `translation`, `translation_segments`, `warnings`, `metadata`입니다. translation은 문단별 번역을 빈 줄로 합친 문자열이며 translation_segments는 `{source_id, text}` 배열입니다. 원문 문단과 정확히 같은 ID·순서·개수를 요구하고 누락·중복·빈 번역·미요청 요약은 502로 거부합니다. 원문과 목표 언어가 같으면 문단 내용도 같아야 합니다.

metadata에는 실제 모델, 프롬프트, source/target_language, task=translate, status=ok/needs_review, 소요 시간과 usage가 포함됩니다. 경고가 있으면 번역과 함께 표시하세요. 문단 구조 검증은 번역 의미의 정확성을 보장하지 않습니다.

사용자가 제공한 원문만 번역합니다. Claude 호출은 1회이며 재시도하지 않습니다. OCR 재호출은 없습니다. page_id가 있으면 사용자별 캐시 조회와 성공 결과 저장을 수행합니다. 개별 Claude 호출 45초 및 SCAN_TIMEOUT_SECONDS 전체 제한을 적용합니다. 기존 /scan은 단어장＋요약까지만 생성하므로, 프론트에서 번역이 필요할 때 이 API를 추가 호출해야 합니다. 번역 UI는 아직 연결되지 않았습니다.

## 저장·조회

[DB RPC 계약](../database/RPC.md)에 맞춰 다음 API를 제공합니다. 모두 사용자 JWT가 필요하며 계약 버전 2가 아니면 차단합니다.

- `POST /api/v1/pages`: 언어, OCR 본문, 사용자가 확인한 본문 등록.
- `GET /api/v1/pages/by-image/{image_hash}`: 사용자 소유 페이지 조회.
- `POST /api/v1/pages/{page_id}/cache`: 요청 설정에 맞는 캐시 조회.
- `POST /api/v1/pages/{page_id}/vocabulary`: 본문 근거·의미 검증 후 단어장 생성.
- `GET /api/v1/vocabulary/{list_id}`: 소유 단어장과 항목 조회.
- `POST /api/v1/vocabulary/{list_id}/save`: 생성된 소유 단어장을 저장 상태로 표시.

page_id가 없는 사진 분석은 DB에 저장하지 않습니다. 앱에서 원문 확인 표시 후 페이지 등록 → 단어장 생성 → 저장 표시 순서로 호출합니다. 새 응답의 metadata를 저장 요청까지 유지합니다. 요청 개수를 실제 반환 개수로 바꾸지 않습니다.

단어장 생성 시 서버가 소유 페이지의 confirmed_text와 실제 캐시 항목(캐시가 없으면 입력 항목)을 읽어 의미 검증합니다. 모두 pass일 때만 create_vocab_list를 호출합니다. fail/uncertain은 전체 요청을 422로 보류하며, 검증 API 장애도 통과시키지 않습니다. 재시도하면 의미 검증 비용이 다시 발생할 수 있습니다. 이 검사는 모델의 판단이며 정답 보증은 아닙니다.

DB `meaning_check`는 기존 RPC 정책대로 unchecked입니다. 서버 검토 결과를 해당 컬럼의 pass로 기록했다고 주장하지 않습니다. 사용자 JWT의 직접 RPC 실행 권한 및 기존 목록의 save API는 별도 의미 검증을 강제하지 않으므로, DB 전체의 검증 강제가 필요하면 DB 담당자와 신뢰할 수 있는 검증 증명·쓰기 권한 계약을 추가해야 합니다.

## 오류와 운영 범위

오류는 FastAPI `detail`에 전달됩니다. 401 인증, 403 권한, 404 소유 데이터 없음, 413 크기, 415 형식, 422 입력/원문/의미 검증 실패, 429 호출 제한, 502 외부 응답 오류, 503 DB/인증 서비스 또는 마이그레이션 문제, 504 시간 초과입니다.

응답의 `X-Request-ID`와 서버 단계별 시간 로그로 추적합니다. 로그에 JWT·키·본문·원시 공급자 오류를 기록하지 않습니다. `GET /health`는 프로세스 생존만 확인합니다.

호출 제한은 단일 프로세스 메모리 방식입니다. 공개 배포 전 공유 제한 저장소, 익명 계정 재발급 방지, 프록시 크기 제한·HTTPS를 점검해야 합니다. 휴대폰 실기기와 실제 DB 저장·재조회 전체 흐름은 별도 검증 대상입니다.

## 테스트

```powershell
# 루트: 백엔드 + AI 패키지. HTTP 통합에는 Node.js 24 필요.
.\.venv\Scripts\python.exe -m pytest -q
.\.venv\Scripts\python.exe -m pip check
# frontend에서
npm test
npm run typecheck
npm run lint
# tests/db-schema에서 (의존성 설치 후)
node integration.mjs
node rpc.mjs
```

자동 테스트는 외부 HTTP를 대체하며 키·과금이 필요 없습니다. 실호출 결과 및 아직 검증하지 않은 범위는 [HANDOFF.md](HANDOFF.md)에 구분했습니다.


## OCR 재촬영 응답 (ocr.zip 연동)

`single-page-guard-0.1`의 임시 판정 기준을 백엔드에 적용합니다. AI 원본 파일을 교체하지 않고 노출 검사와 OCR 결과 검사를 연결합니다. 이미지 형식·손상·용량 검사 후 노출 검사, Azure OCR 후 좌표·텍스트·신뢰도 검사 순서입니다. 재촬영 판정이면 Claude 호출은 진행하지 않습니다.

HTTP 422 응답 예시:

```json
{
  "detail": "사진이 너무 어두워요. 밝은 곳에서 다시 촬영해 주세요.",
  "status": "retake_required",
  "reason": "IMAGE_TOO_DARK",
  "retake_required": true
}
```

- `IMAGE_TOO_DARK`: 1~99 백분위 명도 범위가 20 이하이고 99 백분위 명도가 35 이하.
- `IMAGE_TOO_BRIGHT`: 1 백분위 명도가 245 이상이고 명도 범위가 10 이하. 빛 반사를 피하도록 안내하지만 국소 반사 탐지 기능은 아닙니다.
- `MULTIPLE_PAGES_SUSPECTED`: OCR 페이지가 여러 개이거나 글자 좌표 간격으로 펼친 양면이 의심되는 경우. 한 페이지의 다단 편집도 오탐할 수 있습니다.
- `NO_TEXT`: OCR 글자가 없거나 정제 후 유효한 본문을 충분히 얻지 못한 경우.
- `LOW_OCR_CONFIDENCE`: 유효한 단어 신뢰도가 10개 이상이고 그중 60% 이상이 0.5 미만. 초점을 맞추도록 안내하지만 이미지 자체의 흐림을 측정하지 않습니다.

명도는 EXIF 방향 보정 후 최대 1024px 축소 이미지에서 계산합니다. 원본 이미지는 변경하지 않습니다. 신뢰도 누락·표본 부족만으로 재촬영을 강제하지 않습니다. 손상된 공급자 응답은 사용자 재촬영 오류로 바꾸지 않고 502로 처리합니다. 기존 파일 검사 오류는 기존 HTTP 상태를 유지합니다.

임계값은 AI ZIP의 잠정 기준으로 실촬영 데이터 보정이 필요합니다. 정상 OCR을 보장하거나 모든 반사·흐림·양면을 탐지하는 품질 판정은 아닙니다. 프론트는 기존 `detail`을 표시할 수 있으며 사유별 화면은 `reason`으로 분기할 수 있습니다.


## 요약·번역 결과 캐시 RPC

DB 담당의 `20261021113846_page_text_results.sql` 및 RPC.md ⑥·⑦ 기준입니다. 기존 사용자 JWT를 그대로 사용하며 service_role 키는 사용하지 않습니다.

1. 사용자가 본문을 확인한 뒤 `POST /api/v1/pages`로 페이지를 등록합니다.
2. `POST /api/v1/text/summary` 또는 `/translation`에 기존 text, source_language, target_language와 **page_id**를 함께 보냅니다.
3. 서버가 소유 페이지의 confirmed_text·언어와 요청을 대조하고 `get_cached_text_result`를 호출합니다.
4. 적중이면 Claude를 호출하지 않고 반환합니다 (`metadata.api_called=false`, `metadata.cache_hit=true`).
5. 없으면 생성하고 `ok`·`needs_review`의 비어 있지 않은 결과만 `save_text_result`로 저장합니다.

```json
{"page_id":"등록한 페이지 UUID","text":"확인한 본문","source_language":"en","target_language":"ko"}
```

`/scan`에도 선택 multipart 필드 page_id를 제공합니다. 해당 페이지의 확인 본문과 OCR 결과·언어가 일치할 때 통합 요약에 같은 캐시를 사용합니다. 단어장 생성은 이 캐시와 별개입니다. 통합 요약 저장 상태는 **summary_metadata.status**이며 details에 summary_points, summary_source_segments, summary_warnings, summary_metadata를 저장합니다. 별도 본문 API는 metadata.status를 사용합니다. error·disabled·no_text는 저장하지 않습니다.

기존 클라이언트 호환을 위해 page_id가 없으면 생성만 수행합니다. 서버가 확인 전 OCR을 자동으로 confirmed_text에 등록하지 않습니다. 따라서 프론트가 페이지 등록 후 page_id를 전달해야 캐시·영구 저장이 활성화됩니다. both 작업은 이번 API 범위에 추가하지 않습니다.

조회·저장은 동일한 요청 모델명, 본문 프롬프트 버전, task, 대상 언어를 사용합니다. 실제 응답 모델명은 details의 metadata에 보존하여 모델 별칭으로 인한 캐시 미스를 방지합니다. 사용자별 DB 소유권 검사에 더해 본문·언어를 대조하고 캐시 내용의 문단 참조도 재검증합니다.

DB 오류는 별도 본문 API에서 실패로 반환하며 자동 재시도하지 않습니다. 통합 요약에서는 기존처럼 요약 단계 오류로 표시하고 단어장은 보존합니다. 의미 검사 결과를 DB에 기록하는 기능은 추가하지 않습니다.

검증: 로컬 전체 319 tests + 22 subtests 통과. 실제 Supabase에서 테스트용 사용자 JWT로 번역·요약 각각 cache miss → save → cache hit를 확인했습니다(Claude 호출 없음). 테스트 본문과 결과는 삭제했고 세션은 로그아웃했습니다. 테스트용 익명 계정/프로필은 남습니다.

## 재시도 처리 보완 (2026-10-22)

- 동일 사용자가 같은 이미지 바이트를 다시 업로드하면 성공한 OCR 결과를 최대 5분간 재사용합니다. 인증·업로드 검사·요청 횟수 제한은 매번 적용하며, 단어장 생성은 현재 난이도·단어 수·언어로 다시 실행합니다. 실패한 OCR은 저장하지 않습니다.
- OCR 캐시는 서버 프로세스 메모리 전용이며 최대 32건, 사용자당 2건입니다. 원본 이미지와 JWT는 저장하지 않습니다. 만료 항목은 다음 캐시 접근 시 제거되며, 서버 재시작 시 모두 없어집니다. 여러 워커 간 공유하지 않으므로 다른 워커에 도착한 재시도는 OCR을 다시 실행할 수 있습니다. 영구 저장/DB 캐시와는 별개입니다.
- 캐시 키는 인증된 사용자 ID와 업로드 이미지 SHA-256입니다. 같은 사진이라도 다시 인코딩하여 바이트가 바뀌면 적중하지 않습니다. AI 출력·단어장 생성 결과의 재사용이나 자동 유료 재시도는 추가하지 않았습니다.
- 저장 재시도는 기존 `upsert_source_page` → `create_vocab_list` → `save_vocab_list` 계약을 유지합니다. 같은 본문·언어·모델·프롬프트·학습 설정을 보내면 기존 페이지/단어장을 사용하며 최초 저장 시각을 보존합니다. 실 DB에서 동일 요청 반복을 확인했고, 응답 유실 후 수동 재시도는 API 모의 테스트로 확인했습니다. 동시 요청 경합과 앱 재시작 후의 복구까지 검증한 것은 아닙니다.
- 요약 실패 후에는 `POST /api/v1/text/summary`에 기존 응답의 `extracted_text`, `metadata.source_language`, `metadata.meaning_language`를 각각 `text`, `source_language`, `target_language`로 전달하면 됩니다. OCR·단어장 생성을 재호출하지 않습니다. 실패 시 기존 단어장은 유지하고 요약만 다시 요청합니다.
- 사용자가 본문을 확인해 등록한 `page_id`가 있으면 함께 전달하여 기존 DB 캐시를 사용합니다. 없다면 생성만 수행하며 미확인 본문을 DB에 자동 등록하지 않습니다. 프론트 버튼/화면은 이번 작업 범위에 포함하지 않았습니다.


## 오류 기록 RPC 연결 (2026-10-23)

인증이 완료된 백엔드 요청의 실패를 사용자 JWT로 `POST /rest/v1/rpc/log_error`에 기록합니다. DB의 `20261021130852_error_logs.sql` 적용이 필요합니다. 관리자 키는 사용하지 않습니다.

- 기록: OCR(`ocr`), 단어장 AI(`vocab_llm`), 요약·번역(`text_llm`), DB 쓰기(`db_save`), 기타 요청 실패(`other`). 요약만 실패하고 단어장을 200으로 반환하는 경우도 기록합니다.
- 항목: 내부 오류 코드, 요청 ID, HTTP 상태, 처리 시간. AI 응답 검증의 상세 사유는 서버 로그에 남고 DB에는 `AI_VALIDATION_FAILED`로 기록합니다. 본문·사진·JWT·키·원시 예외·AI 응답·의미 검증 판단 결과는 저장하지 않습니다.
- 원래 응답을 보낸 뒤, 요청당 최대 4건을 전체 2초 예산으로 전송합니다. 자동 재시도는 없습니다. RPC 실패/권한 오류/시간 초과는 서버 경고만 남기고 원래 응답을 바꾸지 않습니다. RPC의 null 반환은 DB 로그 속도 제한으로 처리합니다.
- 미인증 오류와 서버에 도착하기 전 앱 내부 오류는 저장하지 않습니다. 프론트 사진 전처리 오류는 프론트 담당의 별도 기록 연결이 필요합니다.
- 로그 읽기 권한은 그대로 유지합니다. 앱 사용자에게 error_logs 조회 권한을 부여하지 않았습니다. 보장은 best-effort이며 서버 강제 종료·네트워크 장애 때 기록이 유실될 수 있습니다.
- 검증: 전체 341 tests + 22 subtests 통과. 실제 사용자 JWT로 합성 오류를 보내 log_id=34 반환을 확인하고 테스트 세션을 로그아웃했습니다. 테스트 로그와 익명 계정은 남아 있으며, 테이블 직접 조회/삭제는 수행하지 못했습니다. 테스트 request_id: rpc-smoke-348ed39e-09e7-4670-9b9f-07a0e0e30be3.

V2 작업·퀴즈·추천·복습 API와 서버 키 설정: [V2_API_HANDOFF.md](V2_API_HANDOFF.md).
