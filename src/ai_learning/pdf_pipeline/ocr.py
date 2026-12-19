"""Offline OCR engine wrapper supporting RapidOCR (Chinese+English) with Tesseract fallback."""

from __future__ import annotations

import logging
import subprocess
from dataclasses import dataclass, field
from pathlib import Path
from typing import Literal

logger = logging.getLogger(__name__)


@dataclass
class OcrLine:
    text: str
    confidence: float


@dataclass
class OcrResult:
    text: str
    lines: list[OcrLine] = field(default_factory=list)
    avg_confidence: float = 0.0
    engine: str = "none"
    error: str | None = None


class OcrEngine:
    """Lazy-loaded offline OCR runner."""

    def __init__(self, backend: Literal["rapidocr", "tesseract", "auto"] = "auto") -> None:
        self.backend = backend
        self._rapidocr = None
        self._resolved_backend: str | None = None

    def _init_rapidocr(self) -> bool:
        if self._rapidocr is not None:
            return True
        try:
            from rapidocr_onnxruntime import RapidOCR

            self._rapidocr = RapidOCR()
            self._resolved_backend = "rapidocr"
            return True
        except Exception as exc:  # pragma: no cover - environment dependent
            logger.warning("RapidOCR initialization failed: %s", exc)
            return False

    def recognize_file(self, image_path: Path) -> OcrResult:
        """Run OCR on an image file and return normalized lines and text."""
        if not image_path.exists():
            return OcrResult(text="", engine="none", error=f"Image not found: {image_path}")

        if self.backend in ("auto", "rapidocr"):
            if self._init_rapidocr():
                return self._run_rapidocr(image_path)
            if self.backend == "rapidocr":
                return OcrResult(
                    text="",
                    engine="rapidocr",
                    error="RapidOCR is unavailable; install rapidocr-onnxruntime.",
                )

        if self.backend in ("auto", "tesseract"):
            return self._run_tesseract(image_path)

        return OcrResult(text="", engine="none", error=f"Unsupported OCR backend: {self.backend}")

    def _run_rapidocr(self, image_path: Path) -> OcrResult:
        try:
            result, _elapsed = self._rapidocr(str(image_path))
            if not result:
                return OcrResult(text="", lines=[], avg_confidence=0.0, engine="rapidocr")

            lines: list[OcrLine] = []
            for item in result:
                # RapidOCR returns [box, text, score]
                if len(item) >= 3:
                    text = str(item[1]).strip()
                    try:
                        conf = float(item[2])
                    except (TypeError, ValueError):
                        conf = 0.0
                    if text:
                        lines.append(OcrLine(text=text, confidence=conf))

            full_text = "\n".join(line.text for line in lines)
            avg_conf = sum(line.confidence for line in lines) / len(lines) if lines else 0.0
            return OcrResult(
                text=full_text,
                lines=lines,
                avg_confidence=round(avg_conf, 4),
                engine="rapidocr",
            )
        except Exception as exc:  # pragma: no cover
            return OcrResult(text="", engine="rapidocr", error=str(exc))

    def _run_tesseract(self, image_path: Path) -> OcrResult:
        try:
            langs = self._detect_tesseract_langs()
            lang_arg = "chi_sim+eng" if "chi_sim" in langs else "eng"
            proc = subprocess.run(
                ["tesseract", str(image_path), "stdout", "-l", lang_arg],
                capture_output=True,
                text=True,
                check=False,
                timeout=60,
            )
            if proc.returncode != 0:
                return OcrResult(
                    text="",
                    engine="tesseract",
                    error=proc.stderr.strip() or f"tesseract exited with {proc.returncode}",
                )
            raw_lines = [line.strip() for line in proc.stdout.splitlines() if line.strip()]
            lines = [OcrLine(text=line, confidence=0.8) for line in raw_lines]
            return OcrResult(
                text="\n".join(raw_lines),
                lines=lines,
                avg_confidence=0.8 if lines else 0.0,
                engine=f"tesseract:{lang_arg}",
            )
        except Exception as exc:  # pragma: no cover
            return OcrResult(text="", engine="tesseract", error=str(exc))

    @staticmethod
    def _detect_tesseract_langs() -> set[str]:
        try:
            proc = subprocess.run(
                ["tesseract", "--list-langs"],
                capture_output=True,
                text=True,
                check=False,
                timeout=10,
            )
            return {line.strip() for line in proc.stdout.splitlines() if line.strip()}
        except Exception:
            return {"eng"}
