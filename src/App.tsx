import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowUp,
  Loader2,
  Menu,
  Upload,
} from 'lucide-react';
import { EvidencePanel } from './components/EvidencePanel';
import { FormattedAnswer } from './components/FormattedAnswer';
import { Sidebar } from './components/Sidebar';
import type {
  AnswerStyle,
  ChatMessage,
  ChatResponse,
  Chunk,
  IndexResponse,
} from './types/docuchat';

const NOT_FOUND_RESPONSE = "I couldn't find this in the document.";

async function parseJsonResponse<T>(res: Response): Promise<T> {
  const raw = await res.text();
  try {
    return JSON.parse(raw) as T;
  } catch {
    throw new Error(
      `Unexpected server response (HTTP ${res.status}). Please retry in a moment.`
    );
  }
}

function buildFileSignature(files: File[]): string {
  return [...files]
    .map((f) => `${f.name}:${f.size}`)
    .sort()
    .join('|');
}

function buildMarkdownExport(messages: ChatMessage[], fileNames: string[]): string {
  const lines: string[] = ['# DocuChat AI — Conversation Export', ''];
  if (fileNames.length > 0) {
    lines.push(`**Documents:** ${fileNames.join(', ')}`, '');
  }
  for (const msg of messages) {
    lines.push(msg.role === 'user' ? '## User' : '## DocuChat AI');
    lines.push(msg.content);
    if (msg.sources) {
      lines.push('', `*Sources: ${msg.sources}*`);
    }
    lines.push('');
  }
  return `${lines.join('\n').trim()}\n`;
}

