from __future__ import annotations

from typing import Any

from dotenv import load_dotenv
import streamlit as st

from llm import (
    AnswerStyle,
    GeminiAPIError,
    MissingAPIKeyError,
    NOT_FOUND_RESPONSE,
    answer_question,
    generate_summary_and_questions,
)
from pdf_utils import PDFExtractionError, is_docling_available, process_uploaded_pdfs
from retriever import PDFRetriever, RetrievedChunk

load_dotenv()

st.set_page_config(page_title="DocuChat AI", page_icon="📄", layout="wide")


def _init_session_state() -> None:
    defaults: dict[str, Any] = {
        "index_key": None,
        "retriever": None,
        "file_names": [],
        "chunk_count": 0,
        "summary": "",
        "suggested_questions": [],
        "extraction_warnings": [],
        "index_error": "",
        "messages": [],
        "pending_question": None,
    }
    for key, value in defaults.items():
        if key not in st.session_state:
            st.session_state[key] = value


def _reset_document_state() -> None:
    st.session_state.index_key = None
    st.session_state.retriever = None
    st.session_state.file_names = []
    st.session_state.chunk_count = 0
    st.session_state.summary = ""
    st.session_state.suggested_questions = []
    st.session_state.extraction_warnings = []
    st.session_state.index_error = ""
    st.session_state.messages = []
    st.session_state.pending_question = None


def _format_sources(retrieved: list[RetrievedChunk]) -> str:
    unique_refs = list(dict.fromkeys((item.chunk.file, item.chunk.page) for item in retrieved))
    return " • ".join(f"{file_name} p.{page_num}" for file_name, page_num in unique_refs)


def _is_not_found(answer: str) -> bool:
    return answer.strip().rstrip(".").lower() == NOT_FOUND_RESPONSE.rstrip(".").lower()


def _build_markdown_export(messages: list[dict[str, Any]], file_names: list[str]) -> str:
    lines = ["# DocuChat AI — Conversation Export", ""]
    if file_names:
        lines.append(f"**Documents:** {', '.join(file_names)}")
        lines.append("")

    for msg in messages:
        role_label = "User" if msg["role"] == "user" else "DocuChat AI"
        lines.append(f"## {role_label}")
        lines.append(msg["content"])
        if msg.get("sources"):
            lines.append("")
            lines.append(f"*Sources: {msg['sources']}*")
        lines.append("")

    return "\n".join(lines).strip() + "\n"


def _render_evidence_panel(evidence: list[RetrievedChunk]) -> None:
    if not evidence:
        return
    with st.expander("Evidence & Retrieved Passages", expanded=False):
        for idx, item in enumerate(evidence, start=1):
            st.markdown(
                f"**{idx}. {item.chunk.file} — Page {item.chunk.page}** "
                f"(Relevance score: `{item.score:.3f}`)"
            )
            st.progress(min(max(item.score, 0.0), 1.0))
            st.text(item.chunk.text)
            if idx < len(evidence):
                st.divider()


def _render_assistant_extras(sources: str, evidence: list[RetrievedChunk]) -> None:
    if sources:
        st.caption(f"Sources: {sources}")
    _render_evidence_panel(evidence)


def _index_uploaded_files(uploaded_files: list[Any], deep_scan: bool) -> None:
    payload = [(file.name, file.getvalue()) for file in uploaded_files]
    _reset_document_state()

    with st.spinner("Extracting text and indexing documents..."):
        try:
            extraction = process_uploaded_pdfs(payload, deep_scan=deep_scan)
        except PDFExtractionError as exc:
            st.session_state.index_error = str(exc)
            return

        st.session_state.extraction_warnings = extraction.warnings
        st.session_state.file_names = [name for name, _ in payload]

        if not extraction.chunks:
            if deep_scan:
                st.session_state.index_error = (
                    "No readable text could be extracted from the uploaded PDFs."
                )
            else:
                st.session_state.index_error = (
                    "No readable text was found in the uploaded PDFs. "
                    "If these are scanned PDFs, enable 'Deep scan (tables & scanned PDFs)' in the sidebar."
                )
            return

        try:
            retriever = PDFRetriever.from_chunks(extraction.chunks)
        except ValueError as exc:
            st.session_state.index_error = str(exc)
            return

        st.session_state.retriever = retriever
        st.session_state.chunk_count = len(extraction.chunks)

        try:
            insights = generate_summary_and_questions(extraction.preview_text)
            st.session_state.summary = insights.summary
            st.session_state.suggested_questions = insights.suggested_questions
        except MissingAPIKeyError as exc:
            st.session_state.index_error = str(exc)
        except GeminiAPIError as exc:
            st.session_state.extraction_warnings.append(str(exc))


