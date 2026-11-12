/**
 * Cosine similarity utility for comparing embedding vectors.
 * Used by both recommendation engine and RAG retrieval.
 */

/**
 * Computes cosine similarity between two vectors.
 * Returns a value between -1 (opposite) and 1 (identical).
 */
export function cosineSimilarity(vecA: number[], vecB: number[]): number {
    if (vecA.length !== vecB.length) {
        throw new Error(`Vector dimension mismatch: ${vecA.length} vs ${vecB.length}`);
    }

    let dotProduct = 0;
    let normA = 0;
    let normB = 0;

    for (let i = 0; i < vecA.length; i++) {
        dotProduct += vecA[i] * vecB[i];
        normA += vecA[i] * vecA[i];
        normB += vecB[i] * vecB[i];
    }

    const denominator = Math.sqrt(normA) * Math.sqrt(normB);
    if (denominator === 0) return 0;

    return dotProduct / denominator;
}

/**
 * Finds the top-K most similar vectors to a query vector.
 * Returns indices and scores sorted by descending similarity.
 */
export function findTopKSimilar(
    queryVector: number[],
    candidateVectors: { id: string; vector: number[] }[],
    topK: number = 10
): { id: string; score: number }[] {
    const scored = candidateVectors.map((candidate) => ({
        id: candidate.id,
        score: cosineSimilarity(queryVector, candidate.vector),
    }));

    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, topK);
}

/**
 * Normalizes a vector to unit length (L2 norm).
 * Pre-normalizing allows dot product to be used as cosine similarity.
 */
export function normalizeVector(vec: number[]): number[] {
    let norm = 0;
    for (let i = 0; i < vec.length; i++) {
        norm += vec[i] * vec[i];
    }
    norm = Math.sqrt(norm);
    if (norm === 0) return vec;
    return vec.map((v) => v / norm);
}
