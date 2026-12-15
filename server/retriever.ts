import type { Chunk, RetrievedChunk } from '../src/types/docuchat.ts';

const ENGLISH_STOP_WORDS = new Set([
  'a', 'about', 'above', 'across', 'after', 'afterwards', 'again', 'against', 'all',
  'almost', 'alone', 'along', 'already', 'also', 'although', 'always', 'am', 'among',
  'amongst', 'amoungst', 'amount', 'an', 'and', 'another', 'any', 'anyhow', 'anyone',
  'anything', 'anyway', 'anywhere', 'are', 'around', 'as', 'at', 'back', 'be',
  'became', 'because', 'become', 'becomes', 'becoming', 'been', 'before', 'beforehand',
  'behind', 'being', 'below', 'beside', 'besides', 'between', 'beyond', 'bill', 'both',
  'bottom', 'but', 'by', 'call', 'can', 'cannot', 'cant', 'co', 'con', 'could',
  'couldnt', 'cry', 'de', 'describe', 'detail', 'do', 'done', 'down', 'due', 'during',
  'each', 'eg', 'eight', 'either', 'eleven', 'else', 'elsewhere', 'empty', 'enough',
  'etc', 'even', 'ever', 'every', 'everyone', 'everything', 'everywhere', 'except',
  'few', 'fifteen', 'fifty', 'fill', 'find', 'fire', 'first', 'five', 'for', 'former',
  'formerly', 'forty', 'found', 'four', 'from', 'front', 'full', 'further', 'get',
  'give', 'go', 'had', 'has', 'hasnt', 'have', 'he', 'hence', 'her', 'here',
  'hereafter', 'hereby', 'herein', 'hereupon', 'hers', 'herself', 'him', 'himself',
  'his', 'how', 'however', 'hundred', 'i', 'ie', 'if', 'in', 'inc', 'indeed',
  'interest', 'into', 'is', 'it', 'its', 'itself', 'keep', 'last', 'latter',
  'latterly', 'least', 'less', 'ltd', 'made', 'many', 'may', 'me', 'meanwhile',
  'might', 'mill', 'mine', 'more', 'moreover', 'most', 'mostly', 'move', 'much',
  'must', 'my', 'myself', 'name', 'namely', 'neither', 'never', 'nevertheless', 'next',
  'nine', 'no', 'nobody', 'none', 'noone', 'nor', 'not', 'nothing', 'now', 'nowhere',
  'of', 'off', 'often', 'on', 'once', 'one', 'only', 'onto', 'or', 'other', 'others',
  'otherwise', 'our', 'ours', 'ourselves', 'out', 'over', 'own', 'part', 'per',
  'perhaps', 'please', 'put', 'rather', 're', 'same', 'see', 'seem', 'seemed',
  'seeming', 'seems', 'serious', 'several', 'she', 'should', 'show', 'side', 'since',
  'sincere', 'six', 'sixty', 'so', 'some', 'somehow', 'someone', 'something',
  'sometime', 'sometimes', 'somewhere', 'still', 'such', 'system', 'take', 'ten',
  'than', 'that', 'the', 'their', 'them', 'themselves', 'then', 'thence', 'there',
  'thereafter', 'thereby', 'therefore', 'therein', 'thereupon', 'these', 'they',
  'thick', 'thin', 'third', 'this', 'those', 'though', 'three', 'through',
  'throughout', 'thru', 'thus', 'to', 'together', 'too', 'top', 'toward', 'towards',
  'twelve', 'twenty', 'two', 'un', 'under', 'until', 'up', 'upon', 'us', 'very',
  'via', 'was', 'we', 'well', 'were', 'what', 'whatever', 'when', 'whence',
  'whenever', 'where', 'whereafter', 'whereas', 'whereby', 'wherein', 'whereupon',
  'wherever', 'whether', 'which', 'while', 'whither', 'who', 'whoever', 'whole',
  'whom', 'whose', 'why', 'will', 'with', 'within', 'without', 'would', 'yet', 'you',
  'your', 'yours', 'yourself', 'yourselves',
]);

type SparseVector = Map<string, number>;

