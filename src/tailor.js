import { getEmbedding, searchKnowledgeBase, callGemini } from './gemini.js';
import { TAILOR_PROMPT } from './prompts.js';

// ── RUN TAILOR ──
// Fetches the application from DB, generates RAG context, calls Gemini for
// tailoring suggestions, stores the result in KV, and returns everything
// the caller needs to display results or confirm the save.
//
// Used by both the REST endpoint (POST /applications/:id/tailor)
// and the Telegram callback handler (tailor: button).
export async function runTailor(appId, env, sql) {
  const app = await sql`
    SELECT id, company, position, job_description
    FROM applications
    WHERE id = ${appId}
  `;
  if (!app.length) throw new Error(`Application not found: ${appId}`);

  const { company, position, job_description } = app[0];
  if (!job_description) throw new Error(`No job description saved for ${company}`);

  // Attempt RAG: embed the JD and find relevant KB chunks.
  let ragContext = '';
  try {
    const jobEmbedding = await getEmbedding(job_description, env.GEMINI_API_KEY);
    if (jobEmbedding) {
      const chunks = await searchKnowledgeBase(sql, jobEmbedding, 5);
      if (chunks.length) {
        ragContext =
          '\n\n## RELEVANT KNOWLEDGE BASE CONTEXT\n' +
          chunks.map(ch => `[${ch.category}] ${ch.title}:\n${ch.content}`).join('\n\n');
      }
    }
  } catch {
    // RAG is best-effort; tailoring continues without it if it fails.
  }

  // Load the master resume from KV if available.
  const resumeRaw = await env.JOB_TRACKER_KV?.get('master_resume');
  const resumeContext = resumeRaw
    ? '\n\n## MASTER RESUME DATA\n' + JSON.stringify(JSON.parse(resumeRaw), null, 2)
    : '\n\n## NOTE: No master resume saved yet.';

  const result = await callGemini(
    env.GEMINI_API_KEY,
    TAILOR_PROMPT,
    `Job Description:\n${job_description.slice(0, 5000)}${resumeContext}${ragContext}`,
    3000
  );

  if (!result?.suggestions) throw new Error('Gemini returned no suggestions');

  // Cache the result in KV for 10 minutes so the confirm step can retrieve it.
  const tailorKey = `tk_${Date.now()}`;
  await env.JOB_TRACKER_KV?.put(
    tailorKey,
    JSON.stringify({
      appId,
      tailored_resume_bullets: result.tailored_resume_bullets,
      suggestions: result.suggestions,
    }),
    { expirationTtl: 600 }
  );

  return { result, tailorKey, company, position };
}