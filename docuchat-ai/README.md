# DocuChat AI

DocuChat AI is a local Retrieval-Augmented Generation (RAG) chatbot built with Python, Streamlit, scikit-learn, and the Google Gen AI SDK (`google-genai`). Upload one or more PDF documents, inspect an automatic summary and starter questions, and ask grounded questions with page-level citations and retrieval evidence.

## Features

- **Multi-PDF Q&A:** Upload multiple PDFs at once; every chunk and citation tracks its source filename and page number.
- **Page-Level Citations:** Answers include formatted citations (e.g., `report.pdf p.3 • report.pdf p.7`) and suppress citations when the answer is not found.
- **Evidence Panel:** Expandable panel beneath each answer showing retrieved passages, filenames, page numbers, similarity scores, and visual score bars.
- **Hallucination Guard:** Adjustable **Strictness** slider (`0.00` to `0.50`, default `0.10`) blocks low-relevance queries before calling Gemini.
- **Auto-Summary & Suggested Questions:** Generates a concise summary and 3 clickable starter questions after indexing.
- **Answer Style Selector:** Switch between **Concise**, **Detailed**, and **Explain like I'm 5**.
- **Optional Deep Scan:** Uses `docling` (when installed) to preserve tables and process scanned PDFs, with automatic fallback to `pypdf`.
- **Chat Export & Reset:** Download the full conversation as Markdown (`.md`) or clear the chat in one click.

## Architecture & Workflow

```text
[Uploaded PDFs]
      │
      ▼
pdf_utils.py ──► pypdf (fast extraction) or Docling (optional Deep scan)
      │           └─► Overlapping chunks (~900 chars, ~1200 for Docling)
      ▼
retriever.py ──► TF-IDF Vectorizer (1-2 ngrams, sublinear TF, English stop words)
      │           └─► Cosine similarity top-4 chunks for each user question
      ▼
Hallucination Guard (best_score < Strictness threshold?)
      ├── Yes ──► Return "I couldn't find this in the document." (no Gemini call)
      └── No  ──► llm.py (google-genai) ──► Strict grounded prompt + style
                        │
                        ▼
                  app.py (Streamlit UI: answer + citations + evidence panel)
```

## Windows Setup (VS Code Terminal)

1. Open the `docuchat-ai` folder in VS Code and open a PowerShell or Command Prompt terminal.
2. Create and activate a virtual environment:

```cmd
py -m venv venv
venv\Scripts\activate
```

3. Install required dependencies:

```cmd
pip install -r requirements.txt
```

4. *(Optional)* Install Docling for Deep scan (tables & scanned PDFs):

```cmd
pip install docling
```

5. Create your `.env` file from `.env.example` and add your API key:

```cmd
copy .env.example .env
```

Edit `.env`:

```env
GEMINI_API_KEY=your_actual_gemini_api_key
GEMINI_MODEL=gemini-2.5-flash
```

## How to Get a Gemini API Key

1. Sign in to [Google AI Studio](https://aistudio.google.com/).
2. Select **Get API key** and click **Create API key**.
3. Copy the generated key into `GEMINI_API_KEY=` inside your `.env` file.

## Run the Application

```cmd
streamlit run app.py
```

Streamlit will open DocuChat AI in your default browser (typically at `http://localhost:8501`).

## Known Limitations

- **Scanned PDFs:** Standard `pypdf` extraction cannot read image-only/scanned PDFs; enable **Deep scan** (requires `docling`) for those files.
- **Keyword-Based Retrieval:** TF-IDF matches lexical terms and 1–2 word phrases rather than semantic synonyms, so phrasing queries close to the document terminology improves recall.
- **In-Memory Session Index:** Indexes are stored in Streamlit session state and are rebuilt if the browser tab is refreshed or the server restarts.

## Future Improvements

- Dense semantic embeddings paired with a vector store such as FAISS for synonym-aware retrieval.
- Dedicated OCR pipeline options and page thumbnail previews alongside citations.
- User authentication and persistent document workspaces across sessions.
