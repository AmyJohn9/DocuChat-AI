import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import dotenv from 'dotenv';
import express from 'express';
import multer from 'multer';
import { createServer as createViteServer } from 'vite';
import {
  answerQuestion,
  GeminiAPIError,
  generateSummaryAndQuestions,
  MissingAPIKeyError,
  NOT_FOUND_RESPONSE,
} from './server/llm.ts';
import { PDFExtractionError, processUploadedPdfs } from './server/pdfUtils.ts';
import { PDFRetriever } from './server/retriever.ts';
import type {
  AnswerStyle,
  Chunk,
  RetrievedChunk,
} from './src/types/docuchat.ts';

dotenv.config();

const PORT = 3000;
const MAX_SESSIONS = 25;

interface IndexedSession {
  retriever: PDFRetriever;
  createdAt: number;
}

const sessions = new Map<string, IndexedSession>();

function storeSession(sessionId: string, retriever: PDFRetriever): void {
  if (sessions.size >= MAX_SESSIONS) {
    const oldestKey = sessions.keys().next().value;
    if (oldestKey) sessions.delete(oldestKey);
  }
  sessions.set(sessionId, { retriever, createdAt: Date.now() });
}

function formatSources(retrieved: RetrievedChunk[]): string {
  const seen = new Set<string>();
  const refs: string[] = [];
  for (const item of retrieved) {
    const key = `${item.chunk.file}::${item.chunk.page}`;
    if (!seen.has(key)) {
      seen.add(key);
      refs.push(`${item.chunk.file} p.${item.chunk.page}`);
    }
  }
  return refs.join(' • ');
}

function isNotFoundAnswer(answer: string): boolean {
  return (
    answer.trim().replace(/\.+$/, '').toLowerCase() ===
    NOT_FOUND_RESPONSE.replace(/\.+$/, '').toLowerCase()
  );
}

async function startServer(): Promise<void> {
  const app = express();
  app.use(express.json({ limit: '25mb' }));

  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 30 * 1024 * 1024, files: 15 },
    fileFilter: (_req, file, cb) => {
      const isPdf =
        file.mimetype === 'application/pdf' ||
        file.originalname.toLowerCase().endsWith('.pdf');
      if (!isPdf) {
        cb(new Error(`"${file.originalname}" is not a PDF file.`));
        return;
      }
      cb(null, true);
    },
  });

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  app.post('/api/index', (req, res) => {
    upload.array('files')(req, res, async (uploadErr) => {
      if (uploadErr) {
        res.status(400).json({
          error:
            uploadErr instanceof Error
              ? uploadErr.message
              : 'Failed to process uploaded files.',
        });
        return;
      }

      const uploadedFiles = (req.files as Express.Multer.File[] | undefined) ?? [];
      if (uploadedFiles.length === 0) {
        res.status(400).json({ error: 'Please upload at least one PDF file.' });
        return;
      }

      const deepScan = req.body?.deepScan === 'true' || req.body?.deepScan === true;

      try {
        const extraction = await processUploadedPdfs(
          uploadedFiles.map((file) => ({
            name: file.originalname,
            buffer: file.buffer,
          })),
          deepScan
        );

        if (extraction.chunks.length === 0) {
          const message = deepScan
            ? 'No readable text could be extracted from the uploaded PDFs.'
            : 'No readable text was found in the uploaded PDFs. If these are scanned PDFs, enable "Deep scan (tables & scanned PDFs)".';
          res.status(422).json({
            error: message,
            warnings: extraction.warnings,
          });
          return;
        }

        const retriever = PDFRetriever.fromChunks(extraction.chunks);
        const sessionId = crypto.randomUUID();
        storeSession(sessionId, retriever);

        const warnings = [...extraction.warnings];
        let summary = 'Document indexed and ready for questions.';
        let suggestedQuestions = [
          'What is the main topic or purpose of this document?',
          'What are the key takeaways or conclusions?',
          'Are there any important numbers, dates, or requirements mentioned?',
        ];

        try {
          const insights = await generateSummaryAndQuestions(extraction.previewText);
          summary = insights.summary;
          suggestedQuestions = insights.suggestedQuestions;
        } catch (err) {
          if (err instanceof MissingAPIKeyError) {
            res.status(503).json({
              error: err.message,
              warnings,
            });
            return;
          }
          if (err instanceof GeminiAPIError) {
            warnings.push(err.message);
          } else {
            throw err;
          }
        }

        res.json({
          sessionId,
          fileNames: uploadedFiles.map((file) => file.originalname),
          chunkCount: extraction.chunks.length,
          summary,
          suggestedQuestions,
          warnings,
          chunks: extraction.chunks,
        });
      } catch (err) {
        if (err instanceof PDFExtractionError) {
          res.status(422).json({ error: err.message });
          return;
        }
        if (err instanceof MissingAPIKeyError) {
          res.status(503).json({ error: err.message });
          return;
        }
        const message = err instanceof Error ? err.message : 'Unexpected indexing error.';
        res.status(400).json({ error: message });
      }
    });
  });

  app.post('/api/chat', async (req, res) => {
    try {
      const {
        sessionId,
        chunks,
        question,
        style = 'Concise',
        strictness = 0.1,
      } = req.body as {
        sessionId?: string;
        chunks?: Chunk[];
        question?: string;
        style?: AnswerStyle;
        strictness?: number;
      };

      const trimmedQuestion = typeof question === 'string' ? question.trim() : '';
      if (!trimmedQuestion) {
        res.status(400).json({ error: 'Question cannot be empty.' });
        return;
      }

      let retriever = sessionId ? sessions.get(sessionId)?.retriever : undefined;
      if (!retriever && Array.isArray(chunks) && chunks.length > 0) {
        retriever = PDFRetriever.fromChunks(chunks);
        if (sessionId) {
          storeSession(sessionId, retriever);
        }
      }

      if (!retriever) {
        res.status(404).json({
          error: 'Document index not found. Please re-upload your PDF files.',
        });
        return;
      }

      const threshold =
        typeof strictness === 'number' && !Number.isNaN(strictness)
          ? Math.max(0, Math.min(0.5, strictness))
          : 0.1;

      const retrieved = retriever.retrieve(trimmedQuestion, 4);
      const bestScore = retrieved[0]?.score ?? 0;

      if (retrieved.length === 0 || bestScore < threshold) {
        res.json({
          answer: NOT_FOUND_RESPONSE,
          sources: '',
          evidence: retrieved,
        });
        return;
      }

      const answer = await answerQuestion(trimmedQuestion, retrieved, style);
      const sources = isNotFoundAnswer(answer) ? '' : formatSources(retrieved);

      res.json({
        answer,
        sources,
        evidence: retrieved,
      });
    } catch (err) {
      if (err instanceof MissingAPIKeyError) {
        res.status(503).json({ error: err.message });
        return;
      }
      if (err instanceof GeminiAPIError) {
        res.status(502).json({ error: err.message });
        return;
      }
      const message = err instanceof Error ? err.message : 'Unexpected chat error.';
      res.status(500).json({ error: message });
    }
  });

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  app.use(
    (
      err: unknown,
      req: express.Request,
      res: express.Response,
      next: express.NextFunction
    ) => {
      if (req.path.startsWith('/api')) {
        const message = err instanceof Error ? err.message : 'Internal server error.';
        res.status(500).json({ error: message });
        return;
      }
      next(err);
    }
  );

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve('dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`DocuChat AI server listening on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start DocuChat AI server:', err);
  process.exit(1);
});