function tokenizeWithBigrams(text: string): string[] {
  const matches = text.toLowerCase().match(/\b[a-z0-9]{2,}\b/g) ?? [];
  const unigrams = matches.filter((token) => !ENGLISH_STOP_WORDS.has(token));
  const terms: string[] = [...unigrams];

  for (let i = 0; i < unigrams.length - 1; i += 1) {
    terms.push(`${unigrams[i]} ${unigrams[i + 1]}`);
  }
  return terms;
}

function buildSublinearTf(terms: string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const term of terms) {
    counts.set(term, (counts.get(term) ?? 0) + 1);
  }
  const sublinear = new Map<string, number>();
  for (const [term, count] of counts.entries()) {
    sublinear.set(term, 1 + Math.log(count));
  }
  return sublinear;
}

function normalizeL2(weights: SparseVector): SparseVector {
  let sumSq = 0;
  for (const val of weights.values()) {
    sumSq += val * val;
  }
  const norm = Math.sqrt(sumSq);
  if (norm === 0) return weights;

  const normalized: SparseVector = new Map();
  for (const [term, val] of weights.entries()) {
    normalized.set(term, val / norm);
  }
  return normalized;
}

function dotProduct(a: SparseVector, b: SparseVector): number {
  const [smaller, larger] = a.size <= b.size ? [a, b] : [b, a];
  let sum = 0;
  for (const [term, val] of smaller.entries()) {
    const other = larger.get(term);
    if (other !== undefined) {
      sum += val * other;
    }
  }
  return sum;
}

export class PDFRetriever {
  private readonly chunks: Chunk[];
  private readonly idf: Map<string, number>;
  private readonly docVectors: SparseVector[];

  private constructor(
    chunks: Chunk[],
    idf: Map<string, number>,
    docVectors: SparseVector[]
  ) {
    this.chunks = chunks;
    this.idf = idf;
    this.docVectors = docVectors;
  }

  static fromChunks(chunks: Chunk[]): PDFRetriever {
    if (!chunks.length) {
      throw new Error('Cannot build search index from an empty chunk list.');
    }

    const docTfs: Array<Map<string, number>> = [];
    const docFreq = new Map<string, number>();

    for (const chunk of chunks) {
      const terms = tokenizeWithBigrams(chunk.text);
      const tfMap = buildSublinearTf(terms);
      docTfs.push(tfMap);
      for (const term of tfMap.keys()) {
        docFreq.set(term, (docFreq.get(term) ?? 0) + 1);
      }
    }

    if (docFreq.size === 0) {
      throw new Error(
        'The uploaded PDFs do not contain enough indexable English terms.'
      );
    }

    const numDocs = chunks.length;
    const idf = new Map<string, number>();
    for (const [term, df] of docFreq.entries()) {
      // Smooth IDF matching scikit-learn TfidfVectorizer(smooth_idf=True)
      idf.set(term, Math.log((1 + numDocs) / (1 + df)) + 1);
    }

    const docVectors = docTfs.map((tfMap) => {
      const tfidf: SparseVector = new Map();
      for (const [term, tf] of tfMap.entries()) {
        const termIdf = idf.get(term);
        if (termIdf !== undefined) {
          tfidf.set(term, tf * termIdf);
        }
      }
      return normalizeL2(tfidf);
    });

    return new PDFRetriever(chunks, idf, docVectors);
  }

  retrieve(query: string, topK = 4): RetrievedChunk[] {
    const cleaned = query.trim();
    if (!cleaned || !this.chunks.length) return [];

    const terms = tokenizeWithBigrams(cleaned);
    const queryTf = buildSublinearTf(terms);
    const queryVec: SparseVector = new Map();

    for (const [term, tf] of queryTf.entries()) {
      const termIdf = this.idf.get(term);
      if (termIdf !== undefined) {
        queryVec.set(term, tf * termIdf);
      }
    }

    const normalizedQuery = normalizeL2(queryVec);

    const scored: RetrievedChunk[] = this.chunks.map((chunk, index) => {
      const rawScore =
        normalizedQuery.size === 0
          ? 0
          : dotProduct(normalizedQuery, this.docVectors[index]);
      const bounded = Math.max(0, Math.min(1, rawScore));
      return { chunk, score: bounded };
    });

    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, Math.min(topK, scored.length));
  }
}
