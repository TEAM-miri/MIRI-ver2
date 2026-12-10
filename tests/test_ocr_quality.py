import io

import pytest
from fastapi import HTTPException
from PIL import Image, ImageDraw
from backend import main
from backend.services.ocr_quality import (
    MESSAGES, RetakeRequired, inspect_exposure, validate_ocr_quality,
)
from backend.services.ocr_service import prepare_ocr_result
from tests.test_backend import PNG, client, mock_upstream  # noqa: F401


def image_bytes(color, text=False):
    image = Image.new("RGB", (400, 400), color)
    if text:
        draw = ImageDraw.Draw(image)
        for y in range(30, 360, 20):
            draw.text((30, y), "A readable book page with dark text.", fill="black")
    stream = io.BytesIO()
    image.save(stream, format="PNG")
    return stream.getvalue()


def ocr_result(scores=None, spread=False):
    lines = []
    for x in ([40, 650] if spread else [40]):
        for y in (50, 100, 150):
            lines.append({"text": "A readable sentence from the book.",
                "boundingBox": [x, y, x+250, y, x+250, y+20, x, y+20],
                "words": []})
    lines[0]["words"] = [{"confidence": score} for score in (scores or [])]
    return {"status": "succeeded", "analyzeResult": {"readResults": [
        {"width": 1000, "height": 1400, "lines": lines}]}}


@pytest.mark.parametrize("color,reason", [("black", "IMAGE_TOO_DARK"), ("white", "IMAGE_TOO_BRIGHT")])
def test_exposure_stops_before_paid_calls(client, color, reason):
    response = client.post("/api/v1/scan", files={"file": ("p.png", image_bytes(color), "image/png")})
    assert response.status_code == 422
    assert response.json() == {"detail": MESSAGES[reason], "status": "retake_required",
                               "reason": reason, "retake_required": True}
    main.extract_text_from_image.assert_not_awaited()
    main.generate_vocabulary.assert_not_awaited()


def test_bright_page_with_legible_text_is_not_rejected():
    inspect_exposure(image_bytes("white", text=True))


@pytest.mark.parametrize("kind,reason", [("spread", "MULTIPLE_PAGES_SUSPECTED"),
    ("pages", "MULTIPLE_PAGES_SUSPECTED"), ("empty", "NO_TEXT"),
    ("low", "LOW_OCR_CONFIDENCE")])
def test_ocr_retake_is_returned_without_claude(client, monkeypatch, kind, reason):
    result = ocr_result([0.4]*6+[0.9]*4 if kind == "low" else None, spread=kind == "spread")
    if kind == "pages":
        result["analyzeResult"]["readResults"] *= 2
    if kind == "empty":
        result["analyzeResult"]["readResults"][0]["lines"] = []
    async def extract(_):
        return prepare_ocr_result(result)
    monkeypatch.setattr(main, "extract_text_from_image", extract)
    response = client.post("/api/v1/scan", files={"file": ("p.png", PNG, "image/png")})
    assert response.status_code == 422
    assert response.json()["reason"] == reason
    assert response.json()["detail"] == MESSAGES[reason]
    main.generate_vocabulary.assert_not_awaited()


@pytest.mark.parametrize("scores", [[], [0.1]*9, [0.4]*5+[0.9]*5, [0.5]*10,
    [None, True, float("nan"), float("inf"), -1, 2, "0.1"]])
def test_missing_or_insufficient_low_confidence_does_not_force_retake(scores):
    validate_ocr_quality(ocr_result(scores))


@pytest.mark.parametrize("result", [None, {}, {"status": "succeeded", "analyzeResult": None},
    {"status": "succeeded", "analyzeResult": {"readResults": [None]}},
    {"status": "succeeded", "analyzeResult": {"readResults": [{"lines": [{"text": 42}]}]}}])
def test_malformed_provider_response_is_not_user_fault(result):
    with pytest.raises(HTTPException) as exc:
        validate_ocr_quality(result)
    assert exc.value.status_code == 502
    assert not isinstance(exc.value, RetakeRequired)


def test_no_pages_requests_retake():
    with pytest.raises(RetakeRequired) as exc:
        validate_ocr_quality({"status": "succeeded", "analyzeResult": {"readResults": []}})
    assert exc.value.reason == "NO_TEXT"
