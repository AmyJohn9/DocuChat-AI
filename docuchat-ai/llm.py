from __future__ import annotations

from dataclasses import dataclass
import json
import os
from pathlib import Path
import re
from typing import Literal

from dotenv import load_dotenv
from google import genai
from google.genai import types

from retriever import RetrievedChunk

_ENV_PATH = Path(__file__).resolve().parent / ".env"
NOT_FOUND_RESPONSE = "I couldn't find this in the document."
DEFAULT_GEMINI_MODEL = "gemini-2.5-flash"
FALLBACK_GEMINI_MODEL = "gemini-3.5-flash-lite"

AnswerStyle = Literal["Concise", "Detailed", "Explain like I'm 5"]

_STYLE_GUIDANCE: dict[AnswerStyle, str] = {
    "Concise": "Keep your answer brief, clear, and direct (2 to 4 sentences or short bullet points).",
    "Detailed": "Provide a thorough, well-structured explanation covering all relevant details found in the context.",
    "Explain like I'm 5": (
        "Explain the answer in very simple, everyday words that a 5-year-old could understand, "
        "while staying 100% accurate to the facts in the context."
    ),
}

_FALLBACK_QUESTIONS = [
    "What is the main topic or purpose of this document?",
    "What are the key takeaways or conclusions?",
    "Are there any important numbers, dates, or requirements mentioned?",
]


class MissingAPIKeyError(RuntimeError):
    """Raised when GEMINI_API_KEY is not configured."""


class GeminiAPIError(RuntimeError):
    """Raised when a Gemini API call fails."""


@dataclass(frozen=True)
class DocumentInsights:
    """Auto-generated summary and suggested starter questions for uploaded PDFs."""

    summary: str
    suggested_questions: list[str]


def _load_env() -> None:
    load_dotenv()
    if _ENV_PATH.exists():
        load_dotenv(dotenv_path=_ENV_PATH)


def _get_model_name() -> str:
    _load_env()
    model = os.getenv("GEMINI_MODEL", DEFAULT_GEMINI_MODEL).strip()
    return model or DEFAULT_GEMINI_MODEL


def _get_client() -> genai.Client:
    _load_env()
    api_key = os.getenv("GEMINI_API_KEY", "").strip().strip('"').strip("'")
    if not api_key or api_key == "your_gemini_api_key_here":
        raise MissingAPIKeyError(
            "GEMINI_API_KEY is missing. Add your Gemini API key to the .env file and restart the app."
        )
    return genai.Client(api_key=api_key)


def _generate_with_fallback(
    client: genai.Client,
    contents: str,
    config: types.GenerateContentConfig,
) -> types.GenerateContentResponse:
    """Call the configured Gemini model and fall back cleanly if unavailable."""
    model = _get_model_name()
    try:
        return client.models.generate_content(
            model=model,
            contents=contents,
            config=config,
        )
    except Exception as exc:
        err_str = str(exc)
        is_unavailable = any(code in err_str for code in ("404", "NOT_FOUND", "503", "UNAVAILABLE"))
        if is_unavailable and model != FALLBACK_GEMINI_MODEL:
            return client.models.generate_content(
                model=FALLBACK_GEMINI_MODEL,
                contents=contents,
                config=config,
            )
        raise


def _strip_code_fences(raw_text: str) -> str:
    cleaned = raw_text.strip()
    cleaned = re.sub(r"^```(?:json)?\s*", "", cleaned, flags=re.IGNORECASE)
    cleaned = re.sub(r"\s*```$", "", cleaned)
    return cleaned.strip()


