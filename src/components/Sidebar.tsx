import React, { useRef } from 'react';
import { Download, FileText, Trash2, Upload, X } from 'lucide-react';
import type { AnswerStyle } from '../types/docuchat';

interface SidebarProps {
  files: File[];
  onAddFiles: (newFiles: File[]) => void;
  onRemoveFile: (index: number) => void;
  deepScan: boolean;
  onToggleDeepScan: (enabled: boolean) => void;
  answerStyle: AnswerStyle;
  onChangeAnswerStyle: (style: AnswerStyle) => void;
  strictness: number;
  onChangeStrictness: (value: number) => void;
  hasMessages: boolean;
  onDownloadChat: () => void;
  onClearChat: () => void;
  isIndexing: boolean;
  mobileOpen: boolean;
  onCloseMobile: () => void;
}

const ANSWER_STYLES: AnswerStyle[] = [
  'Concise',
  'Detailed',
  "Explain like I'm 5",
];

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function Sidebar({
  files,
  onAddFiles,
  onRemoveFile,
  deepScan,
  onToggleDeepScan,
  answerStyle,
  onChangeAnswerStyle,
  strictness,
  onChangeStrictness,
  hasMessages,
  onDownloadChat,
  onClearChat,
  isIndexing,
  mobileOpen,
  onCloseMobile,
}: SidebarProps) {
  const inputRef = useRef<HTMLInputElement>(null);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const selected = e.target.files ? Array.from(e.target.files) : [];
    if (selected.length > 0) {
      onAddFiles(selected);
    }
    e.target.value = '';
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    const dropped = Array.from(e.dataTransfer.files).filter((file) =>
      file.name.toLowerCase().endsWith('.pdf')
    );
    if (dropped.length > 0) {
      onAddFiles(dropped);
    }
  };

  const sidebarContent = (
    <div className="flex h-full flex-col bg-white border-r border-slate-200">
      <div className="flex h-14 items-center justify-between border-b border-slate-200 px-5">
        <span className="font-display text-sm font-semibold text-slate-900">
          Workspace Settings
        </span>
        <button
          type="button"
          onClick={onCloseMobile}
          className="rounded-md p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-900 lg:hidden"
          aria-label="Close settings sidebar"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="flex-1 space-y-6 overflow-y-auto p-5">
        {/* PDF Uploader */}
        <section>
          <label className="block text-xs font-semibold text-slate-700">
            PDF Documents
          </label>
          <div
            onDragOver={(e) => e.preventDefault()}
            onDrop={handleDrop}
            className="mt-2 rounded-lg border border-dashed border-slate-300 bg-slate-50/70 p-4 text-center transition-colors hover:border-blue-600 hover:bg-slate-50"
          >
            <input
              ref={inputRef}
              type="file"
              accept=".pdf,application/pdf"
              multiple
              onChange={handleFileChange}
              className="hidden"
              disabled={isIndexing}
            />
            <Upload className="mx-auto h-5 w-5 text-slate-500" />
            <p className="mt-2 text-xs text-slate-600">
              Drag and drop PDFs here or
            </p>
            <button
              type="button"
              onClick={() => inputRef.current?.click()}
              disabled={isIndexing}
              className="mt-2 inline-flex items-center justify-center rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 transition-colors hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap"
            >
              Browse files
            </button>
          </div>

          {files.length > 0 && (
            <ul className="mt-3 space-y-1.5">
              {files.map((file, idx) => (
                <li
                  key={`${file.name}-${file.size}-${idx}`}
                  className="flex items-center justify-between gap-2 rounded-md border border-slate-200 bg-white px-2.5 py-2"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <FileText className="h-3.5 w-3.5 shrink-0 text-slate-500" />
                    <div className="min-w-0">
                      <p className="truncate text-xs font-medium text-slate-800">
                        {file.name}
                      </p>
                      <p className="font-mono text-[11px] tabular-nums text-slate-500">
                        {formatBytes(file.size)}
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => onRemoveFile(idx)}
                    disabled={isIndexing}
                    className="rounded p-1 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700 disabled:opacity-40"
                    aria-label={`Remove ${file.name}`}
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>

        {/* Deep Scan Toggle */}
        <section className="border-t border-slate-100 pt-5">
          <label className="flex cursor-pointer items-start gap-2.5">
            <input
              type="checkbox"
              checked={deepScan}
              onChange={(e) => onToggleDeepScan(e.target.checked)}
              disabled={isIndexing}
              className="mt-0.5 h-4 w-4 rounded border-slate-300 text-blue-700 focus:ring-blue-700"
            />
            <div>
              <span className="block text-xs font-semibold text-slate-800">
                Deep scan (tables & scanned PDFs)
              </span>
              <span className="mt-1 block text-xs leading-relaxed text-slate-500">
                Extracts complex tables as Markdown and runs OCR on scanned pages.
              </span>
            </div>
          </label>
        </section>

        {/* Answer Style Selector */}
        <section className="border-t border-slate-100 pt-5">
          <span className="block text-xs font-semibold text-slate-700">
            Answer Style
          </span>
          <div className="mt-2 grid grid-cols-1 gap-1 rounded-lg bg-slate-100 p-1">
            {ANSWER_STYLES.map((style) => {
              const active = answerStyle === style;
              return (
                <button
                  key={style}
                  type="button"
                  onClick={() => onChangeAnswerStyle(style)}
                  className={`rounded-md px-3 py-1.5 text-left text-xs font-medium transition-colors whitespace-nowrap ${
                    active
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {style}
                </button>
              );
            })}
          </div>
        </section>

        {/* Strictness Slider */}
        <section className="border-t border-slate-100 pt-5">
          <div className="flex items-center justify-between">
            <label
              htmlFor="strictness-slider"
              className="text-xs font-semibold text-slate-700"
            >
              Strictness (hallucination guard)
            </label>
            <span className="font-mono text-xs font-medium tabular-nums text-slate-900">
              {strictness.toFixed(2)}
            </span>
          </div>
          <input
            id="strictness-slider"
            type="range"
            min={0}
            max={0.5}
            step={0.01}
            value={strictness}
            onChange={(e) => onChangeStrictness(parseFloat(e.target.value))}
            className="strictness-slider mt-2.5 w-full cursor-pointer"
          />
          <div className="mt-1 flex justify-between font-mono text-[11px] tabular-nums text-slate-400">
            <span>0.00</span>
            <span>0.10 default</span>
            <span>0.50</span>
          </div>
          <p className="mt-1.5 text-xs leading-relaxed text-slate-500">
            Queries scoring below this threshold return &ldquo;not found&rdquo; without calling Gemini.
          </p>
        </section>
      </div>

      {/* Footer Export & Clear Actions */}
      <div className="space-y-2 border-t border-slate-200 p-5">
        <button
          type="button"
          onClick={onDownloadChat}
          disabled={!hasMessages}
          className="flex w-full items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-800 transition-colors hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-45 whitespace-nowrap"
        >
          <Download className="h-3.5 w-3.5" />
          <span>Download chat (.md)</span>
        </button>

        <button
          type="button"
          onClick={onClearChat}
          disabled={!hasMessages}
          className="flex w-full items-center justify-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-4 py-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-45 whitespace-nowrap"
        >
          <Trash2 className="h-3.5 w-3.5" />
          <span>Clear chat</span>
        </button>
      </div>
    </div>
  );

  return (
    <>
      {/* Desktop Fixed Sidebar */}
      <aside className="hidden w-76 shrink-0 lg:block">{sidebarContent}</aside>

      {/* Mobile Drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-40 flex lg:hidden">
          <div
            className="fixed inset-0 bg-slate-900/30"
            onClick={onCloseMobile}
            aria-hidden="true"
          />
          <aside className="relative z-50 h-full w-80 max-w-[85vw]">
            {sidebarContent}
          </aside>
        </div>
      )}
    </>
  );
}
