"""Summary adapter shared by the standalone and reading APIs."""
from backend.services.text_service import generate_text


async def summarize_text(text, *, source_language, target_language='ko', user=None, page_id=None):
    result = await generate_text(text, source_language=source_language,
                                 target_language=target_language, task='summarize', user=user, page_id=page_id)
    result.pop('translation')
    result.pop('translation_segments')
    return result
