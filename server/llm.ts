import { GoogleGenAI, Type } from '@google/genai';
import type { AnswerStyle, RetrievedChunk } from '../src/types/docuchat.ts';

export const NOT_FOUND_RESPONSE = "I couldn't find this in the document.";
const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';
const FALLBACK_GEMINI_MODEL = 'gemini-3.5-flash-lite';

const STYLE_GUIDANCE: Record<AnswerStyle, string> = {
  Concise:
    'Keep your answer brief, clear, and direct (2 to 4 sentences or short bullet points).',
  Detailed:
    'Provide a thorough, well-structured explanation covering all relevant details, figures, and nuances found in the context.',
  "Explain like I'm 5":
    'Explain the answer in very simple, everyday words that a curious 5-year-old could understand, while staying 100% accurate to the facts in the context.',
};

const FALLBACK_QUESTIONS = [
  'What is the main topic or purpose of this document?',
  'What are the key takeaways or conclusions?',
  'Are there any important numbers, dates, or requirements mentioned?',
];

export class MissingAPIKeyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MissingAPIKeyError';
  }
}

export class GeminiAPIError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GeminiAPIError';
  }
}

export interface DocumentInsights {
  summary: string;
  suggestedQuestions: string[];
}

function getModelName(): string {
  const configured = process.env.GEMINI_MODEL?.trim();
  return configured || DEFAULT_GEMINI_MODEL;
}

function getClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim() || '';
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new MissingAPIKeyError(
      'GEMINI_API_KEY is not configured. Add your Gemini API key in Settings > Secrets and retry.'
    );
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      timeout: 25000,
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

async function generateWithFallback(
  ai: GoogleGenAI,
  params: Omit<Parameters<typeof ai.models.generateContent>[0], 'model'>
) {
  const primaryModel = getModelName();
  try {
    return await ai.models.generateContent({
      ...params,
      model: primaryModel,
    });
  } catch (err) {
    if (primaryModel !== FALLBACK_GEMINI_MODEL) {
      return await ai.models.generateContent({
        ...params,
        model: FALLBACK_GEMINI_MODEL,
      });
    }
    throw err;
  }
}

function stripCodeFences(rawText: string): string {
  return rawText
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '')
    .trim();
}

function parseInsightsJson(rawText: string): DocumentInsights {
  const cleaned = stripCodeFences(rawText);
  try {
    const parsed = JSON.parse(cleaned) as {
      summary?: unknown;
      suggested_questions?: unknown;
    };

    const summary =
      typeof parsed?.summary === 'string' && parsed.summary.trim()
        ? parsed.summary.trim()
        : 'Document indexed and ready for questions.';

    const questions: string[] = [];
    if (Array.isArray(parsed?.suggested_questions)) {
      for (const item of parsed.suggested_questions) {
        if (typeof item === 'string' && item.trim()) {
          questions.push(item.trim());
        }
        if (questions.length === 3) break;
      }
    }

    for (const fallback of FALLBACK_QUESTIONS) {
      if (questions.length >= 3) break;
      if (!questions.includes(fallback)) {
        questions.push(fallback);
      }
    }

    return { summary, suggestedQuestions: questions };
  } catch {
    return {
      summary: cleaned ? cleaned.slice(0, 600) : 'Document indexed and ready for questions.',
      suggestedQuestions: [...FALLBACK_QUESTIONS],
    };
  }
}

export async function generateSummaryAndQuestions(
  previewText: string
): Promise<DocumentInsights> {
  const excerpt = previewText.slice(0, 15000).trim();
  if (!excerpt) {
    return {
      summary: 'No text preview available for summarization.',
      suggestedQuestions: [...FALLBACK_QUESTIONS],
    };
  }

  const ai = getClient();

  try {
    const response = await generateWithFallback(ai, {
      contents:
        'Analyze the following document excerpt and produce a short 2 to 4 sentence summary ' +
        'plus 3 short, specific questions directly answerable from the text.\n\n' +
        `DOCUMENT EXCERPT:\n${excerpt}`,
      config: {
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            summary: {
              type: Type.STRING,
              description: 'A concise 2-4 sentence overview of what the document(s) cover.',
            },
            suggested_questions: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
              description: 'Exactly 3 short, specific questions answerable from the document.',
            },
          },
          required: ['summary', 'suggested_questions'],
        },
      },
    });

    return parseInsightsJson(response.text ?? '');
  } catch (err) {
    if (err instanceof MissingAPIKeyError) throw err;
    const message = err instanceof Error ? err.message : String(err);
    throw new GeminiAPIError(`Could not generate document summary: ${message}`);
  }
}

