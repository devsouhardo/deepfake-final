from __future__ import annotations

import base64
import mimetypes
from pathlib import Path
from typing import Callable, ContextManager

from google import genai

from .config import Settings, get_settings
from .contracts import (
    AudioAnalysisRequest,
    AudioAnalysisResponse,
    BatchAnalysisRequest,
    BatchAnalysisResponse,
)
from .gemini_client import analyze_audio_with_gemini, analyze_grids_with_gemini
from .grids import GridFrame, GridImage, build_contact_sheets, write_debug_grids
from .storage import temporary_workspace


WorkspaceFactory = Callable[[], ContextManager[Path]]


class BatchAnalyzer:
    def __init__(
        self,
        *,
        settings: Settings | None = None,
        model_version: str = "gemini-v1",
        workspace_factory: WorkspaceFactory | None = None,
        save_grid_dir: Path | None = None,
    ) -> None:
        self._settings = settings or get_settings()
        self._model_version = model_version
        self._workspace_factory = workspace_factory or temporary_workspace
        self._save_grid_dir = save_grid_dir
        self._gemini_client = (
            genai.Client(api_key=self._settings.gemini_api_key)
            if self._settings.gemini_api_key
            else None
        )

    @property
    def settings(self) -> Settings:
        return self._settings

    def analyze(self, request: BatchAnalysisRequest) -> BatchAnalysisResponse:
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
        workspace_factory: WorkspaceFactory | None = None,
    ) -> None:
        self._settings = settings or get_settings()
        self._model_version = model_version
        self._workspace_factory = workspace_factory or temporary_workspace
        self._gemini_client = (
            genai.Client(api_key=self._settings.gemini_api_key)
            if self._settings.gemini_api_key
            else None
        )

    def analyze(self, request: AudioAnalysisRequest) -> AudioAnalysisResponse:
        with self._workspace_factory() as workspace_root:
            workspace = Path(workspace_root)
            suffix = mimetypes.guess_extension(request.mime_type) or ".bin"
            audio_path = workspace / f"audio{suffix}"
            audio_path.write_bytes(_decode_base64(request.audio_base64))
            result = analyze_audio_with_gemini(audio_path, request.mime_type, self._settings, client=self._gemini_client)

        return AudioAnalysisResponse(
            request_id=request.request_id,
            video_uuid=request.video_uuid,
            verdict=result["verdict"],
            confidence=result.get("confidence"),
            notes=result.get("notes"),
            model_version=self._model_version,
            status="ok",
        )


def _decode_base64(value: str) -> bytes:
    return base64.b64decode(value.encode("ascii"), validate=True)