def main() -> None:
    _init_session_state()

    st.title("DocuChat AI")
    st.caption("Ask grounded questions across your PDF documents with page-level citations.")

    with st.sidebar:
        st.header("Documents & Settings")
        uploaded_files = st.file_uploader(
            "Upload PDF files",
            type=["pdf"],
            accept_multiple_files=True,
        )

        docling_installed = is_docling_available()
        if docling_installed:
            deep_scan = st.checkbox(
                "Deep scan (tables & scanned PDFs)",
                value=False,
                help="Uses Docling to preserve tables and read scanned PDFs.",
            )
        else:
            deep_scan = st.checkbox(
                "Deep scan (tables & scanned PDFs)",
                value=False,
                disabled=True,
            )
            st.caption("Optional: run `pip install docling` to enable Deep scan.")

        answer_style: AnswerStyle = st.selectbox(
            "Answer style",
            options=["Concise", "Detailed", "Explain like I'm 5"],
            index=0,
        )

        strictness = st.slider(
            "Strictness (hallucination guard)",
            min_value=0.0,
            max_value=0.5,
            value=0.10,
            step=0.01,
            help="Minimum TF-IDF similarity score required before calling Gemini.",
        )

    if not uploaded_files:
        if st.session_state.index_key is not None:
            _reset_document_state()
        st.info("Upload one or more PDF files in the sidebar to start chatting.")
        return

    file_signature = tuple(sorted((file.name, file.size) for file in uploaded_files))
    desired_key = (file_signature, deep_scan)

    if desired_key != st.session_state.index_key:
        _index_uploaded_files(uploaded_files, deep_scan)
        st.session_state.index_key = desired_key

    for warning_msg in st.session_state.extraction_warnings:
        st.warning(warning_msg)

    if st.session_state.index_error:
        st.error(st.session_state.index_error)
        if st.button("Retry indexing"):
            st.session_state.index_key = None
            st.rerun()
        return

    if st.session_state.summary:
        with st.container(border=True):
            st.subheader("Document Summary")
            st.write(st.session_state.summary)
            st.caption(
                f"Indexed {len(st.session_state.file_names)} file(s) • "
                f"{st.session_state.chunk_count} searchable chunks"
            )
    elif st.session_state.chunk_count > 0:
        st.caption(
            f"Indexed {len(st.session_state.file_names)} file(s) • "
            f"{st.session_state.chunk_count} searchable chunks"
        )

    pending_question = st.session_state.pop("pending_question", None)

    for msg in st.session_state.messages:
        with st.chat_message(msg["role"]):
            st.markdown(msg["content"])
            if msg["role"] == "assistant":
                _render_assistant_extras(
                    sources=msg.get("sources", ""),
                    evidence=msg.get("evidence", []),
                )

    if (
        not st.session_state.messages
        and pending_question is None
        and st.session_state.suggested_questions
    ):
        st.markdown("**Suggested questions**")
        cols = st.columns(len(st.session_state.suggested_questions))
        for idx, (col, question_text) in enumerate(
            zip(cols, st.session_state.suggested_questions)
        ):
            with col:
                if st.button(question_text, key=f"suggested_q_{idx}", use_container_width=True):
                    st.session_state.pending_question = question_text
                    st.rerun()

    typed_prompt = st.chat_input("Ask a question about your PDFs...")
    active_prompt = pending_question or typed_prompt

    if active_prompt:
        st.session_state.messages.append({"role": "user", "content": active_prompt})
        with st.chat_message("user"):
            st.markdown(active_prompt)

        retriever: PDFRetriever = st.session_state.retriever
        retrieved = retriever.retrieve(active_prompt, top_k=4)
        best_score = retrieved[0].score if retrieved else 0.0

        with st.chat_message("assistant"):
            if not retrieved or best_score < strictness:
                answer = NOT_FOUND_RESPONSE
                sources = ""
                st.markdown(answer)
                _render_assistant_extras(sources=sources, evidence=retrieved)
                st.session_state.messages.append(
                    {
                        "role": "assistant",
                        "content": answer,
                        "sources": sources,
                        "evidence": retrieved,
                    }
                )
            else:
                with st.spinner("Thinking..."):
                    try:
                        answer = answer_question(
                            question=active_prompt,
                            retrieved_chunks=retrieved,
                            style=answer_style,
                        )
                        sources = "" if _is_not_found(answer) else _format_sources(retrieved)
                        st.markdown(answer)
                        _render_assistant_extras(sources=sources, evidence=retrieved)
                        st.session_state.messages.append(
                            {
                                "role": "assistant",
                                "content": answer,
                                "sources": sources,
                                "evidence": retrieved,
                            }
                        )
                    except (MissingAPIKeyError, GeminiAPIError) as exc:
                        error_text = f"Error: {exc}"
                        st.error(error_text)
                        st.session_state.messages.append(
                            {
                                "role": "assistant",
                                "content": error_text,
                                "sources": "",
                                "evidence": [],
                            }
                        )

    with st.sidebar:
        st.divider()
        has_messages = bool(st.session_state.messages)
        markdown_export = _build_markdown_export(
            st.session_state.messages,
            st.session_state.file_names,
        )
        st.download_button(
            label="Download chat (.md)",
            data=markdown_export,
            file_name="docuchat_history.md",
            mime="text/markdown",
            disabled=not has_messages,
            use_container_width=True,
        )
        if st.button("Clear chat", disabled=not has_messages, use_container_width=True):
            st.session_state.messages = []
            st.session_state.pending_question = None
            st.rerun()


if __name__ == "__main__":
    main()
