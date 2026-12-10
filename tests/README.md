# 테스트 실행 안내

저장소 루트에서 백엔드 개발 의존성을 설치한 뒤 실행합니다.

```powershell
.\.venv\Scripts\python.exe -m pip install -r backend/requirements-dev.txt
.\.venv\Scripts\python.exe -m pytest -q
```

`pytest.ini`가 `tests/`와 `ai/tests/`를 함께 수집합니다. 외부 HTTP는 모의 응답으로 대체하므로 API 키나 과금이 필요하지 않습니다. `test_cross_branch_http.py`는 프론트 전송 코드와 로컬 HTTP 연동을 검사하므로 Node.js가 필요합니다.

## 검증 범위

- 이미지 업로드·OCR·단어장 응답: `test_backend.py`, `test_backend_edges.py`, `test_claude_and_images.py`, `test_upload_limit.py`
- JWT·호출 제한·요청 추적: `test_auth_and_requests.py`
- DB 저장·조회·권한 오류: `test_db_api.py`
- AI 계약·원문 매핑·의미 검사: `test_ai_branch_integration.py`, `test_handoff_v11.py`, `test_fin_contract.py`
- 요약 요청·응답·원문 참조·오류 처리: `test_summary_api.py`
- 번역 문단 대응·언어·경고·인증·오류 처리: `test_translation_api.py`
- 단어장＋요약 통합·실패 보존·시간 제한: `test_reading_api.py`
- 프론트와 백엔드의 HTTP 계약: `test_cross_branch_http.py`

독립 로컬 DB의 스키마·RLS·RPC 검증은 [db-schema/README.md](db-schema/README.md)를 따릅니다. 실제 Supabase에 테스트 데이터를 쓰는 검사가 아닙니다.

프론트 자체 검사는 frontend 폴더에서 실행합니다.

```powershell
npm.cmd test
npm.cmd run typecheck
npm.cmd run lint
```

## 기록과 실제 검증의 구분

실행 결과와 실제 API 단발 검증 기록은 [백엔드 인계서](../backend/HANDOFF.md)를 참고하세요. 자동 테스트 통과가 실제 사진의 OCR 정확도, AI 뜻·요약 품질 또는 Android의 DB 저장·재조회 전체 흐름을 보증하지는 않습니다.

`fixtures/ai_fin_v11_ja.json`은 이전 인계본의 실제 결과를 보존한 회귀 자료입니다. 과거 모델·프롬프트·난이도 값을 최신 설정으로 편집하지 마세요. `ai/examples/`와 `ai/evaluation/demo/`의 합성 자료는 실제 API 평가 결과와 구분합니다.
