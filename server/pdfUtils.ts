import path from 'path';
import { pathToFileURL } from 'url';
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { Chunk } from '../src/types/docuchat.ts';
import { extractPdfPagesWithDeepScan, MissingAPIKeyError } from './llm.ts';

const STANDARD_CHUNK_SIZE = 900;
const DEEP_SCAN_CHUNK_SIZE = 1200;
const CHUNK_OVERLAP = 150;
const SUMMARY_CHAR_LIMIT = 15000;

const workerPath = path.resolve('node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs');
pdfjsLib.GlobalWorkerOptions.workerSrc = pathToFileURL(workerPath).href;

export class PDFExtractionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PDFExtractionError';
  }
}

export interface ExtractionResult {
  chunks: Chunk[];
  previewText: string;
  warnings: string[];
}

export function chunkText(
  text: string,
  chunkSize = STANDARD_CHUNK_SIZE,
  overlap = CHUNK_OVERLAP
): string[] {
  const normalized = text
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+$/g, ''))
    .join('\n')
    .trim();

  if (!normalized) return [];
  if (normalized.length <= chunkSize) return [normalized];

  const chunks: string[] = [];
  let start = 0;
  const totalLen = normalized.length;

  while (start < totalLen) {
    let end = Math.min(start + chunkSize, totalLen);

    if (end < totalLen) {
      const minBreak = start + Math.max(Math.floor(chunkSize / 2), 1);
      let splitPos = normalized.lastIndexOf('\n', end);
      if (splitPos < minBreak) {
        splitPos = normalized.lastIndexOf(' ', end);
      }
      if (splitPos >= minBreak && splitPos > start) {
        end = splitPos;
      }
    }

    const piece = normalized.slice(start, end).trim();
    if (piece) {
      chunks.push(piece);
    }

    if (end >= totalLen) break;

    let nextStart = Math.max(end - overlap, start + 1);
    while (nextStart < totalLen && /\s/.test(normalized[nextStart])) {
      nextStart += 1;
    }
    start = nextStart > start ? nextStart : end;
  }

  return chunks;
}

async function extractWithPdfJs(
  filename: string,
  buffer: Buffer
): Promise<Array<{ page: number; text: string }>> {
  let doc: pdfjsLib.PDFDocumentProxy | null = null;
  let loadingTask: pdfjsLib.PDFDocumentLoadingTask | null = null;
  try {
    loadingTask = pdfjsLib.getDocument({
      data: new Uint8Array(buffer),
      useSystemFonts: true,
      verbosity: 0,
    });
    doc = await loadingTask.promise;

    const pages: Array<{ page: number; text: string }> = [];
    for (let pageNum = 1; pageNum <= doc.numPages; pageNum += 1) {
      const page = await doc.getPage(pageNum);
      const textContent = await page.getTextContent();

      const parts: string[] = [];
      for (const item of textContent.items) {
        if ('str' in item) {
          parts.push(item.str);
          parts.push(item.hasEOL ? '\n' : ' ');
        }
      }

      const pageText = parts.join('').replace(/[ \t]+\n/g, '\n').trim();
      if (pageText) {
        pages.push({ page: pageNum, text: pageText });
      }
    }

    return pages;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const errorName = err instanceof Error ? err.name : '';
    if (
      errorName === 'PasswordException' ||
      /password|encrypted/i.test(message)
    ) {
      throw new PDFExtractionError(
        `"${filename}" is password-protected or encrypted. Please upload an unlocked PDF.`
      );
    }
    throw new PDFExtractionError(
      `"${filename}" could not be read (${message}).`
    );
  } finally {
    if (doc) {
      await doc.cleanup().catch(() => undefined);
    }
    if (loadingTask) {
      await loadingTask.destroy().catch(() => undefined);
    }
  }
}

export async function processUploadedPdfs(
  files: Array<{ name: string; buffer: Buffer }>,
  deepScan: boolean
): Promise<ExtractionResult> {
  const allChunks: Chunk[] = [];
  const previewParts: string[] = [];
  let previewLen = 0;
  const warnings: string[] = [];

  for (const { name, buffer } of files) {
    const standardPages = await extractWithPdfJs(name, buffer);

    let pages = standardPages;
    let chunkSize = STANDARD_CHUNK_SIZE;

    if (deepScan) {
      try {
        const deepPages = await extractPdfPagesWithDeepScan(name, buffer);
        if (deepPages.length > 0) {
          pages = deepPages;
          chunkSize = DEEP_SCAN_CHUNK_SIZE;
        } else {
          warnings.push(
            `Deep scan returned no content for "${name}"; fell back to standard extraction.`
          );
        }
      } catch (err) {
        if (err instanceof MissingAPIKeyError) {
          throw err;
        }
        const message = err instanceof Error ? err.message : String(err);
        warnings.push(
          `Deep scan failed for "${name}" (${message}); fell back to standard extraction.`
        );
      }
    }

    if (pages.length === 0) {
      if (deepScan) {
        warnings.push(
          `No readable text could be extracted from "${name}", even with Deep scan.`
        );
      } else {
        warnings.push(
          `No readable text found in "${name}". If this is a scanned PDF, enable "Deep scan (tables & scanned PDFs)".`
        );
      }
      continue;
    }

    for (const { page, text } of pages) {
      for (const piece of chunkText(text, chunkSize, CHUNK_OVERLAP)) {
        allChunks.push({ file: name, page, text: piece });
      }

      if (previewLen < SUMMARY_CHAR_LIMIT) {
        const header = `[${name} - Page ${page}]\n`;
        const remaining = SUMMARY_CHAR_LIMIT - previewLen;
        const snippet = `${header}${text.trim()}\n\n`.slice(0, remaining);
        previewParts.push(snippet);
        previewLen += snippet.length;
      }
    }
  }

  return {
    chunks: allChunks,
    previewText: previewParts.join('').trim(),
    warnings,
  };
}
