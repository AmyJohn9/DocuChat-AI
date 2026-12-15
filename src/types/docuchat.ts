export type AnswerStyle = 'Concise' | 'Detailed' | "Explain like I'm 5";

export interface Chunk {
  file: string;
  page: number;
  text: string;
}

export interface RetrievedChunk {
  chunk: Chunk;
  score: number;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  sources?: string;
  evidence?: RetrievedChunk[];
  isError?: boolean;
}

export interface IndexResponse {
  sessionId: string;
  fileNames: string[];
  chunkCount: number;
  summary: string;
  suggestedQuestions: string[];
  warnings: string[];
  chunks: Chunk[];
}

export interface ChatResponse {
  answer: string;
  sources: string;
  evidence: RetrievedChunk[];
}
