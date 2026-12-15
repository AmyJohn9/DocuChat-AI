import { useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import type { RetrievedChunk } from '../types/docuchat';

interface EvidencePanelProps {
  evidence: RetrievedChunk[];
}

export function EvidencePanel({ evidence }: EvidencePanelProps) {
  const [expanded, setExpanded] = useState(false);

  if (!evidence.length) return null;

  return (
    <div className="mt-3 border-t border-slate-100 pt-2.5">
      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 transition-colors hover:text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700"
        aria-expanded={expanded}
      >
        {expanded ? (
          <ChevronDown className="h-3.5 w-3.5 text-slate-500" />
        ) : (
          <ChevronRight className="h-3.5 w-3.5 text-slate-500" />
        )}
        <span>Evidence & retrieved passages ({evidence.length})</span>
      </button>

      {expanded && (
        <div className="mt-3 space-y-2.5">
          {evidence.map((item, idx) => {
            const pct = Math.round(Math.min(Math.max(item.score, 0), 1) * 100);
            return (
              <div
                key={`${item.chunk.file}-${item.chunk.page}-${idx}`}
                className="rounded-lg border border-slate-200 bg-slate-50/70 p-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-1.5 font-medium text-slate-800">
                    <span className="font-mono tabular-nums text-slate-500">
                      0{idx + 1}.
                    </span>
                    <span className="truncate max-w-[220px] sm:max-w-xs">
                      {item.chunk.file}
                    </span>
                    <span aria-hidden="true" className="text-slate-400">
                      ·
                    </span>
                    <span className="font-mono tabular-nums text-slate-600">
                      Page {item.chunk.page}
                    </span>
                  </div>

                  <span className="font-mono text-xs tabular-nums text-slate-600">
                    Score {item.score.toFixed(3)}
                  </span>
                </div>

                <div
                  className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-slate-200"
                  role="progressbar"
                  aria-valuenow={pct}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-label={`Relevance score ${item.score.toFixed(3)}`}
                >
                  <div
                    className="h-full rounded-full bg-blue-700 transition-all duration-200"
                    style={{ width: `${Math.max(pct, 2)}%` }}
                  />
                </div>

                <p className="mt-2.5 whitespace-pre-wrap text-xs leading-relaxed text-slate-700">
                  {item.chunk.text}
                </p>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
