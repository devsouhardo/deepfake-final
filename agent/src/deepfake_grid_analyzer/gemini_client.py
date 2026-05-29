from __future__ import annotations

from pathlib import Path
import re

from google import genai
from google.genai import types
from tenacity import retry, retry_if_exception_type, stop_after_attempt, wait_exponential

from .config import Settings
from .gemini_prompt import DEEPFAKE_PROMPT
from .grids import GridImage
from .parser import AnalysisResult, parse_gemini_response


class GeminiAnalysisError(Exception):
    pass


class GeminiResponseFormatError(Exception):
    pass


AUDIO_DEEPFAKE_PROMPT = """You are a highly specialized audio deepfake detection expert. Your sole task is to determine whether the provided audio indicates deepfake/AI-generated or manipulated HUMAN SPEECH.

CRITICAL FILTERING INSTRUCTIONS:
- IGNORE all music, musical instruments, background music, and non-speech sounds.
- IGNORE sound effects, ambient noise, environmental sounds, and non-vocal audio.
- FOCUS EXCLUSIVELY on human speech and voice analysis.
- Only analyze sections containing intelligible human speech or human vocal elements.
- If audio contains only music/sound effects with no human speech, respond: "No - Confidence: 0%".

Temporal interpretation rules:
- The audio represents a continuous timeline.
- When you find deepfake evidence in human speech, localize it by second, 1-based.
- Treat each whole second as a discrete unit for analysis.

HUMAN SPEECH DEEPFAKE INDICATORS (Prioritized):

Tier 1 (Strong indicators of AI/deepfake speech):
- Synthetic speech patterns: robotic, emotionless, or unnaturally smooth vocal delivery.
- Voice synthesis artifacts: GAN noise, diffusion model distortions, VAE audio banding, digital compression artifacts in speech.
- Unnatural prosody: rhythm and intonation too perfect or inconsistent with natural human speech patterns.
- Missing natural vocal imperfections: no breathing sounds, swallowing, lip smacks, or natural voice cracks when expected.
- Overprocessed speech: missing subtle vocal variations, filler words (um, uh, er) absent when natural, no hesitations.

Tier 2 (Moderate indicators):
- Voice cloning markers: inconsistent voice characteristics within a single speaker's monologue.
- Speaker identity shifts: abrupt voice changes, inconsistent vocal timbre, unnatural speaker transitions in dialogue.
- Lip-sync artifacts: unnatural speech pacing, timing mismatches that suggest synthetic generation.
- Emotional inconsistencies: emotion/content mismatch, forced or inappropriate affective patterns.
- Breathing and pacing anomalies: unnatural speech rate changes, missing natural pauses, unnatural silence placement.

Tier 3 (Subtle indicators):
- Frequency domain inconsistencies: unnatural formant transitions, digitally smoothed spectral changes.
- Phonetic clarity issues: unnaturally perfect articulation, missing co-articulation effects between sounds.
- Background consistency: sudden background noise changes isolated to speech sections.

Important analysis rules:
- Base decisions ONLY on observable forensic evidence in human speech.
- Do NOT flag music or sound effects as deepfake (they are not your concern).
- Do NOT invent evidence; be specific about what you observe internally, but do not include explanations in the output.
- When you identify manipulation in speech, be aggressive about second-level localization internally.
- Flag every second where speech manipulation indicators are audible internally.
- Prioritize SENSITIVITY over specificity: flag borderline seconds with minor artifacts.

Output format (STRICT):
Respond with exactly one line and nothing else.

Line must be exactly one of:
Yes - Confidence: X%
No - Confidence: X%"""


AUDIO_VERDICT_PATTERN = re.compile(r"^(Yes|No) - Confidence: (100|[0-9]{1,2})%$")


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


def _generate_content_with_fallback(
    client: genai.Client,
    settings: Settings,
    *,
    contents: list[types.Part | str],
    config: types.GenerateContentConfig,
):
    try:
        return client.models.generate_content(
            model=settings.gemini_model,
            contents=contents,
            config=config,
        )
    except Exception:
        if not settings.gemini_fallback_model or settings.gemini_fallback_model == settings.gemini_model:
            raise
        try:
            return client.models.generate_content(
                model=settings.gemini_fallback_model,
                contents=contents,
                config=config,
            )
        except Exception as fallback_exc:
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
    )
    return (repair_response.text or "").strip()


@retry(
    stop=stop_after_attempt(3),
    wait=wait_exponential(multiplier=1, min=1, max=8),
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
) -> AnalysisResult:
    if not settings.gemini_api_key:
        raise GeminiAnalysisError("GEMINI_API_KEY is empty")
    if not grid_images:
        raise GeminiAnalysisError("No grids to analyze")

    client = client or genai.Client(api_key=settings.gemini_api_key)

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
        )
        if not repaired_text:
            raise GeminiResponseFormatError("Gemini returned empty repaired response")

        try:
            return parse_gemini_response(repaired_text, total_frames=total_frames, frame_bounds=frame_bounds)
        except ValueError as exc:
            raise GeminiResponseFormatError(f"Unrecoverable Gemini response format error: {exc}") from exc


@retry(
    stop=stop_after_attempt(3),
    wait=wait_exponential(multiplier=1, min=1, max=8),
    retry=retry_if_exception_type((TimeoutError, ConnectionError, GeminiAnalysisError)),
    reraise=True,
)
def analyze_audio_with_gemini(
    audio_path: Path,
    mime_type: str,
    settings: Settings,
    *,
    client: genai.Client | None = None,
) -> dict[str, object]:
    if not settings.gemini_api_key:
        raise GeminiAnalysisError("GEMINI_API_KEY is empty")
    if not audio_path.exists():
        raise GeminiAnalysisError("Audio file does not exist")

    client = client or genai.Client(api_key=settings.gemini_api_key)
    uploaded_file = client.files.upload(file=str(audio_path))
    response = _generate_content_with_fallback(
        client,
        settings,
        contents=[
            AUDIO_DEEPFAKE_PROMPT,
            types.Part.from_uri(file_uri=uploaded_file.uri, mime_type=mime_type),
        ],
        config=types.GenerateContentConfig(temperature=0.0, max_output_tokens=32),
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
        )
        if not repaired:
            raise GeminiResponseFormatError("Gemini returned empty repaired audio response")
        try:
            return _parse_audio_payload(repaired)
        except GeminiResponseFormatError as exc:
            raise GeminiResponseFormatError(f"Unrecoverable Gemini audio response error: {exc}") from exc
