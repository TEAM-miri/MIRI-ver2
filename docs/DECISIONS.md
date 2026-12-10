# 기술 결정 기록

| 항목 | 현재 선택과 근거 |
| --- | --- |
| 모바일 앱 | React Native, Expo SDK 58, Expo Router, TypeScript. 촬영·자르기와 화면 이동을 앱에서 처리 |
| 서버 | FastAPI와 Pydantic. 인증·입력 검증·OCR·모델 호출·DB 접근을 서버에서 조율 |
| 데이터 저장 | Supabase PostgreSQL, RLS와 RPC. 사용자 데이터 접근에는 사용자 JWT를 사용하며, 퀴즈 생성에 필요한 서버 전용 키는 서버에 보관 |
| OCR | Azure Vision Read v3.2. 자른 최종 이미지에서 본문을 추출하고, 정제 결과에 따라 원문 검토 안내를 제공 |
| 생성 모델 | 백엔드는 `LLM_PROVIDER=anthropic` 또는 `ollama`를 지원. 환경변수 기본 분기는 Anthropic이며, 로컬 통합 기준의 생성 모델은 `qwen3.5:4b`로 설정 |
| 문단 검색 | `qwen3-embedding:0.6b`의 1024차원 임베딩과 pgvector 사용. 사용자와 선택한 책을 기준으로 최신 페이지 버전만 검색 |
| 학습 설정 | `beginner`, `intermediate`, `advanced`. 단어 수 기본 10개, 허용 범위 1~20개. 원문 언어와 뜻 언어를 분리하며 뜻 언어 기본값은 `ko` |
| 단어장 신뢰성 | 표제어와 본문 활용형을 구분하고 예문과 출처 문맥을 보존. 의미 검증에서 실패하거나 판정이 불확실한 결과는 저장 성공으로 처리하지 않음 |
| 요약과 질문 분리 | 요약은 페이지 본문을 줄여 보여주고, 책 질문은 검색 결과에 근거해 답변과 출처를 반환. 지원 근거가 부족하면 결과를 보류할 수 있음 |

`FIN-2`에는 `ai/` 실행 모듈과 최신 의미 검증 프롬프트가 포함되어 있습니다. 실제 서비스 연결과 검증 절차는 [통합 안내](INTEGRATION.md)를 따릅니다.

[프론트엔드 설정](../frontend/README.md) · [DB 설계](../database/DESIGN.md) · [로컬 LLM 설정](../backend/LOCAL_LLM.md)
