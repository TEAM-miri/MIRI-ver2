"""Backend adaptation of ocr.zip single-page-guard-0.1 (provisional heuristics)."""
import io
import math

from fastapi import HTTPException
from PIL import Image, ImageOps
from ai.ocr import arrange_pages

MESSAGES = {
    "IMAGE_TOO_DARK": "사진이 너무 어두워요. 밝은 곳에서 다시 촬영해 주세요.",
    "IMAGE_TOO_BRIGHT": "사진이 너무 밝아 글자를 확인하기 어려워요. 빛 반사를 피해서 다시 촬영해 주세요.",
    "MULTIPLE_PAGES_SUSPECTED": "양면 촬영이 의심돼요. 한 페이지만 화면에 담아 다시 촬영해 주세요.",
    "NO_TEXT": "글자를 충분히 찾지 못했어요. 본문을 크게 담아 다시 촬영해 주세요.",
    "LOW_OCR_CONFIDENCE": "글자가 선명하지 않아요. 초점을 맞춰 다시 촬영해 주세요.",
}


class RetakeRequired(HTTPException):
    def __init__(self, reason: str):
        self.reason = reason
        super().__init__(422, MESSAGES[reason])


def inspect_exposure(image_bytes: bytes) -> None:
    # Called only after image format, size, frame count and decoding validation.
    with Image.open(io.BytesIO(image_bytes)) as source:
        frame = ImageOps.exif_transpose(source)
        frame.thumbnail((1024, 1024))
        hist = frame.convert("RGB").convert("L").histogram()
    total = sum(hist)

    def percentile(fraction):
        count = 0
        for value, frequency in enumerate(hist):
            count += frequency
            if count >= total * fraction:
                return value
        return 255

    low, high = percentile(0.01), percentile(0.99)
    if high <= 35 and high - low <= 20:
        raise RetakeRequired("IMAGE_TOO_DARK")
    if low >= 245 and high - low <= 10:
        raise RetakeRequired("IMAGE_TOO_BRIGHT")


def validate_ocr_quality(result: dict) -> None:
    """Screen OCR layout/confidence; never report malformed provider data as a retake."""
    try:
        if not isinstance(result, dict) or result.get("status") != "succeeded":
            raise ValueError()
        sources = result["analyzeResult"]["readResults"]
        if not isinstance(sources, list):
            raise ValueError()
        scores = []
        has_text = False
        for source in sources:
            lines = source.get("lines", [])
            if not isinstance(lines, list):
                raise ValueError()
            for line in lines:
                text = line.get("text", "")
                if not isinstance(text, str):
                    raise ValueError()
                has_text |= bool(text.strip())
                words = line.get("words", [])
                if not isinstance(words, list):
                    raise ValueError()
                for word in words:
                    value = word.get("confidence")
                    if isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value) and 0 <= value <= 1:
                        scores.append(value)
        if len(sources) > 1:
            raise RetakeRequired("MULTIPLE_PAGES_SUSPECTED")
        if not has_text:
            raise RetakeRequired("NO_TEXT")
        pages = arrange_pages(result, layout="auto")
        if any(page["layout"] == "spread" for page in pages):
            raise RetakeRequired("MULTIPLE_PAGES_SUSPECTED")
        if len(scores) >= 10 and sum(v < 0.5 for v in scores) / len(scores) >= 0.6:
            raise RetakeRequired("LOW_OCR_CONFIDENCE")
    except (ValueError, KeyError, TypeError, AttributeError, OverflowError):
        raise HTTPException(502, "OCR 서버가 잘못된 응답을 반환했습니다.") from None
