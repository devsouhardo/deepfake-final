from __future__ import annotations

import re
import time

from google import genai
from google.genai import errors as genai_errors
from google.genai import types
from tenacity import retry, retry_if_exception_type, stop_after_attempt, wait_exponential

from .config import Settings
from .gemini_prompt import AUDIO_DEEPFAKE_PROMPT, DEEPFAKE_PROMPT
from .grids import GridImage
from .parser import AnalysisResult, parse_gemini_response


class GeminiAnalysisError(Exception):
    pass


class GeminiResponseFormatError(Exception):
    pass


class RequestDeadlineExceededError(Exception):
    """Raised instead of starting a new Gemini attempt once the request deadline has
    passed. Deliberately NOT a subclass of GeminiAnalysisError and NOT included in any
    @retry(retry_if_exception_type(...)) below -- once it fires, tenacity must stop
    immediately rather than sleep for the next backoff and try again (#82)."""


def _check_deadline(deadline: float | None) -> None:
    if deadline is not None and time.monotonic() >= deadline:
        raise RequestDeadlineExceededError("Request deadline exceeded before starting a new Gemini attempt")


_EXPONENTIAL_BACKOFF = wait_exponential(multiplier=1, min=1, max=8)


def _wait_within_deadline(retry_state) -> float:
    """Exponential backoff between tenacity attempts, capped so it never sleeps
    past the request deadline. Without this, a request whose deadline has
    already expired would still burn tenacity's full backoff (up to 8s) before
    its next attempt's _check_deadline call gives up -- blowing past the
    "returns within the deadline plus a small margin" requirement (#82)."""
    base_wait = _EXPONENTIAL_BACKOFF(retry_state)
    deadline = retry_state.kwargs.get("deadline")
    if deadline is None:
        return base_wait
    remaining = deadline - time.monotonic()
    return max(0.0, min(base_wait, remaining))


class GeminiCallTracker:
    """Counts real Gemini API calls made while servicing one request.

    Passed by reference through the fallback/repair/retry call graph below so
    a single analyze_grids_with_gemini/analyze_audio_with_gemini invocation
    accumulates the true count across tenacity retries and primary/fallback
    attempts -- the backend's daily quota counter reconciles against this
    instead of assuming exactly one Gemini call per job (#51).
    """

    def __init__(self) -> None:
        self.count = 0

    def record(self) -> None:
        self.count += 1


AUDIO_VERDICT_PATTERN = re.compile(r"^(Yes|No) - Confidence: (100|[0-9]{1,2})%$")


def create_gemini_client(settings: Settings) -> genai.Client:
    http_options = types.HttpOptions(timeout=settings.request_timeout_seconds * 1000)
    if settings.gemini_use_vertex:
        if not settings.gcp_project:
            raise GeminiAnalysisError("GEMINI_USE_VERTEX is set but GOOGLE_CLOUD_PROJECT is empty")
        # Credentials come from ADC (the Cloud Run service account) — no API key.
        return genai.Client(
            vertexai=True,
            project=settings.gcp_project,
            location=settings.gcp_location,
            http_options=http_options,
        )
    return genai.Client(api_key=settings.gemini_api_key, http_options=http_options)


def _build_bounds_hint(total_frames: int | None = None, frame_bounds: tuple[int, int] | None = None) -> str:
    if frame_bounds is not None:
        lower, upper = frame_bounds
        return (
            f"\n\nFrame index bounds (critical):\n"
            f"- The visible frame labels range from {lower} to {upper}.\n"
            f"- Valid frame indices are {lower} to {upper} only.\n"
            f"- Never reference any frame outside this range."
        )
    if total_frames is None:
        return ""
    return (
        f"\n\nFrame index bounds (critical):\n"
        f"- The sequence contains exactly {total_frames} frames.\n"
        f"- Valid frame indices are 1 to {total_frames} only.\n"
        f"- Never reference any frame outside this range."
    )


# HTTP status codes on a google.genai.errors.ClientError that mean a different model
# cannot plausibly fix the failure, so retrying against the fallback model (and letting
# tenacity retry the whole thing again) just repeats the same failure for a wasted call:
#   400 INVALID_ARGUMENT   -- malformed request, same payload either model
#   401 UNAUTHENTICATED    -- bad/missing credentials, not model-specific
#   403 PERMISSION_DENIED  -- caller lacks access, not model-specific
#   429 RESOURCE_EXHAUSTED -- quota exhaustion, switching models doesn't restore quota
# Deliberately excludes 404 NOT_FOUND: that is how the SDK reports "this model isn't
# served on this platform" (#24), which the fallback model is specifically there to fix.
# The genai SDK does not raise a typed error for a safety-blocked response -- it comes
# back as a normal response with empty .text -- so safety blocks never reach this
# classification and are handled by the existing empty-response check instead.
_PERMANENT_CLIENT_ERROR_CODES = frozenset({400, 401, 403, 429})