export default function App() {
  const [files, setFiles] = useState<File[]>([]);
  const [deepScan, setDeepScan] = useState(false);
  const [answerStyle, setAnswerStyle] = useState<AnswerStyle>('Concise');
  const [strictness, setStrictness] = useState(0.1);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);

  const [sessionId, setSessionId] = useState<string>('');
  const [chunks, setChunks] = useState<Chunk[]>([]);
  const [indexedFileNames, setIndexedFileNames] = useState<string[]>([]);
  const [chunkCount, setChunkCount] = useState(0);
  const [summary, setSummary] = useState('');
  const [suggestedQuestions, setSuggestedQuestions] = useState<string[]>([]);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [indexError, setIndexError] = useState('');
  const [isIndexing, setIsIndexing] = useState(false);

  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [inputValue, setInputValue] = useState('');
  const [isThinking, setIsThinking] = useState(false);

  const lastIndexKeyRef = useRef<string>('');
  const chatEndRef = useRef<HTMLDivElement>(null);
  const mainDropInputRef = useRef<HTMLInputElement>(null);

  const currentIndexKey = useMemo(() => {
    if (files.length === 0) return '';
    return `${buildFileSignature(files)}::deep=${deepScan}`;
  }, [files, deepScan]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, isThinking]);

  useEffect(() => {
    if (!currentIndexKey) {
      lastIndexKeyRef.current = '';
      setSessionId('');
      setChunks([]);
      setIndexedFileNames([]);
      setChunkCount(0);
      setSummary('');
      setSuggestedQuestions([]);
      setWarnings([]);
      setIndexError('');
      setMessages([]);
      return;
    }

    if (currentIndexKey === lastIndexKeyRef.current) {
      return;
    }

    let cancelled = false;
    lastIndexKeyRef.current = currentIndexKey;

    async function indexDocuments() {
      setIsIndexing(true);
      setIndexError('');
      setWarnings([]);
      setSummary('');
      setSuggestedQuestions([]);
      setMessages([]);

      const formData = new FormData();
      for (const file of files) {
        formData.append('files', file);
      }
      formData.append('deepScan', String(deepScan));

      try {
        const res = await fetch('/api/index', {
          method: 'POST',
          body: formData,
        });
        const data = await parseJsonResponse<
          Partial<IndexResponse> & { error?: string }
        >(res);

        if (cancelled) return;

        if (!res.ok) {
          setIndexError(data.error || 'Failed to index the uploaded PDFs.');
          setWarnings(data.warnings ?? []);
          setSessionId('');
          setChunks([]);
          setChunkCount(0);
          return;
        }

        setSessionId(data.sessionId ?? '');
        setChunks(data.chunks ?? []);
        setIndexedFileNames(data.fileNames ?? files.map((f) => f.name));
        setChunkCount(data.chunkCount ?? 0);
        setSummary(data.summary ?? '');
        setSuggestedQuestions(data.suggestedQuestions ?? []);
        setWarnings(data.warnings ?? []);
      } catch (err) {
        if (cancelled) return;
        setIndexError(
          err instanceof Error
            ? `Network error while indexing PDFs: ${err.message}`
            : 'Network error while indexing PDFs.'
        );
      } finally {
        if (!cancelled) {
          setIsIndexing(false);
        }
      }
    }

    indexDocuments();

    return () => {
      cancelled = true;
    };
  }, [currentIndexKey, deepScan, files]);

  const handleAddFiles = useCallback((incoming: File[]) => {
    setFiles((prev) => {
      const existingKeys = new Set(prev.map((f) => `${f.name}:${f.size}`));
      const uniqueNew = incoming.filter(
        (f) =>
          f.name.toLowerCase().endsWith('.pdf') &&
          !existingKeys.has(`${f.name}:${f.size}`)
      );
      return uniqueNew.length ? [...prev, ...uniqueNew] : prev;
    });
  }, []);

  const handleRemoveFile = useCallback((index: number) => {
    setFiles((prev) => prev.filter((_, idx) => idx !== index));
  }, []);

  const sendQuestion = useCallback(
    async (rawQuestion: string) => {
      const question = rawQuestion.trim();
      if (!question || isThinking || isIndexing || !chunks.length) return;

      const userMessage: ChatMessage = {
        id: crypto.randomUUID(),
        role: 'user',
        content: question,
      };

      setMessages((prev) => [...prev, userMessage]);
      setInputValue('');
      setIsThinking(true);

      try {
        const res = await fetch('/api/chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sessionId,
            chunks,
            question,
            style: answerStyle,
            strictness,
          }),
        });

        const data = await parseJsonResponse<
          Partial<ChatResponse> & { error?: string }
        >(res);

        if (!res.ok) {
          setMessages((prev) => [
            ...prev,
            {
              id: crypto.randomUUID(),
              role: 'assistant',
              content: data.error || 'Could not generate an answer.',
              isError: true,
            },
          ]);
          return;
        }

        const answer = data.answer || NOT_FOUND_RESPONSE;
        const isNotFound =
          answer.trim().replace(/\.+$/, '').toLowerCase() ===
          NOT_FOUND_RESPONSE.replace(/\.+$/, '').toLowerCase();

        setMessages((prev) => [
          ...prev,
          {
            id: crypto.randomUUID(),
            role: 'assistant',
            content: answer,
            sources: isNotFound ? '' : data.sources || '',
            evidence: data.evidence ?? [],
          },
        ]);
      } catch (err) {
        setMessages((prev) => [
          ...prev,
          {
            id: crypto.randomUUID(),
            role: 'assistant',
            content:
              err instanceof Error
                ? `Request failed: ${err.message}`
                : 'Request failed. Please try again.',
            isError: true,
          },
        ]);
      } finally {
        setIsThinking(false);
      }
    },
    [answerStyle, chunks, isIndexing, isThinking, sessionId, strictness]
  );

  const handleFormSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void sendQuestion(inputValue);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void sendQuestion(inputValue);
    }
  };

  const handleDownloadChat = () => {
    if (!messages.length) return;
    const markdown = buildMarkdownExport(messages, indexedFileNames);
    const blob = new Blob([markdown], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = 'docuchat_history.md';
    anchor.click();
    URL.revokeObjectURL(url);
  };

  const handleClearChat = () => {
    setMessages([]);
  };

  const isReady = Boolean(sessionId && chunks.length > 0 && !indexError && !isIndexing);

  return (
    <div className="flex h-screen w-full overflow-hidden bg-slate-50 text-slate-900">
      <Sidebar
        files={files}
        onAddFiles={handleAddFiles}
        onRemoveFile={handleRemoveFile}
        deepScan={deepScan}
        onToggleDeepScan={setDeepScan}
        answerStyle={answerStyle}
        onChangeAnswerStyle={setAnswerStyle}
        strictness={strictness}
        onChangeStrictness={setStrictness}
        hasMessages={messages.length > 0}
        onDownloadChat={handleDownloadChat}
        onClearChat={handleClearChat}
        isIndexing={isIndexing}
        mobileOpen={mobileSidebarOpen}
        onCloseMobile={() => setMobileSidebarOpen(false)}
      />

      <div className="flex min-w-0 flex-1 flex-col">
        {/* Top Bar Contract: 3 clean zones */}
        <header className="flex h-14 shrink-0 items-center justify-between gap-8 border-b border-slate-200 bg-white px-5 lg:px-8">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setMobileSidebarOpen(true)}
              className="rounded-md p-1.5 text-slate-600 hover:bg-slate-100 hover:text-slate-900 lg:hidden"
              aria-label="Open settings sidebar"
            >
              <Menu className="h-5 w-5" />
            </button>
            <span className="font-display text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0">
              DocuChat AI
            </span>
          </div>

          <div className="hidden items-center gap-2 text-xs text-slate-500 sm:flex">
            {indexedFileNames.length > 0 && !indexError ? (
              <>
                <span className="font-mono tabular-nums">
                  {indexedFileNames.length}{' '}
                  {indexedFileNames.length === 1 ? 'document' : 'documents'}
                </span>
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums">
                  {chunkCount} chunks
                </span>
                <span aria-hidden="true">·</span>
                <span>{deepScan ? 'Deep scan' : 'Standard scan'}</span>
              </>
            ) : (
              <span>Grounded PDF Retrieval & Q&A</span>
            )}
          </div>

          <div className="shrink-0">
            <button
              type="button"
              onClick={() => mainDropInputRef.current?.click()}
              disabled={isIndexing}
              className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-3.5 py-1.5 text-xs font-medium text-white transition-colors hover:bg-blue-800 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <Upload className="h-3.5 w-3.5" />
              <span>Upload PDFs</span>
            </button>
            <input
              ref={mainDropInputRef}
              type="file"
              accept=".pdf,application/pdf"
              multiple
              onChange={(e) => {
                const picked = e.target.files ? Array.from(e.target.files) : [];
                if (picked.length) handleAddFiles(picked);
                e.target.value = '';
              }}
              className="hidden"
            />
          </div>
        </header>

        {/* Scrollable Workspace Content */}
        <main className="flex-1 overflow-y-auto px-4 py-6 sm:px-8">
          <div className="mx-auto max-w-4xl space-y-5">
            {/* Empty Onboarding State */}
            {files.length === 0 && (
              <div className="mt-6 rounded-xl border border-slate-200 bg-white p-8 sm:p-10">
                <div className="max-w-xl">
                  <h1 className="font-display text-2xl font-bold tracking-tight text-slate-900 sm:text-3xl text-balance">
                    Ask grounded questions across your PDF documents
                  </h1>
                  <p className="mt-3 text-[15px] leading-relaxed text-slate-600">
                    Upload one or more PDFs to build a local TF-IDF search index. Every
                    answer is strictly grounded in your document text with page-level
                    citations and inspectable evidence passages.
                  </p>

                  <div className="mt-6 flex flex-wrap items-center gap-3">
                    <button
                      type="button"
                      onClick={() => mainDropInputRef.current?.click()}
                      className="inline-flex items-center gap-2 rounded-lg bg-blue-700 px-5 py-2.5 text-sm font-medium text-white transition-colors hover:bg-blue-800 whitespace-nowrap"
                    >
                      <Upload className="h-4 w-4" />
                      <span>Select PDF files</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setMobileSidebarOpen(true)}
                      className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50 lg:hidden whitespace-nowrap"
                    >
                      <span>Open settings</span>
                    </button>
                  </div>
                </div>

                <div className="mt-8 grid gap-5 border-t border-slate-100 pt-6 sm:grid-cols-3">
                  <div>
                    <h2 className="text-xs font-semibold text-slate-900">
                      01. Page-Level Citations
                    </h2>
                    <p className="mt-1 text-xs leading-relaxed text-slate-600">
                      Every answer displays source filenames and exact page numbers, or
                      omits them when no evidence exists.
                    </p>
                  </div>
                  <div>
                    <h2 className="text-xs font-semibold text-slate-900">
                      02. Hallucination Guard
                    </h2>
                    <p className="mt-1 text-xs leading-relaxed text-slate-600">
                      Adjust the Strictness threshold in the sidebar to block low-score
                      queries before calling Gemini.
                    </p>
                  </div>
                  <div>
                    <h2 className="text-xs font-semibold text-slate-900">
                      03. Deep Scan Mode
                    </h2>
                    <p className="mt-1 text-xs leading-relaxed text-slate-600">
                      Enable Deep scan for complex tables and scanned image PDFs to
                      preserve structured Markdown rows.
                    </p>
                  </div>
                </div>
              </div>
            )}

            {/* Indexing Spinner */}
            {isIndexing && (
              <div className="flex items-center gap-3 rounded-xl border border-slate-200 bg-white p-5">
                <Loader2 className="h-5 w-5 animate-spin text-blue-700" />
                <div>
                  <p className="text-sm font-medium text-slate-900">
                    Reading and indexing your PDFs...
                  </p>
                  <p className="text-xs text-slate-500">
                    {deepScan
                      ? 'Running Deep scan extraction and building TF-IDF index.'
                      : 'Extracting pages, chunking text, and generating summary.'}
                  </p>
                </div>
              </div>
            )}

            {/* Warnings */}
            {warnings.length > 0 && (
              <div className="space-y-2">
                {warnings.map((warning, idx) => (
                  <div
                    key={idx}
                    className="flex items-start gap-2.5 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-xs leading-relaxed text-amber-900"
                  >
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                    <span>{warning}</span>
                  </div>
                ))}
              </div>
            )}

            {/* Indexing Error */}
            {indexError && (
              <div className="flex items-start gap-3 rounded-lg border border-red-200 bg-red-50 px-4 py-3.5 text-sm text-red-900">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" />
                <div>
                  <p className="font-medium">Unable to index documents</p>
                  <p className="mt-0.5 text-xs leading-relaxed text-red-800">
                    {indexError}
                  </p>
                </div>
              </div>
            )}

            {/* Auto-Summary Panel */}
            {isReady && summary && (
              <section className="rounded-xl border border-slate-200 bg-white p-5">
                <div className="flex items-center justify-between gap-4">
                  <h2 className="font-display text-sm font-semibold text-slate-900">
                    Document Summary
                  </h2>
                  <span className="font-mono text-xs tabular-nums text-slate-500">
                    {indexedFileNames.length}{' '}
                    {indexedFileNames.length === 1 ? 'file' : 'files'} · {chunkCount}{' '}
                    chunks
                  </span>
                </div>
                <p className="mt-2.5 text-[15px] leading-relaxed text-slate-700">
                  {summary}
                </p>
              </section>
            )}

            {/* Suggested Questions (shown until first message is sent) */}
            {isReady &&
              messages.length === 0 &&
              !isThinking &&
              suggestedQuestions.length > 0 && (
                <section>
                  <p className="mb-2.5 text-xs font-semibold text-slate-600">
                    Suggested questions
                  </p>
                  <div className="grid gap-2.5 sm:grid-cols-3">
                    {suggestedQuestions.map((question, idx) => (
                      <button
                        key={idx}
                        type="button"
                        onClick={() => void sendQuestion(question)}
                        className="flex flex-col justify-between rounded-lg border border-slate-200 bg-white p-3.5 text-left text-xs font-medium leading-relaxed text-slate-800 transition-colors hover:border-blue-600 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700"
                      >
                        <span>{question}</span>
                      </button>
                    ))}
                  </div>
                </section>
              )}

            {/* Chat Messages */}
            {messages.length > 0 && (
              <div className="space-y-4">
                {messages.map((msg) => (
                  <div
                    key={msg.id}
                    className={`flex ${
                      msg.role === 'user' ? 'justify-end' : 'justify-start'
                    }`}
                  >
                    {msg.role === 'user' ? (
                      <div className="max-w-[82%] rounded-xl bg-blue-700 px-4 py-2.5 text-[15px] leading-relaxed text-white">
                        {msg.content}
                      </div>
                    ) : (
                      <div
                        className={`w-full rounded-xl border p-5 ${
                          msg.isError
                            ? 'border-red-200 bg-red-50 text-red-900'
                            : 'border-slate-200 bg-white text-slate-900'
                        }`}
                      >
                        {msg.isError ? (
                          <div className="flex items-start gap-2.5 text-sm">
                            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" />
                            <span>{msg.content}</span>
                          </div>
                        ) : (
                          <>
                            <FormattedAnswer content={msg.content} />
                            {msg.sources && (
                              <p className="mt-3 text-xs font-medium text-slate-500">
                                Sources:{' '}
                                <span className="font-mono text-slate-700">
                                  {msg.sources}
                                </span>
                              </p>
                            )}
                            {msg.evidence && msg.evidence.length > 0 && (
                              <EvidencePanel evidence={msg.evidence} />
                            )}
                          </>
                        )}
                      </div>
                    )}
                  </div>
                ))}

                {isThinking && (
                  <div className="flex items-center gap-2.5 rounded-xl border border-slate-200 bg-white px-5 py-4 text-sm text-slate-600">
                    <Loader2 className="h-4 w-4 animate-spin text-blue-700" />
                    <span>Searching passages and thinking...</span>
                  </div>
                )}
              </div>
            )}

            <div ref={chatEndRef} />
          </div>
        </main>

        {/* Bottom Chat Input Bar */}
        <footer className="shrink-0 border-t border-slate-200 bg-white px-4 py-3.5 sm:px-8">
          <form
            onSubmit={handleFormSubmit}
            className="mx-auto flex max-w-4xl items-end gap-2.5"
          >
            <div className="relative flex-1">
              <textarea
                rows={1}
                value={inputValue}
                onChange={(e) => setInputValue(e.target.value)}
                onKeyDown={handleKeyDown}
                disabled={!isReady || isThinking}
                placeholder={
                  isReady
                    ? 'Ask a question about your uploaded PDFs...'
                    : 'Upload PDF documents to start asking questions'
                }
                className="block w-full resize-none rounded-lg border border-slate-300 bg-slate-50 px-4 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-700 focus:bg-white focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
              />
            </div>
            <button
              type="submit"
              disabled={!isReady || isThinking || !inputValue.trim()}
              className="inline-flex h-10 items-center justify-center gap-1.5 rounded-lg bg-blue-700 px-4 text-sm font-medium text-white transition-colors hover:bg-blue-800 disabled:cursor-not-allowed disabled:opacity-45 whitespace-nowrap shrink-0"
              aria-label="Send question"
            >
              <ArrowUp className="h-4 w-4" />
              <span className="hidden sm:inline">Ask</span>
            </button>
          </form>
        </footer>
      </div>
    </div>
  );
}
