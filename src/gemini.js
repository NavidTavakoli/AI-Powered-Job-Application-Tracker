import { GEMINI_MODEL } from './prompts.js';

// ── GEMINI EMBEDDING ──
// Calls the Gemini embedding model and returns the embedding values array.
// Throws on API error so callers can decide how to handle it.
export async function getEmbedding(text, apiKey) {
  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/gemini-embedding-001:embedContent?key=${apiKey}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'models/gemini-embedding-001',
        content: { parts: [{ text: text.slice(0, 2000) }] },
      }),
    }
  );
  const data = await res.json();
  if (!res.ok) {
    throw new Error(`Gemini Embedding Error: ${data.error?.message || 'Unknown error'}`);
  }
  return data.embedding?.values || null;
}

// ── COSINE SIMILARITY ──
// Returns a value between -1 and 1. Used for RAG ranking.
export function cosineSimilarity(a, b) {
  if (!a || !b || a.length !== b.length) return 0;
  let dot = 0, normA = 0, normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot   += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

// ── RAG: SEARCH KNOWLEDGE BASE ──
// Uses pgvector's cosine distance operator to find the topK most relevant chunks.
export async function searchKnowledgeBase(sql, queryEmbedding, topK = 5) {
  try {
    const rows = await sql`
      SELECT id, category, title, content, metadata,
             (embedding <=> ${JSON.stringify(queryEmbedding)}::vector) AS distance
      FROM knowledge_base
      ORDER BY embedding <=> ${JSON.stringify(queryEmbedding)}::vector
      LIMIT ${topK}
    `;
    return rows;
  } catch (e) {
    console.error('RAG search error:', e.message);
    return [];
  }
}

// ── GEMINI GENERATE CONTENT (JSON mode) ──
// Sends a single-turn request and parses the JSON response.
// Used by /analyze, /tailor, and the Telegram analysis flow.
export async function callGemini(apiKey, systemPrompt, userMessage, maxTokens = 4096) {
  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${apiKey}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        system_instruction: { parts: [{ text: systemPrompt }] },
        contents: [{ role: 'user', parts: [{ text: userMessage }] }],
        generationConfig: {
          temperature: 0,
          maxOutputTokens: maxTokens,
          responseMimeType: 'application/json',
        },
      }),
    }
  );

  if (!res.ok) {
    const err = await res.json();
    throw new Error(err.error?.message || `Gemini error ${res.status}`);
  }

  const data = await res.json();
  const text = data.candidates?.[0]?.content?.parts?.[0]?.text || '';
  return robustJsonParse(text);
}

// ── ROBUST JSON PARSER ──
// Gemini sometimes returns malformed JSON when a string field contains unescaped
// quotes, newlines, or control characters. This function tries three strategies
// before giving up, so a single bad character doesn't kill the whole response.
function robustJsonParse(raw) {
  // Strategy 1: strip markdown fences and parse directly.
  const clean = raw.replace(/```json\n?/g, '').replace(/```\n?/g, '').trim();
  try {
    return JSON.parse(clean);
  } catch {}

  // Strategy 2: extract the outermost { ... } block and parse that.
  // Handles cases where Gemini prepends/appends stray text around the JSON.
  const start = clean.indexOf('{');
  const end   = clean.lastIndexOf('}');
  if (start !== -1 && end !== -1 && end > start) {
    try {
      return JSON.parse(clean.slice(start, end + 1));
    } catch {}
  }

  // Strategy 3: sanitize common control characters that break JSON strings
  // (unescaped newlines and tabs inside string values), then parse again.
  try {
    const sanitized = clean
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
      .replace(/\n/g, '\\n')
      .replace(/\r/g, '\\r')
      .replace(/\t/g, '\\t');
    const s2 = start !== -1 && end !== -1
      ? sanitized.slice(start, sanitized.lastIndexOf('}') + 1)
      : sanitized;
    return JSON.parse(s2);
  } catch {}

  // All strategies failed — throw with a snippet of the raw text for debugging.
  throw new Error('Gemini returned unparseable JSON. First 300 chars: ' + clean.slice(0, 300));
}

// ── GEMINI STREAMING WITH AUDIO ──
// Returns a ReadableStream of plain text chunks (the model's incremental output).
// The caller is responsible for forwarding those chunks to the HTTP client.
// NOTE: This streaming function is available for advanced use cases.
// handles SSE parsing inline to avoid the nested-stream deadlock in Cloudflare Workers.
export async function streamGeminiWithAudio(apiKey, systemPrompt, audioBase64, mime, history, contextBlock, maxTokens = 4096) {
  const contents = [];

  for (const h of (history || [])) {
    if (!h || !h.text) continue;
    contents.push({
      role: h.role === 'model' ? 'model' : 'user',
      parts: [{ text: h.text }],
    });
  }

  contents.push({
    role: 'user',
    parts: [
      { text: contextBlock || '' },
      { inline_data: { mime_type: mime || 'audio/webm', data: audioBase64 } },
    ],
  });

  // alt=sse delivers Server-Sent Events instead of a buffered JSON array.
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:streamGenerateContent?alt=sse&key=${apiKey}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      system_instruction: { parts: [{ text: systemPrompt }] },
      contents,
      generationConfig: {
        temperature: 0.4,
        maxOutputTokens: maxTokens,
        // "minimal" disables the thinking phase, reducing first-token latency to ~500 ms
        // and enabling true token-by-token streaming instead of one large buffered chunk.
        thinkingConfig: { thinkingLevel: 'minimal' },
      },
    }),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    let errMsg = `Gemini error ${res.status}`;
    try { errMsg = JSON.parse(errText).error?.message || errMsg; } catch {}
    throw new Error(errMsg);
  }
  if (!res.body) throw new Error('Gemini returned no body for stream');

  // Parse the Gemini SSE stream and re-emit only the model's text as raw bytes.
  // Each SSE event shape: data: {"candidates":[{"content":{"parts":[{"text":"..."}]}}]}
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  const reader  = res.body.getReader();
  let buffer = '';

  return new ReadableStream({
    async pull(controller) {
      try {
        const { value, done } = await reader.read();
        if (done) { controller.close(); return; }
        buffer += decoder.decode(value, { stream: true });

        // SSE events are separated by blank lines.
        let idx;
        while ((idx = buffer.indexOf('\n\n')) !== -1) {
          const rawEvent = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 2);

          const dataLines = rawEvent
            .split('\n')
            .filter(line => line.startsWith('data:'))
            .map(line => line.slice(5).trimStart());
          if (dataLines.length === 0) continue;

          const payload = dataLines.join('\n');
          if (payload === '[DONE]') continue;

          try {
            const obj = JSON.parse(payload);
            for (const p of (obj.candidates?.[0]?.content?.parts || [])) {
              if (typeof p.text === 'string' && p.text.length > 0) {
                controller.enqueue(encoder.encode(p.text));
              }
            }
          } catch {
            // Malformed SSE event — skip rather than killing the stream.
          }
        }
      } catch (e) {
        controller.error(e);
      }
    },
    cancel() {
      try { reader.cancel(); } catch {}
    },
  });
}