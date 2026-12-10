from copy import deepcopy

import pytest
from fastapi import HTTPException

from ai.ocr import arrange_pages
from backend.services.ocr_service import prepare_ocr_result


def line(text, x, y, width=700, height=20, **extra):
    return {"text": text, "boundingBox": [x,y,x+width,y,x+width,y+height,x,y+height], **extra}


def document(lines):
    return {"status": "succeeded", "analyzeResult": {"readResults": [
        {"width": 1000, "height": 1000, "lines": lines}
    ]}}


def test_horizontal_ai_order_and_cleanup_without_mutating_raw():
    raw = document([line("makes reading enjoyable.", 100, 225), line("Learning new words", 100, 200)])
    original = deepcopy(raw)
    assert prepare_ocr_result(raw).text == "Learning new words makes reading enjoyable."
    assert raw == original


def test_japanese_vertical_order_is_right_to_left():
    raw = document([line("物語を読むことが好きです。", 300, 200, 20, 500),
                    line("私は毎日図書館に行きます。", 400, 200, 20, 500)])
    result = prepare_ocr_result(raw)
    assert result.text.index("私は") < result.text.index("物語")
    assert arrange_pages(raw, layout="single")[0]["writing"] == "vertical"


def test_layout_candidates_do_not_pollute_llm_body_and_require_review():
    raw = document([line("Learning new words makes reading enjoyable.", 100, 200),
                    line("42", 480, 950, 20, 10)])
    result = prepare_ocr_result(raw)
    assert "42" not in result.text
    assert result.review_required


def test_low_confidence_review_is_preserved():
    raw = document([line("Learning new words makes reading enjoyable.", 100, 200,
                         words=[{"text": "Learning", "confidence": 0.6}])])
    assert prepare_ocr_result(raw).review_required


def test_no_body_stops_generation():
    with pytest.raises(HTTPException) as error:
        prepare_ocr_result(document([]))
    assert error.value.status_code == 422
