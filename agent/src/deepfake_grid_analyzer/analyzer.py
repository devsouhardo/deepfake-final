from __future__ import annotations

import time
from pathlib import Path

from .config import Settings, get_settings
from .contracts import (
    AudioAnalysisRequest,
    AudioAnalysisResponse,
    BatchAnalysisRequest,
    BatchAnalysisResponse,
)
from .gemini_client import (
    GeminiCallTracker,
    analyze_audio_with_gemini,
    analyze_grids_with_gemini,
    create_gemini_client,
)
from .grids import GridFrame, GridImage, build_contact_sheets, write_debug_grids


class BatchAnalyzer:
    def __init__(
        self,
        *,
        settings: Settings | None = None,
        model_version: str = "gemini-v1",
        save_grid_dir: Path | None = None,
    ) -> None:
        self._settings = settings or get_settings()
        self._model_version = model_version
        self._save_grid_dir = save_grid_dir
        self._gemini_client = (
            create_gemini_client(self._settings)
            if (self._settings.gemini_use_vertex or self._settings.gemini_api_key)
            else None
        )

    @property
    def settings(self) -> Settings:
        return self._settings

    def analyze(
        self,
        request: BatchAnalysisRequest,
        *,
        call_tracker: GeminiCallTracker | None = None,
        deadline: float | None = None,
    ) -> BatchAnalysisResponse:
        # A caller (server.py) can pass an explicit deadline anchored to when the HTTP
        # request started; otherwise default to one anchored to this call, since the
        # work between them (reading the body, parsing JSON) is local and negligible
        # next to the request_deadline_seconds budget (#82).
        deadline = deadline if deadline is not None else time.monotonic() + self._settings.request_deadline_seconds
        grid_frames = [
            GridFrame(
                frame_number=frame.frame_number,
                image_bytes=frame.image_bytes,
                content_type=frame.content_type,
                source_name=frame.field_name,
            )
            for frame in request.frames
        ]
        grid_images, manifest = build_contact_sheets(grid_frames)
        self._export_debug_grids(grid_images, manifest)
        result = analyze_grids_with_gemini(
            grid_images,
            self._settings,
            client=self._gemini_client,
            frame_bounds=(request.batch_start_frame, request.batch_end_frame),
            call_tracker=call_tracker,
            deadline=deadline,
        )

        return BatchAnalysisResponse(
            request_id=request.request_id,
            uid=request.uid,
            batch_index=request.batch_index,
            batch_verdict="deepfake" if result.is_deepfake else "authentic",
            confidence=result.confidence,
            suspicious_frame_numbers=result.frame_indices if result.is_deepfake else tuple(),
            status="ok",
            model_version=self._model_version,
            notes=result.raw,
        )

    def _export_debug_grids(self, grid_images: list[GridImage], manifest: list[dict[str, int | str]]) -> None:
        if self._save_grid_dir is None:
            return

        write_debug_grids(grid_images, manifest, self._save_grid_dir)


class AudioAnalyzer:
    def __init__(
        self,
        *,
        settings: Settings | None = None,
        model_version: str = "gemini-v1",
    ) -> None:
        self._settings = settings or get_settings()
        self._model_version = model_version
        self._gemini_client = (
            create_gemini_client(self._settings)
            if (self._settings.gemini_use_vertex or self._settings.gemini_api_key)
            else None
        )

    def analyze(
        self,
        request: AudioAnalysisRequest,
        *,
        call_tracker: GeminiCallTracker | None = None,
        deadline: float | None = None,
    ) -> AudioAnalysisResponse:
        deadline = deadline if deadline is not None else time.monotonic() + self._settings.request_deadline_seconds
        result = analyze_audio_with_gemini(
            request.audio_bytes,
            request.mime_type,
            self._settings,
            client=self._gemini_client,
            call_tracker=call_tracker,
            deadline=deadline,
        )

        return AudioAnalysisResponse(
            request_id=request.request_id,
            video_uuid=request.video_uuid,
            verdict=result["verdict"],
            confidence=result.get("confidence"),
            notes=result.get("notes"),
            model_version=self._model_version,
            status="ok",
        )