def _is_permanent_gemini_error(exc: Exception) -> bool:
    """True if the fallback model (and tenacity's retry) should be skipped for this
    failure. Only classifies typed google.genai errors, which carry a real HTTP status
    in .code -- everything else (network errors, timeouts, our own GeminiAnalysisError
    from an already-failed fallback attempt) is treated as possibly transient, matching
    the fallback/retry behavior this codebase already relied on for those cases."""
    return isinstance(exc, genai_errors.ClientError) and exc.code in _PERMANENT_CLIENT_ERROR_CODES


def _generate_content_with_fallback(
    client: genai.Client,
    settings: Settings,
    *,
    contents: list[types.Part | str],
    config: types.GenerateContentConfig,
    call_tracker: GeminiCallTracker | None = None,
    deadline: float | None = None,
):
    _check_deadline(deadline)
    try:
        if call_tracker is not None:
            call_tracker.record()
        return client.models.generate_content(
            model=settings.gemini_model,
            contents=contents,
            config=config,
        )
    except Exception as exc:
        if _is_permanent_gemini_error(exc):
            raise
        if not settings.gemini_fallback_model or settings.gemini_fallback_model == settings.gemini_model:
            raise
        _check_deadline(deadline)
        try:
            if call_tracker is not None:
                call_tracker.record()
            return client.models.generate_content(
                model=settings.gemini_fallback_model,
                contents=contents,
                config=config,
            )
        except Exception as fallback_exc:
            if _is_permanent_gemini_error(fallback_exc):
                raise
            raise GeminiAnalysisError(
                f"Gemini primary model '{settings.gemini_model}' failed and fallback model "
                f"'{settings.gemini_fallback_model}' also failed"
            ) from fallback_exc


def _repair_response_with_gemini(
    client: genai.Client,
    settings: Settings,
    *,
    invalid_response: str,
    total_frames: int | None,
    frame_bounds: tuple[int, int] | None = None,
    call_tracker: GeminiCallTracker | None = None,
    deadline: float | None = None,
) -> str:
    if frame_bounds is not None:
        lower, upper = frame_bounds
    else:
        lower, upper = 1, total_frames if total_frames is not None else "N"
    repair_prompt = (
        "Your previous output violated the required format or frame bounds. "
        "Rewrite it to comply exactly.\n\n"
        "Output must be exactly two lines:\n"
        "Line 1: Yes - Confidence: X% OR No - Confidence: X%\n"
        "Line 2: Frames: none OR Frames: <comma-separated ranges>\n"
        "Rules: use comma+space separators, sorted non-overlapping ranges, no extra text.\n"
        f"Frame bounds: valid indices are {lower}..{upper}.\n"
        "If verdict is No, line 2 must be Frames: none.\n\n"
        f"Previous invalid output:\n{invalid_response.strip()}"
    )
    repair_response = _generate_content_with_fallback(
        client,
        settings,
        contents=[repair_prompt],
        config=types.GenerateContentConfig(
            temperature=0.0,
            max_output_tokens=64,
        ),
        call_tracker=call_tracker,
        deadline=deadline,
    )
    return (repair_response.text or "").strip()


def _parse_audio_payload(text: str) -> dict[str, object]:
    match = AUDIO_VERDICT_PATTERN.match(text.strip())
    if not match:
        raise GeminiResponseFormatError("Audio output must be exactly 'Yes - Confidence: X%' or 'No - Confidence: X%'")
    confidence = int(match.group(2))
    verdict = "deepfake" if match.group(1) == "Yes" else "authentic"
    return {
        "verdict": verdict,
        "confidence": confidence,
        "notes": text.strip(),
    }


