import io
import warnings

from fastapi import HTTPException
from PIL import Image, UnidentifiedImageError

FORMATS = {"image/jpeg": "JPEG", "image/png": "PNG", "image/webp": "WEBP"}
MAX_IMAGE_PIXELS = 25_000_000


def validate_image(data: bytes, content_type: str) -> None:
    """Validate the actual format and decode a bounded, single image."""
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("error", Image.DecompressionBombWarning)
            with Image.open(io.BytesIO(data)) as image:
                if image.format != FORMATS.get(content_type):
                    raise HTTPException(415, "파일 내용과 이미지 형식이 일치하지 않습니다.")
                if image.width * image.height > MAX_IMAGE_PIXELS:
                    raise HTTPException(413, "이미지 해상도가 너무 큽니다. 2,500만 화소 이하로 줄여 주세요.")
                if getattr(image, "n_frames", 1) != 1:
                    raise HTTPException(422, "한 장의 정지 이미지만 업로드해 주세요.")
                image.verify()
            with Image.open(io.BytesIO(data)) as image:
                image.load()
    except (Image.DecompressionBombWarning, Image.DecompressionBombError):
        raise HTTPException(413, "이미지 해상도가 너무 큽니다.") from None
    except (UnidentifiedImageError, OSError, ValueError, SyntaxError):
        raise HTTPException(422, "손상되었거나 실제 이미지가 아닌 파일입니다.") from None
