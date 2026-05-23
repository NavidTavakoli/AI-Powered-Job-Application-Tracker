import { neon } from '@neondatabase/serverless';
import { json, error, getCORSHeaders } from './config.js';
import { signToken, verifyToken, getToken } from './auth.js';
import { getEmbedding, searchKnowledgeBase, callGemini } from './gemini.js';
import { SYSTEM_PROMPT, GEMINI_MODEL, getSystemPrompt } from './prompts.js';
import { runTailor } from './tailor.js';

// ── MAIN ROUTE HANDLER ──
// Called from worker.js for every request that is not an OPTIONS preflight
// and not a Telegram webhook.
export async function handleRoutes(request, env) {
  const url    = new URL(request.url);
  const path   = url.pathname;
  const method = request.method;
  const sql    = neon(env.DATABASE_URL);

  // ── Public: login ──
  if (path === '/auth/login' && method === 'POST') {
    try {
      const { password } = await request.json();
      if (password !== env.DASHBOARD_PASS) return error('Invalid password', 401, request);
      return json({ token: await signToken(env.JWT_SECRET) }, 200, request);
    } catch (e) {
      return error(e.message, 500, request);
    }
  }

  // ── Public: DB connectivity test ──
  if (path === '/test') {
    try {
      const rows = await sql`SELECT 1 AS ok`;
      return json({ status: 'connected', rows }, 200, request);
    } catch (e) {
      return json({ status: 'error', error: e.message }, 500, request);
    }
  }

  // ── Semi-public: /analyze ──
  // Accepts either the dashboard JWT OR the raw DASHBOARD_PASS (used by the Chrome extension).
  if (path === '/analyze' && method === 'POST') {
    const provided   = getToken(request);
    const isPassAuth = provided === env.DASHBOARD_PASS;
    if (!isPassAuth) {
      const isJwtAuth = await verifyToken(provided, env.JWT_SECRET);
      if (!isJwtAuth) return error('Unauthorized - Access Denied', 401, request);
    }

    try {
      const { jobText, position, company, url: jobUrl, profileKey } = await request.json();
      if (!jobText) return error('jobText is required', 400, request);

      // Duplicate guard by URL.
      if (jobUrl) {
        const existingLink = await sql`
          SELECT id, position, company, current_status, applied_at
          FROM applications WHERE link = ${jobUrl} LIMIT 1
        `;
        if (existingLink.length) {
          return json({
            is_duplicate:   true,
            warning:        'duplicate',
            message:        `You already tracked this job: ${existingLink[0].position} at ${existingLink[0].company}`,
            id:             existingLink[0].id,
            prev_status:    existingLink[0].current_status,
            prev_applied_at: existingLink[0].applied_at,
          }, 200, request);
        }
      }

      // Duplicate guard by company + position.
      if (position && company) {
        const existing = await sql`
          SELECT applied_at, current_status FROM applications
          WHERE company ILIKE ${company} AND position ILIKE ${position}
          ORDER BY applied_at DESC LIMIT 1
        `;
        if (existing.length) {
          return json({
            is_duplicate:   true,
            warning:        'duplicate',
            message:        `You already tracked this job: ${position} at ${company}`,
            prev_status:    existing[0].current_status,
            prev_applied_at: existing[0].applied_at,
          }, 200, request);
        }
      }

      // Select the appropriate profile prompt.
      let activePrompt = SYSTEM_PROMPT;
      if (profileKey) {
        // The extension explicitly requested a specific profile.
        const rows = await sql`SELECT value FROM settings WHERE key = ${profileKey} LIMIT 1`;
        if (rows.length && rows[0].value) activePrompt = rows[0].value;
      } else {
        // Fall back to the dashboard's active prompt.
        activePrompt = await getSystemPrompt(sql, SYSTEM_PROMPT);
      }

      const userMessage = `Analyze this job description:\n\nPosition: ${position || 'Unknown'}\nCompany: ${company || 'Unknown'}\nURL: ${jobUrl || ''}\n\nJOB DESCRIPTION:\n${jobText.slice(0, 8000)}`;
      const result      = await callGemini(env.GEMINI_API_KEY, activePrompt, userMessage);
      result.is_duplicate = false;
      return json(result, 200, request);
    } catch (e) {
      return error('Analysis failed: ' + e.message, 500, request);
    }
  }

  // ── All routes below require a valid JWT ──
  const token = getToken(request);
  if (!token || !(await verifyToken(token, env.JWT_SECRET))) {
    return error('Unauthorized', 401, request);
  }

  try {

    // ── GET /stats ──
    if (path === '/stats' && method === 'GET') {
      const [
        overview, sources, timeline, scoreDistribution,
        topCompanies, avgResponseDays, sourcePerformance,
        scoreVsOutcome, monthlyTrend, textsData,
      ] = await Promise.all([
        sql`SELECT
              COUNT(*) AS total,
              COUNT(*) FILTER (WHERE current_status='applied') AS applied,
              (SELECT COUNT(DISTINCT application_id) FROM application_events WHERE status='hr_interview')  AS hr_interview,
              (SELECT COUNT(DISTINCT application_id) FROM application_events WHERE status='technical')     AS technical,
              COUNT(*) FILTER (WHERE current_status='offer')              AS offer,
              COUNT(*) FILTER (WHERE current_status='rejected')           AS rejected,
              COUNT(*) FILTER (WHERE current_status='rejected_technical') AS rejected_technical,
              COUNT(*) FILTER (WHERE current_status='ghost')              AS ghost,
              COUNT(*) FILTER (WHERE current_status='withdrawn')          AS withdrawn,
              ROUND(AVG(match_score))  AS avg_match_score,
              COUNT(cover_letter)      AS has_cover_letter
            FROM applications`,
        sql`SELECT source, COUNT(*) AS count FROM applications GROUP BY source ORDER BY count DESC`,
        sql`SELECT TO_CHAR(applied_at,'YYYY-MM') AS month, COUNT(*) AS count FROM applications WHERE applied_at IS NOT NULL GROUP BY month ORDER BY month`,
        sql`SELECT CASE
              WHEN match_score<50 THEN '0-49'  WHEN match_score<60 THEN '50-59'
              WHEN match_score<70 THEN '60-69' WHEN match_score<80 THEN '70-79'
              WHEN match_score<90 THEN '80-89' ELSE '90-100' END AS bucket,
              COUNT(*) AS count
            FROM applications WHERE match_score IS NOT NULL GROUP BY bucket ORDER BY bucket`,
        sql`SELECT company, COUNT(*) AS total,
              COUNT(*) FILTER (WHERE current_status='rejected' OR current_status='rejected_technical') AS rejected,
              COUNT(*) FILTER (WHERE current_status='ghost') AS ghost,
              COUNT(*) FILTER (WHERE current_status IN ('hr_interview','technical','offer')) AS advanced,
              ROUND(AVG(match_score)) AS avg_score
            FROM applications GROUP BY company ORDER BY total DESC, company ASC LIMIT 100`,
        sql`SELECT
              ROUND(AVG(rejected_at-applied_at)) AS avg_days_to_rejection,
              MIN(rejected_at-applied_at) AS min_days,
              MAX(rejected_at-applied_at) AS max_days
            FROM applications WHERE rejected_at IS NOT NULL AND applied_at IS NOT NULL`,
        sql`SELECT source, COUNT(*) AS total,
              COUNT(*) FILTER (WHERE current_status IN ('hr_interview','technical','offer')) AS advanced,
              COUNT(*) FILTER (WHERE current_status='rejected' OR current_status='rejected_technical') AS rejected,
              COUNT(*) FILTER (WHERE current_status='ghost') AS ghost,
              ROUND(AVG(match_score)) AS avg_score,
              ROUND(COUNT(*) FILTER (WHERE current_status IN ('hr_interview','technical','offer'))*100.0/NULLIF(COUNT(*),0)) AS advance_rate
            FROM applications GROUP BY source ORDER BY total DESC`,
        sql`SELECT CASE
              WHEN match_score<60 THEN 'below-60' WHEN match_score<70 THEN '60-69'
              WHEN match_score<80 THEN '70-79'    WHEN match_score<90 THEN '80-89' ELSE '90+' END AS bucket,
              COUNT(*) AS total,
              COUNT(*) FILTER (WHERE current_status IN ('hr_interview','technical','offer')) AS advanced,
              COUNT(*) FILTER (WHERE current_status='rejected' OR current_status='rejected_technical') AS rejected,
              COUNT(*) FILTER (WHERE current_status='ghost') AS ghost
            FROM applications WHERE match_score IS NOT NULL GROUP BY bucket ORDER BY bucket`,
        sql`SELECT TO_CHAR(applied_at,'YYYY-MM') AS month, COUNT(*) AS total,
              COUNT(*) FILTER (WHERE current_status IN ('hr_interview','technical','offer','rejected','rejected_technical')) AS responded,
              COUNT(*) FILTER (WHERE current_status='ghost') AS ghost,
              ROUND(AVG(match_score)) AS avg_score
            FROM applications WHERE applied_at IS NOT NULL GROUP BY month ORDER BY month`,
        sql`SELECT id, current_status, job_description FROM applications WHERE job_description IS NOT NULL`,
      ]);
      return json({
        overview: overview[0], sources, timeline, scoreDistribution,
        topCompanies, avgResponseDays: avgResponseDays[0],
        sourcePerformance, scoreVsOutcome, monthlyTrend, textsData,
      }, 200, request);
    }

    // ── GET /applications ──
    if (path === '/applications' && method === 'GET') {
      const p      = url.searchParams;
      const search = p.get('search') || '';
      const status = p.get('status') || '';
      const source = p.get('source') || '';
      const page   = parseInt(p.get('page') || '1');
      const limit  = parseInt(p.get('limit') || '50');
      const offset = (page - 1) * limit;

      let rows, countRows;
      if (search && status) {
        countRows = await sql`SELECT COUNT(*) AS count FROM applications WHERE (position ILIKE ${'%'+search+'%'} OR company ILIKE ${'%'+search+'%'}) AND current_status=${status}`;
        rows      = await sql`SELECT id,position,company,source,link,applied_at,match_score,current_status,rejected_at,last_contact_at,notes,created_at,updated_at FROM applications WHERE (position ILIKE ${'%'+search+'%'} OR company ILIKE ${'%'+search+'%'}) AND current_status=${status} ORDER BY applied_at DESC NULLS LAST LIMIT ${limit} OFFSET ${offset}`;
      } else if (search) {
        countRows = await sql`SELECT COUNT(*) AS count FROM applications WHERE position ILIKE ${'%'+search+'%'} OR company ILIKE ${'%'+search+'%'}`;
        rows      = await sql`SELECT id,position,company,source,link,applied_at,match_score,current_status,rejected_at,last_contact_at,notes,created_at,updated_at FROM applications WHERE position ILIKE ${'%'+search+'%'} OR company ILIKE ${'%'+search+'%'} ORDER BY applied_at DESC NULLS LAST LIMIT ${limit} OFFSET ${offset}`;
      } else if (status) {
        countRows = await sql`SELECT COUNT(*) AS count FROM applications WHERE current_status=${status}`;
        rows      = await sql`SELECT id,position,company,source,link,applied_at,match_score,current_status,rejected_at,last_contact_at,notes,created_at,updated_at FROM applications WHERE current_status=${status} ORDER BY applied_at DESC NULLS LAST LIMIT ${limit} OFFSET ${offset}`;
      } else if (source) {
        countRows = await sql`SELECT COUNT(*) AS count FROM applications WHERE source=${source}`;
        rows      = await sql`SELECT id,position,company,source,link,applied_at,match_score,current_status,rejected_at,last_contact_at,notes,created_at,updated_at FROM applications WHERE source=${source} ORDER BY applied_at DESC NULLS LAST LIMIT ${limit} OFFSET ${offset}`;
      } else {
        countRows = await sql`SELECT COUNT(*) AS count FROM applications`;
        rows      = await sql`SELECT id,position,company,source,link,applied_at,match_score,current_status,rejected_at,last_contact_at,notes,created_at,updated_at FROM applications ORDER BY applied_at DESC NULLS LAST LIMIT ${limit} OFFSET ${offset}`;
      }
      return json({ data: rows, total: parseInt(countRows[0].count), page, limit }, 200, request);
    }

    const matchOne = path.match(/^\/applications\/([^/]+)$/);

    // ── GET /applications/:id ──
    if (matchOne && method === 'GET') {
      const id  = matchOne[1];
      const app = await sql`SELECT * FROM applications WHERE id = ${id}`;
      if (!app.length) return error('Not found', 404, request);
      const events = await sql`SELECT * FROM application_events WHERE application_id = ${id} ORDER BY created_at ASC`;
      return json({ ...app[0], events }, 200, request);
    }

    // ── POST /applications ──
    if (path === '/applications' && method === 'POST') {
      const b = await request.json();
      const r = await sql`
        INSERT INTO applications
          (position,company,source,link,job_description,applied_at,match_score,cover_letter,current_status,notes)
        VALUES (
          ${b.position}, ${b.company}, ${b.source || 'other'}, ${b.link || null},
          ${b.job_description || null}, ${b.applied_at || null}, ${b.match_score || null},
          ${b.cover_letter || null}, ${b.current_status || 'applied'}, ${b.notes || null}
        ) RETURNING *
      `;
      return json(r[0], 201, request);
    }

    // ── PUT /applications/:id ──
    if (matchOne && method === 'PUT') {
      const id = matchOne[1];
      const b  = await request.json();
      const r  = await sql`
        UPDATE applications SET
          position         = COALESCE(${b.position         ?? null}, position),
          company          = COALESCE(${b.company          ?? null}, company),
          source           = COALESCE(${b.source           ?? null}, source),
          link             = ${b.link             ?? null},
          job_description  = ${b.job_description  ?? null},
          applied_at       = ${b.applied_at       ?? null},
          match_score      = ${b.match_score      ?? null},
          cover_letter     = ${b.cover_letter     ?? null},
          current_status   = COALESCE(${b.current_status   ?? null}, current_status),
          rejected_at      = ${b.rejected_at      ?? null},
          last_contact_at  = ${b.last_contact_at  ?? null},
          notes            = ${b.notes            ?? null}
        WHERE id = ${id} RETURNING *
      `;
      if (!r.length) return error('Not found', 404, request);
      return json(r[0], 200, request);
    }

    // ── DELETE /applications/:id ──
    if (matchOne && method === 'DELETE') {
      const id = matchOne[1];
      await sql`DELETE FROM application_events WHERE application_id = ${id}`;
      const r = await sql`DELETE FROM applications WHERE id = ${id} RETURNING id`;
      if (!r.length) return error('Not found', 404, request);
      return json({ deleted: id }, 200, request);
    }

    // ── POST /applications/:id/events ──
    const matchEvent = path.match(/^\/applications\/([^/]+)\/events$/);
    if (matchEvent && method === 'POST') {
      const id = matchEvent[1];
      const b  = await request.json();
      const r  = await sql`
        INSERT INTO application_events (application_id,status,scheduled_at,occurred_at,notes)
        VALUES (${id}, ${b.status}, ${b.scheduled_at || null}, ${b.occurred_at || null}, ${b.notes || null})
        RETURNING *
      `;
      await sql`UPDATE applications SET current_status=${b.status}, last_contact_at=NOW() WHERE id=${id}`;
      return json(r[0], 201, request);
    }

    // ── Settings ──

    // GET /settings — list all saved prompt profiles
    if (path === '/settings' && method === 'GET') {
      const rows = await sql`SELECT key, updated_at FROM settings WHERE key LIKE 'system_prompt_%' ORDER BY key`;
      return json(rows, 200, request);
    }

    // GET /settings/:key
    if (path.startsWith('/settings/') && method === 'GET') {
      const key  = path.replace('/settings/', '');
      const rows = await sql`SELECT key, value, updated_at FROM settings WHERE key = ${key}`;
      if (!rows.length) return json({ key, value: null }, 200, request);
      return json(rows[0], 200, request);
    }

    // PUT /settings/:key
    if (path.startsWith('/settings/') && method === 'PUT') {
      const key       = path.replace('/settings/', '');
      const { value } = await request.json();
      if (!value) return error('value required', 400, request);
      await sql`
        INSERT INTO settings (key, value, updated_at) VALUES (${key}, ${value}, NOW())
        ON CONFLICT (key) DO UPDATE SET value = ${value}, updated_at = NOW()
      `;
      return json({ key, value, updated_at: new Date().toISOString() }, 200, request);
    }

    // DELETE /settings/:key
    if (path.startsWith('/settings/') && method === 'DELETE') {
      const key = path.replace('/settings/', '');
      await sql`DELETE FROM settings WHERE key = ${key}`;
      return json({ deleted: key }, 200, request);
    }

    // ── GET /export/csv ──
    if (path === '/export/csv' && method === 'GET') {
      const rows    = await sql`SELECT id,position,company,source,link,applied_at,match_score,current_status,rejected_at,last_contact_at,notes,created_at FROM applications ORDER BY applied_at DESC NULLS LAST`;
      const headers = ['id','position','company','source','link','applied_at','match_score','current_status','rejected_at','last_contact_at','notes','created_at'];
      const escCSV  = v => {
        if (v == null) return '';
        const s = String(v).replace(/"/g, '""');
        return s.includes(',') || s.includes('"') || s.includes('\n') ? `"${s}"` : s;
      };
      const csv = [headers.join(','), ...rows.map(r => headers.map(h => escCSV(r[h])).join(','))].join('\n');
      return new Response(csv, {
        status:  200,
        headers: {
          ...getCORSHeaders(request),
          'Content-Type':        'text/csv',
          'Content-Disposition': `attachment; filename="job-tracker-${new Date().toISOString().slice(0,10)}.csv"`,
        },
      });
    }

    // ── Resume (KV) ──

    if (path === '/resume' && method === 'GET') {
      const data = await env.JOB_TRACKER_KV?.get('master_resume');
      return json({ resume: data ? JSON.parse(data) : null }, 200, request);
    }

    if (path === '/resume' && method === 'PUT') {
      const { resume } = await request.json();
      if (!resume) return error('resume data required', 400, request);
      await env.JOB_TRACKER_KV?.put('master_resume', JSON.stringify(resume));
      return json({ ok: true }, 200, request);
    }

    // ── Knowledge base ──

    if (path === '/kb' && method === 'GET') {
      const rows = await sql`SELECT id, category, title, content, metadata, created_at FROM knowledge_base ORDER BY category, created_at DESC`;
      return json({ chunks: rows }, 200, request);
    }

    if (path === '/kb' && method === 'POST') {
      const { category, title, content, metadata } = await request.json();
      if (!content) return error('content required', 400, request);
      const embedding = await getEmbedding(content, env.GEMINI_API_KEY);
      if (!embedding) return error('Failed to get embedding from Gemini', 500, request);
      const row = await sql`
        INSERT INTO knowledge_base (category, title, content, embedding, metadata)
        VALUES (
          ${category || 'general'}, ${title || ''}, ${content},
          ${JSON.stringify(embedding)}::vector,
          ${JSON.stringify(metadata || {})}::jsonb
        )
        RETURNING id, category, title, content, metadata, created_at
      `;
      return json(row[0], 201, request);
    }

    const matchKb = path.match(/^\/kb\/(\d+)$/);

    if (matchKb && method === 'PUT') {
      const id = matchKb[1];
      const { category, title, content, metadata } = await request.json();
      if (!content) return error('content required', 400, request);
      const embedding = await getEmbedding(content, env.GEMINI_API_KEY);
      if (!embedding) return error('Failed to get embedding from Gemini', 500, request);
      const row = await sql`
        UPDATE knowledge_base SET
          category  = ${category  || 'general'},
          title     = ${title     || ''},
          content   = ${content},
          embedding = ${JSON.stringify(embedding)}::vector,
          metadata  = ${JSON.stringify(metadata || {})}::jsonb
        WHERE id = ${id}
        RETURNING id, category, title, content, metadata, created_at
      `;
      if (!row.length) return error('Not found', 404, request);
      return json(row[0], 200, request);
    }

    if (matchKb && method === 'DELETE') {
      await sql`DELETE FROM knowledge_base WHERE id = ${matchKb[1]}`;
      return json({ deleted: matchKb[1] }, 200, request);
    }

    // ── Tailor ──

    const matchTailor        = path.match(/^\/applications\/([^/]+)\/tailor$/);
    const matchTailorConfirm = path.match(/^\/applications\/([^/]+)\/tailor\/confirm$/);

    if (matchTailor && method === 'POST') {
      try {
        const { result, tailorKey } = await runTailor(matchTailor[1], env, sql);
        return json({ ...result, tailor_key: tailorKey }, 200, request);
      } catch (e) {
        return error(e.message, 400, request);
      }
    }

    if (matchTailorConfirm && method === 'POST') {
      const id            = matchTailorConfirm[1];
      const { tailor_key } = await request.json();
      if (!tailor_key) return error('tailor_key required', 400, request);
      const cached = await env.JOB_TRACKER_KV?.get(tailor_key);
      if (!cached) return error('Tailoring session expired. Please tailor again.', 410, request);
      const { tailored_resume_bullets } = JSON.parse(cached);
      await sql`UPDATE applications SET tailored_resume = ${JSON.stringify(tailored_resume_bullets)} WHERE id = ${id}`;
      await env.JOB_TRACKER_KV?.delete(tailor_key);
      return json({ ok: true, message: 'Tailored resume saved.' }, 200, request);
    }


        return error('Not found', 404, request);

  } catch (e) {
    return error('Server error: ' + e.message, 500, request);
  }
}