def _repair_audio_response_with_gemini(
    client: genai.Client,
    settings: Settings,
    *,
    invalid_response: str,
    call_tracker: GeminiCallTracker | None = None,
    deadline: float | None = None,
) -> str:
    prompt = (
        "Your previous audio-analysis response violated the required format. "
        "Rewrite it as exactly one line and nothing else.\n\n"
        "Line must be exactly one of:\n"
        "Yes - Confidence: X%\n"
        "No - Confidence: X%\n\n"
        f"Previous invalid output:\n{invalid_response.strip()}"
    )
    repair_response = _generate_content_with_fallback(
        client,
        settings,
        contents=[prompt],
        config=types.GenerateContentConfig(temperature=0.0, max_output_tokens=128),
        call_tracker=call_tracker,
        deadline=deadline,
    )
    return (repair_response.text or "").strip()


@retry(
    stop=stop_after_attempt(3),
    wait=_wait_within_deadline,
    retry=retry_if_exception_type((TimeoutError, ConnectionError, GeminiAnalysisError)),
    reraise=True,
)
def analyze_grids_with_gemini(
    grid_images: list[GridImage],
    settings: Settings,
    *,
    client: genai.Client | None = None,
    total_frames: int | None = None,
    frame_bounds: tuple[int, int] | None = None,
    call_tracker: GeminiCallTracker | None = None,
    deadline: float | None = None,
) -> AnalysisResult:
    if not settings.gemini_use_vertex and not settings.gemini_api_key:
        raise GeminiAnalysisError("GEMINI_API_KEY is empty")
    if not grid_images:
        raise GeminiAnalysisError("No grids to analyze")

    client = client or create_gemini_client(settings)

    parts: list[types.Part | str] = [DEEPFAKE_PROMPT + _build_bounds_hint(total_frames, frame_bounds)]
    for grid_image in sorted(grid_images, key=lambda image: image.name):
        parts.append(types.Part.from_bytes(data=grid_image.data, mime_type=grid_image.mime_type))

    response = _generate_content_with_fallback(
        client,
        settings,
        contents=parts,
        config=types.GenerateContentConfig(
            temperature=0.0,
            max_output_tokens=64,
        ),
        call_tracker=call_tracker,
        deadline=deadline,
    )

    text = (response.text or "").strip()
    if not text:
        raise GeminiAnalysisError("Gemini returned empty response")

    try:
        return parse_gemini_response(text, total_frames=total_frames, frame_bounds=frame_bounds)
    except ValueError:
        repaired_text = _repair_response_with_gemini(
            client,
            settings,
            invalid_response=text,
            total_frames=total_frames,
            frame_bounds=frame_bounds,
            call_tracker=call_tracker,
            deadline=deadline,
        )
        if not repaired_text:
            raise GeminiResponseFormatError("Gemini returned empty repaired response")

        try:
            return parse_gemini_response(repaired_text, total_frames=total_frames, frame_bounds=frame_bounds)
        except ValueError as exc:
            raise GeminiResponseFormatError(f"Unrecoverable Gemini response format error: {exc}") from exc


@retry(
    stop=stop_after_attempt(3),
    wait=_wait_within_deadline,
    retry=retry_if_exception_type((TimeoutError, ConnectionError, GeminiAnalysisError)),
    reraise=True,
)
def analyze_audio_with_gemini(
    audio_bytes: bytes,
    mime_type: str,
    settings: Settings,
    *,
    client: genai.Client | None = None,
    call_tracker: GeminiCallTracker | None = None,
    deadline: float | None = None,
) -> dict[str, object]:
    if not settings.gemini_use_vertex and not settings.gemini_api_key:
        raise GeminiAnalysisError("GEMINI_API_KEY is empty")

    client = client or create_gemini_client(settings)
    base_mime = mime_type.split(";")[0].strip()
    response = _generate_content_with_fallback(
        client,
        settings,
        contents=[
            AUDIO_DEEPFAKE_PROMPT,
            types.Part.from_bytes(data=audio_bytes, mime_type=base_mime),
        ],
        config=types.GenerateContentConfig(temperature=0.0, max_output_tokens=32),
        call_tracker=call_tracker,
        deadline=deadline,
    )
    text = (response.text or "").strip()
    if not text:
        raise GeminiAnalysisError("Gemini returned empty audio response")

    try:
        return _parse_audio_payload(text)
    except GeminiResponseFormatError:
        repaired = _repair_audio_response_with_gemini(
            client,
            settings,
            invalid_response=text,
            call_tracker=call_tracker,
            deadline=deadline,
        )
        if not repaired:
            raise GeminiResponseFormatError("Gemini returned empty repaired audio response")
        try:
            return _parse_audio_payload(repaired)
        except GeminiResponseFormatError as exc:
            raise GeminiResponseFormatError(f"Unrecoverable Gemini audio response error: {exc}") from exc
