"""Contract for the frontend's crop -> JPEG -> multipart file upload."""
import io

from PIL import Image

from backend import main
from backend.services.ocr_service import OCRResult
from tests.test_backend import client, GENERATED  # noqa: F401


def jpeg(image):
    buffer = io.BytesIO()
    image.save(buffer, format='JPEG', quality=95)
    return buffer.getvalue()


def upload(client, data):
    return client.post('/api/v1/scan',
        files={'file': ('photo.jpg', data, 'image/jpeg')},
        data={'include_summary': 'false'})


def test_changed_crop_uses_its_own_ocr_and_retry_reuses_only_that_crop(client):
    # Same filename and dimensions, different selected areas of one photo.
    original = Image.new('RGB', (160, 100), (100, 100, 100))
    original.paste((190, 190, 190), (80, 0, 160, 100))
    left = jpeg(original.crop((0, 0, 80, 100)))
    right = jpeg(original.crop((80, 0, 160, 100)))
    main.extract_text_from_image.side_effect = [OCRResult('Left text.'), OCRResult('Right text.')]

    for data, text in [(left, 'Left text.'), (right, 'Right text.'), (right, 'Right text.')]:
        assert upload(client, data).status_code == 200
        assert main.generate_vocabulary.call_args.args[0] == text

    assert [call.args[0] for call in main.extract_text_from_image.await_args_list] == [left, right]
    assert main.generate_vocabulary.await_count == 3


def test_dark_selected_region_is_rejected_before_ocr(client):
    cropped = jpeg(Image.new('RGB', (80, 100), 'black'))
    response = upload(client, cropped)
    assert response.status_code == 422
    assert response.json()['reason'] == 'IMAGE_TOO_DARK'
    main.extract_text_from_image.assert_not_awaited()
    main.generate_vocabulary.assert_not_awaited()


def test_no_text_in_selected_region_preserves_retake_response(client):
    from backend.services.ocr_quality import RetakeRequired
    main.extract_text_from_image.side_effect = RetakeRequired('NO_TEXT')
    response = upload(client, jpeg(Image.new('RGB', (80, 100), 'gray')))
    assert response.status_code == 422
    assert response.json()['reason'] == 'NO_TEXT'
    main.generate_vocabulary.assert_not_awaited()