def _parse_insights_json(raw_text: str) -> DocumentInsights:
    """Safely parse summary + 3 suggested questions from JSON with graceful fallback."""
    cleaned = _strip_code_fences(raw_text)
    try:
        payload = json.loads(cleaned)
    except json.JSONDecodeError:
        fallback_summary = cleaned[:600] if cleaned else "Document indexed and ready for questions."
        return DocumentInsights(
            summary=fallback_summary,
            suggested_questions=list(_FALLBACK_QUESTIONS),
        )

    if not isinstance(payload, dict):
        return DocumentInsights(
            summary="Document indexed and ready for questions.",
            suggested_questions=list(_FALLBACK_QUESTIONS),
        )

    raw_summary = payload.get("summary")
    summary = (
        raw_summary.strip()
        if isinstance(raw_summary, str) and raw_summary.strip()
        else "Document indexed and ready for questions."
    )

    raw_questions = payload.get("suggested_questions")
    questions: list[str] = []
    if isinstance(raw_questions, list):
        for item in raw_questions:
            if isinstance(item, str) and item.strip():
                questions.append(item.strip())
            if len(questions) == 3:
                break

    for fallback_q in _FALLBACK_QUESTIONS:
        if len(questions) >= 3:
            break
        if fallback_q not in questions:
            questions.append(fallback_q)

    return DocumentInsights(summary=summary, suggested_questions=questions)


def generate_summary_and_questions(document_preview: str) -> DocumentInsights:
    """Generate a short summary and 3 suggested questions from the first ~15,000 characters."""
    excerpt = document_preview[:15000].strip()
    if not excerpt:
        return DocumentInsights(
            summary="No text preview available for summarization.",
            suggested_questions=list(_FALLBACK_QUESTIONS),
        )

    client = _get_client()
    prompt = (
        "Analyze the following document excerpt and return a JSON object with exactly two keys:\n"
        '1. "summary": A concise 2-4 sentence overview of what the document(s) cover.\n'
        '2. "suggested_questions": An array of exactly 3 short, specific questions a reader could ask '
        "that are directly answerable from this document.\n\n"
        f"DOCUMENT EXCERPT:\n{excerpt}"
    )

    try:
        response = _generate_with_fallback(
            client=client,
            contents=prompt,
            config=types.GenerateContentConfig(
                response_mime_type="application/json",
            ),
        )
    except Exception as exc:
        raise GeminiAPIError(f"Could not generate document summary: {exc}") from exc

    return _parse_insights_json(response.text or "")


def answer_question(
    question: str,
    retrieved_chunks: list[RetrievedChunk],
    style: AnswerStyle = "Concise",
) -> str:
    """Answer a user question strictly from retrieved PDF chunks."""
    if not retrieved_chunks:
        return NOT_FOUND_RESPONSE

    client = _get_client()
    context_blocks = [
        f"[Source: {item.chunk.file}, Page {item.chunk.page}]\n{item.chunk.text}"
        for item in retrieved_chunks
    ]
    context_text = "\n\n---\n\n".join(context_blocks)
    style_instruction = _STYLE_GUIDANCE.get(style, _STYLE_GUIDANCE["Concise"])

    system_instruction = (
        "You are DocuChat AI, a strictly grounded document assistant.\n"
        "Rules you must follow without exception:\n"
        "1. Answer ONLY using facts explicitly stated in the provided CONTEXT.\n"
        "2. NEVER use outside knowledge, assumptions, or extrapolation.\n"
        f'3. If the answer is not contained in the CONTEXT, reply with exact text: "{NOT_FOUND_RESPONSE}"\n'
        f"4. Style instruction: {style_instruction}"
    )

    user_prompt = (
        f"CONTEXT:\n{context_text}\n\n"
        f"QUESTION:\n{question.strip()}\n\n"
        "ANSWER:"
    )

    try:
        response = _generate_with_fallback(
            client=client,
            contents=user_prompt,
            config=types.GenerateContentConfig(
                system_instruction=system_instruction,
            ),
        )
    except Exception as exc:
        raise GeminiAPIError(f"Gemini API request failed: {exc}") from exc

    answer_text = (response.text or "").strip()
    if not answer_text:
        return NOT_FOUND_RESPONSE
    if answer_text.rstrip(".").lower() == NOT_FOUND_RESPONSE.rstrip(".").lower():
        return NOT_FOUND_RESPONSE
    return answer_text
