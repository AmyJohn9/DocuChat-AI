from __future__ import annotations

from dataclasses import dataclass

import numpy as np
from scipy.sparse import csr_matrix
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.metrics.pairwise import cosine_similarity

from pdf_utils import Chunk


@dataclass(frozen=True)
class RetrievedChunk:
    """A retrieved document chunk paired with its cosine similarity score."""

    chunk: Chunk
    score: float


class PDFRetriever:
    """TF-IDF + cosine similarity retriever over extracted PDF chunks."""

    def __init__(
        self,
        chunks: list[Chunk],
        vectorizer: TfidfVectorizer,
        matrix: csr_matrix,
    ) -> None:
        self._chunks = chunks
        self._vectorizer = vectorizer
        self._matrix = matrix

    @classmethod
    def from_chunks(cls, chunks: list[Chunk]) -> PDFRetriever:
        """Build a TF-IDF index from extracted PDF chunks."""
        if not chunks:
            raise ValueError("Cannot build search index from an empty chunk list.")

        vectorizer = TfidfVectorizer(
            stop_words="english",
            ngram_range=(1, 2),
            sublinear_tf=True,
        )
        corpus = [chunk.text for chunk in chunks]
        try:
            matrix = vectorizer.fit_transform(corpus)
        except ValueError as exc:
            raise ValueError(
                "The uploaded PDFs do not contain enough indexable English terms."
            ) from exc

        return cls(chunks=chunks, vectorizer=vectorizer, matrix=matrix)

    def retrieve(self, query: str, top_k: int = 4) -> list[RetrievedChunk]:
        """Return the top_k most similar chunks for a query, sorted by descending score."""
        cleaned_query = query.strip()
        if not cleaned_query or not self._chunks:
            return []

        query_vector = self._vectorizer.transform([cleaned_query])
        scores = cosine_similarity(query_vector, self._matrix).ravel()
        if scores.size == 0:
            return []

        limit = min(top_k, len(self._chunks))
        top_indices = np.argsort(scores)[::-1][:limit]

        results: list[RetrievedChunk] = []
        for idx in top_indices:
            bounded_score = float(max(0.0, min(1.0, scores[idx])))
            results.append(RetrievedChunk(chunk=self._chunks[int(idx)], score=bounded_score))
        return results