export async function answerQuestion(
  question: string,
  retrievedChunks: RetrievedChunk[],
  style: AnswerStyle = 'Concise'
): Promise<string> {
  if (!retrievedChunks.length) {
    return NOT_FOUND_RESPONSE;
  }

  const ai = getClient();

  const contextText = retrievedChunks
    .map(
      (item) =>
        `[Source: ${item.chunk.file}, Page ${item.chunk.page}]\n${item.chunk.text}`
    )
    .join('\n\n---\n\n');

  const styleInstruction = STYLE_GUIDANCE[style] ?? STYLE_GUIDANCE.Concise;

  const systemInstruction = [
    'You are DocuChat AI, a strictly grounded document assistant.',
    'Follow these rules without exception:',
    '1. Answer ONLY using facts explicitly stated in the provided CONTEXT.',
    '2. NEVER use outside knowledge, assumptions, or extrapolation.',
    `3. If the answer is not contained in the CONTEXT, reply with exact text: "${NOT_FOUND_RESPONSE}"`,
    `4. Style instruction: ${styleInstruction}`,
  ].join('\n');

  const userPrompt = `CONTEXT:\n${contextText}\n\nQUESTION:\n${question.trim()}\n\nANSWER:`;

  try {
    const response = await generateWithFallback(ai, {
      contents: userPrompt,
      config: {
        systemInstruction,
      },
    });

    const answerText = (response.text ?? '').trim();
    if (!answerText) return NOT_FOUND_RESPONSE;
    if (
      answerText.replace(/\.+$/, '').toLowerCase() ===
      NOT_FOUND_RESPONSE.replace(/\.+$/, '').toLowerCase()
    ) {
      return NOT_FOUND_RESPONSE;
    }
    return answerText;
  } catch (err) {
    if (err instanceof MissingAPIKeyError) throw err;
    const message = err instanceof Error ? err.message : String(err);
    throw new GeminiAPIError(`Gemini API request failed: ${message}`);
  }
}

export async function extractPdfPagesWithDeepScan(
  filename: string,
  pdfBuffer: Buffer
): Promise<Array<{ page: number; text: string }>> {
  const ai = getClient();

  const response = await generateWithFallback(ai, {
    contents: {
      parts: [
        {
          inlineData: {
            mimeType: 'application/pdf',
            data: pdfBuffer.toString('base64'),
          },
        },
        {
          text:
            `Extract all readable text and OCR any scanned pages from "${filename}" page by page. ` +
            'Preserve tables using clean Markdown table syntax and keep headings, lists, and numeric values intact.',
        },
      ],
    },
    config: {
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          pages: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                page: { type: Type.INTEGER, description: '1-based page number' },
                markdown: {
                  type: Type.STRING,
                  description: 'Extracted Markdown text and tables for this page',
                },
              },
              required: ['page', 'markdown'],
            },
          },
        },
        required: ['pages'],
      },
    },
  });

  const cleaned = stripCodeFences(response.text ?? '');
  const parsed = JSON.parse(cleaned) as {
    pages?: Array<{ page?: number; markdown?: string }>;
  };

  if (!Array.isArray(parsed?.pages)) {
    return [];
  }

  return parsed.pages
    .filter((p) => typeof p.markdown === 'string' && p.markdown.trim().length > 0)
    .map((p, index) => ({
      page: typeof p.page === 'number' && p.page > 0 ? Math.floor(p.page) : index + 1,
      text: p.markdown!.trim(),
    }));
}
