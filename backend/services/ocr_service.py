import os
import re
import asyncio
import httpx
from fastapi import HTTPException
from urllib.parse import urlsplit
from backend import config  # noqa: F401
from dataclasses import dataclass
from starlette.concurrency import run_in_threadpool
from ai.ocr import arrange_pages
from ai.text_cleanup import clean_pages
from backend.services.ocr_quality import RetakeRequired, validate_ocr_quality


@dataclass(frozen=True)
class OCRResult:
    text: str
    review_required: bool = False
    language: str = 'en'


def prepare_ocr_result(result: dict) -> OCRResult:
    # Reuse the AI team's geometry and cleanup implementation, without its CLI
    # file output or synchronous network calls. This API accepts one book page.
    validate_ocr_quality(result)
    pages = arrange_pages(result, layout="single")
    cleaned = clean_pages(pages)
    text = cleaned["body_text"].strip()
    if len(text) > 15000:
        raise HTTPException(422, "텍스트가 너무 많습니다. 1회 1페이지만 촬영해 주세요.")
    if not cleaned["can_generate"] or not _is_valid_text(text):
        raise RetakeRequired("NO_TEXT")
    language = 'ja' if re.search(r'[ぁ-ゟ゠-ヿ]', text) else 'ko' if re.search(r'[가-힣]', text) else 'en'
    han_only = bool(re.search(r'[一-鿿]', text)) and language == 'en'
    if han_only:
        language = 'ja'
    return OCRResult(text, han_only or cleaned["status"] == "needs_review" or cleaned["change_count"] > 0, language)

AZURE_VISION_ENDPOINT = os.getenv("AZURE_VISION_ENDPOINT")
AZURE_VISION_KEY = os.getenv("AZURE_VISION_KEY")

def _is_valid_text(text: str) -> bool:
    """
    추출된 텍스트가 노이즈(영수증 무늬 등)가 아닌 유효한 언어(영/한/일)인지 정규식으로 검증합니다.
    """
    if not text.strip():
        return False

    # 공백 제거 후 순수 글자수 산출
    text_without_spaces = re.sub(r'\s+', '', text)
    if len(text_without_spaces) < 15:
        return False

    # 영어, 한국어, 일본어(히라가나, 가타카나, 한자)만 매칭
    valid_chars = re.findall(r'[a-zA-Z가-힣ぁ-んァ-ヶ一-龥]', text_without_spaces)

    # 유효한 글자의 비율이 50% 미만이면 본문이 아닌 쓰레기 데이터로 간주
    valid_ratio = len(valid_chars) / len(text_without_spaces)
    return valid_ratio >= 0.5

async def extract_text_from_image(image_bytes: bytes) -> OCRResult:
    if not AZURE_VISION_KEY or not AZURE_VISION_ENDPOINT:
        raise HTTPException(500, "서버의 OCR 환경 설정이 누락되었습니다.")
    url = f"{AZURE_VISION_ENDPOINT.rstrip('/')}/vision/v3.2/read/analyze"
    headers = {"Ocp-Apim-Subscription-Key": AZURE_VISION_KEY}
    try:
        async with httpx.AsyncClient(timeout=10.0) as client:
            for attempt in range(3):
                response = await client.post(
                    url, headers={**headers, "Content-Type": "application/octet-stream"},
                    content=image_bytes,
                )
                if response.status_code != 429:
                    break
                if attempt < 2:
                    await asyncio.sleep(2 ** attempt)
            if response.status_code != 202:
                raise HTTPException(502, "외부 OCR 서버에 이미지를 제출하지 못했습니다.")
            location = response.headers.get("Operation-Location")
            # The subscription key must never be forwarded to another origin.
            origin, destination = urlsplit(url), urlsplit(location or "")
            if (not location or destination.scheme != "https"
                    or destination.netloc != origin.netloc):
                raise HTTPException(502, "OCR 결과 확인 URL이 올바르지 않습니다.")

            for _ in range(10):
                await asyncio.sleep(1)
                poll_response = await client.get(location, headers=headers)
                if poll_response.status_code == 429:
                    continue
                if poll_response.status_code != 200:
                    raise HTTPException(502, "OCR 결과 조회에 실패했습니다.")
                result = poll_response.json()
                state = result["status"]
                if state == "succeeded":
                    return await run_in_threadpool(prepare_ocr_result, result)
                if state not in {"notStarted", "running"}:
                    raise HTTPException(502, "OCR 서버에서 이미지 분석에 실패했습니다.")
            raise HTTPException(504, "OCR 분석 시간이 초과되었습니다.")
    except httpx.TimeoutException:
        raise HTTPException(504, "OCR 서버 응답 시간이 초과되었습니다.") from None
    except httpx.RequestError:
        raise HTTPException(502, "OCR 서버와 통신할 수 없습니다.") from None
    except (ValueError, KeyError, TypeError, AttributeError):
        raise HTTPException(502, "OCR 서버가 잘못된 응답을 반환했습니다.") from None
