from __future__ import annotations

from dataclasses import dataclass
from functools import lru_cache
import importlib.util
import io
import os
import tempfile
from typing import Sequence

from pypdf import PdfReader
from pypdf.errors import FileNotDecryptedError, PdfReadError

STANDARD_CHUNK_SIZE = 900
DOCLING_CHUNK_SIZE = 1200
CHUNK_OVERLAP = 150
SUMMARY_CHAR_LIMIT = 15000


class PDFExtractionError(Exception):
    """Raised when a PDF cannot be opened or decrypted."""


@dataclass(frozen=True)
class Chunk:
    """Represents a single text chunk extracted from a PDF page."""

    file: str
    page: int
    text: str


@dataclass(frozen=True)
class ExtractionResult:
    """Holds extracted chunks, summary preview text, and non-fatal warnings."""

    chunks: list[Chunk]
    preview_text: str
    warnings: list[str]


def is_docling_available() -> bool:
    """Return True if the optional docling package is installed."""
    return importlib.util.find_spec("docling") is not None


@lru_cache(maxsize=1)
def _get_docling_converter():
    """Lazily import and cache a single DocumentConverter instance."""
    from docling.document_converter import DocumentConverter

    return DocumentConverter()


def chunk_text(
    text: str,
    chunk_size: int = STANDARD_CHUNK_SIZE,
    overlap: int = CHUNK_OVERLAP,
) -> list[str]:
    """Split text into overlapping chunks, preferring newline or space boundaries."""
    normalized = "\n".join(line.rstrip() for line in text.splitlines()).strip()
    if not normalized:
        return []
    if len(normalized) <= chunk_size:
        return [normalized]

    chunks: list[str] = []
    start = 0
    total_len = len(normalized)

    while start < total_len:
        end = min(start + chunk_size, total_len)
        if end < total_len:
            min_break = start + max(chunk_size // 2, 1)
            split_pos = normalized.rfind("\n", min_break, end)
            if split_pos == -1:
                split_pos = normalized.rfind(" ", min_break, end)
            if split_pos > start:
                end = split_pos

        piece = normalized[start:end].strip()
        if piece:
            chunks.append(piece)

        if end >= total_len:
            break

        next_start = max(end - overlap, start + 1)
        while next_start < total_len and normalized[next_start].isspace():
            next_start += 1
        start = next_start if next_start > start else end

    return chunks


def _validate_and_read_pypdf(filename: str, file_bytes: bytes) -> list[tuple[int, str]]:
    """Extract (page_number, text) pairs using pypdf, failing cleanly on encrypted PDFs."""
    try:
        reader = PdfReader(io.BytesIO(file_bytes))
    except PdfReadError as exc:
        raise PDFExtractionError(f"'{filename}' appears to be corrupted or unreadable.") from exc
    except Exception as exc:
        raise PDFExtractionError(f"Could not open '{filename}': {exc}") from exc

    if reader.is_encrypted:
        try:
            decrypt_status = reader.decrypt("")
        except Exception as exc:
            raise PDFExtractionError(
                f"'{filename}' is encrypted and could not be decrypted."
            ) from exc
        if decrypt_status == 0:
            raise PDFExtractionError(
                f"'{filename}' is password-protected. Please upload an unlocked PDF."
            )

    pages: list[tuple[int, str]] = []
    try:
        for page_num, page in enumerate(reader.pages, start=1):
            text = page.extract_text() or ""
            if text.strip():
                pages.append((page_num, text))
    except FileNotDecryptedError as exc:
        raise PDFExtractionError(
            f"'{filename}' is password-protected. Please upload an unlocked PDF."
        ) from exc
    except Exception as exc:
        raise PDFExtractionError(f"Failed while reading pages from '{filename}': {exc}") from exc

    return pages


def _extract_with_docling(file_bytes: bytes) -> list[tuple[int, str]]:
    """Convert PDF bytes to Markdown via Docling, exporting per page with whole-doc fallback."""
    tmp_path = ""
    try:
        with tempfile.NamedTemporaryFile(suffix=".pdf", delete=False) as tmp_file:
            tmp_file.write(file_bytes)
            tmp_path = tmp_file.name

        converter = _get_docling_converter()
        result = converter.convert(tmp_path)
        document = result.document

        extracted_pages: list[tuple[int, str]] = []
        pages_map = getattr(document, "pages", None)
        if isinstance(pages_map, dict) and pages_map:
            for page_no in sorted(pages_map.keys()):
                try:
                    page_md = document.export_to_markdown(page_no=page_no)
                except TypeError:
                    extracted_pages = []
                    break
                if page_md and page_md.strip():
                    extracted_pages.append((int(page_no), page_md))

        if not extracted_pages:
            full_md = document.export_to_markdown()
            if full_md and full_md.strip():
                extracted_pages.append((1, full_md))

        return extracted_pages
    finally:
        if tmp_path and os.path.exists(tmp_path):
            try:
                os.unlink(tmp_path)
            except OSError:
                pass


def process_uploaded_pdfs(
    files: Sequence[tuple[str, bytes]],
    deep_scan: bool = False,
) -> ExtractionResult:
    """Extract text and build overlapping chunks across one or more uploaded PDFs."""
    all_chunks: list[Chunk] = []
    preview_parts: list[str] = []
    preview_len = 0
    warnings: list[str] = []

    use_docling = deep_scan and is_docling_available()
    if deep_scan and not use_docling:
        warnings.append(
            "Deep scan was requested, but 'docling' is not installed. Using standard extraction."
        )

    for filename, file_bytes in files:
        pypdf_pages = _validate_and_read_pypdf(filename, file_bytes)

        pages: list[tuple[int, str]] = pypdf_pages
        chunk_size = STANDARD_CHUNK_SIZE

        if use_docling:
            try:
                docling_pages = _extract_with_docling(file_bytes)
                if docling_pages:
                    pages = docling_pages
                    chunk_size = DOCLING_CHUNK_SIZE
                else:
                    warnings.append(
                        f"Deep scan returned no content for '{filename}'; fell back to standard extraction."
                    )
            except Exception as exc:
                warnings.append(
                    f"Deep scan failed for '{filename}' ({exc}); fell back to standard extraction."
                )

        if not pages:
            if use_docling:
                warnings.append(
                    f"No readable text was found in '{filename}', even with Deep scan."
                )
            else:
                warnings.append(
                    f"No readable text was found in '{filename}'. If it is a scanned PDF, enable 'Deep scan (tables & scanned PDFs)'."
                )
            continue

        for page_num, page_text in pages:
            for piece in chunk_text(page_text, chunk_size=chunk_size, overlap=CHUNK_OVERLAP):
                all_chunks.append(Chunk(file=filename, page=page_num, text=piece))

            if preview_len < SUMMARY_CHAR_LIMIT:
                header = f"[{filename} - Page {page_num}]\n"
                remaining = SUMMARY_CHAR_LIMIT - preview_len
                snippet = (header + page_text.strip() + "\n\n")[:remaining]
                preview_parts.append(snippet)
                preview_len += len(snippet)

    return ExtractionResult(
        chunks=all_chunks,
        preview_text="".join(preview_parts).strip(),
        warnings=warnings,
    )
