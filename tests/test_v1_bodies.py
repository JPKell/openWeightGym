"""Phase 7 step 2: each /v1 body's fields are a Pydantic model, and its validator answers as it did before."""

import pytest

from loadcoach import api as model_api
from loadcoach.classifier import Invalid, validate
from loadcoach.rerank import checked as checked_rerank
from mirrorwall import api as images_api
from mirrorwall.graph_run import CALLER_FIELDS
from mirrorwall.requests import checked_request as checked_image
from mirrorwall.video import checked_request as checked_video
from soundroom import api as audio_api
from soundroom.front import VOICE_FIELDS
from soundroom.longform import JOB_FIELDS
from soundroom.requests import checked_generation, checked_script, checked_speech, checked_transcription
from turnstile import api
from turnstile.app import HOLD_FIELDS
from turnstile.media_jobs import BACKGROUND_FIELDS
from turnstile.responses import chat_request


@pytest.mark.parametrize(
    ("check", "refused", "says"),
    [
        (chat_request, Exception, "Unsupported Responses parameter."),
        (checked_image, ValueError, "Unsupported image settings: bogus"),
        (lambda body: checked_video(body, {}), ValueError, "Unsupported video settings: bogus"),
        (checked_rerank, ValueError, "Rerank accepts model, query, documents, top_n and return_documents."),
        (validate, Invalid, "Use model, state (or messages), questions and optional images/files and node."),
        (lambda body: checked_generation(body, {}), ValueError, "Unknown audio generation field(s): bogus"),
        (lambda body: checked_speech(body, {}), ValueError, "Unknown speech field(s): bogus"),
        (lambda body: checked_script(body, {}), ValueError, "Unknown script field(s): bogus"),
        (lambda body: checked_transcription(body, {}), ValueError, "Unknown transcription field(s): bogus"),
    ],
)
def test_a_v1_body_with_an_unknown_field_is_refused_as_before(check, refused, says):
    with pytest.raises(refused) as raised:
        check({"model": "m", "bogus": 1})
    assert str(raised.value) == says


def test_the_field_constants_are_the_models_fields():
    assert HOLD_FIELDS == api.names(api.Hold) == {"models", "seconds", "node"}
    assert BACKGROUND_FIELDS == ("background", "project", "conversation", "operation")  # in order: the first is not a label
    assert CALLER_FIELDS == images_api.names(images_api.WorkflowCall)
    assert VOICE_FIELDS == audio_api.names(audio_api.Voice)
    assert JOB_FIELDS == audio_api.names(audio_api.TranscriptionJob) and "async" in JOB_FIELDS
    assert images_api.names(images_api.VideoPoster) == {"b64_json"}
    assert model_api.names(model_api.Rerank) == {"model", "query", "documents", "top_n", "return_documents"}
