import { neon } from '@neondatabase/serverless';
import { esc, fmtDate, statusEmoji } from './config.js';
import { SYSTEM_PROMPT, GEMINI_MODEL, getSystemPrompt } from './prompts.js';
import { callGemini } from './gemini.js';
import { runTailor } from './tailor.js';

// ── TELEGRAM BOT HANDLER ──
// Entry point called from the main fetch handler on POST /telegram.
export async function handleTelegram(update, env, ctx) {
  const sql             = neon(env.DATABASE_URL);
  const TG_BASE         = `https://api.telegram.org/bot${env.TELEGRAM_TOKEN}`;
  const ALLOWED_CHAT_ID = parseInt(env.TELEGRAM_CHAT_ID);

  // ── Low-level Telegram API helpers ──

  async function tgPost(method, body) {
    return fetch(`${TG_BASE}/${method}`, {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify(body),
    });
  }

  async function sendMsg(chat_id, text, extra = {}) {
    return tgPost('sendMessage', { chat_id, text, parse_mode: 'HTML', ...extra });
  }

  async function answerCallback(id, text = '') {
    return tgPost('answerCallbackQuery', { callback_query_id: id, text });
  }

  async function editMsg(chat_id, message_id, text, extra = {}) {
    return tgPost('editMessageText', {
      chat_id, message_id, text, parse_mode: 'HTML',
      reply_markup: { inline_keyboard: [] },
      ...extra,
    });
  }

  async function deleteMsg(chat_id, message_id) {
    return tgPost('deleteMessage', { chat_id, message_id }).catch(() => {});
  }

  // ── CALLBACK QUERY HANDLER ──
  if (update.callback_query) {
    const cb      = update.callback_query;
    const chat_id = cb.from.id;
    if (chat_id !== ALLOWED_CHAT_ID) return;

    const data = cb.data;
    await answerCallback(cb.id);

    // ── Main menu actions ──
    if (data.startsWith('menu:')) {
      const action = data.replace('menu:', '');
      await editMsg(chat_id, cb.message.message_id, '⏳ Loading...');

      if (action === 'status') {
        const [s] = await sql`
          SELECT
            COUNT(*) AS total,
            COUNT(*) FILTER (WHERE current_status='applied') AS applied,
            (SELECT COUNT(DISTINCT application_id) FROM application_events WHERE status='hr_interview') AS hr,
            (SELECT COUNT(DISTINCT application_id) FROM application_events WHERE status='technical')    AS technical,
            COUNT(*) FILTER (WHERE current_status='offer')    AS offer,
            COUNT(*) FILTER (WHERE current_status='rejected' OR current_status='rejected_technical') AS rejected,
            COUNT(*) FILTER (WHERE current_status='ghost')    AS ghost,
            ROUND(AVG(match_score)) AS avg_score
          FROM applications
        `;
        const total = parseInt(s.total) || 1;
        const rr = (((parseInt(s.hr) + parseInt(s.technical) + parseInt(s.offer) + parseInt(s.rejected)) / total) * 100).toFixed(1);
        const gr = ((parseInt(s.ghost) / total) * 100).toFixed(1);
        await sendMsg(chat_id,
          `📊 <b>Job Search Status</b>\n\n` +
          `📬 Total: <b>${s.total}</b>  |  ⏳ Pending: <b>${s.applied}</b>\n` +
          `🟡 HR: <b>${s.hr}</b>  |  🟣 Technical: <b>${s.technical}</b>  |  ✅ Offer: <b>${s.offer}</b>\n` +
          `🔴 Rejected: <b>${s.rejected}</b>  |  👻 Ghost: <b>${s.ghost}</b>\n\n` +
          `📈 Response Rate: <b>${rr}%</b>  |  👻 Ghost Rate: <b>${gr}%</b>\n⭐ Avg Match: <b>${s.avg_score || '—'}%</b>`
        );
      }

      if (action === 'today') {
        const apps = await sql`
          SELECT position, company, match_score, current_status
          FROM applications
          WHERE applied_at = CURRENT_DATE
          ORDER BY created_at DESC
        `;
        if (!apps.length) {
          await sendMsg(chat_id, '📅 <b>Today</b>\n\nNo applications yet. Get to it! 💪');
        } else {
          await sendMsg(chat_id,
            `📅 <b>Today's Applications (${apps.length})</b>\n\n` +
            apps.map(a =>
              `${statusEmoji(a.current_status)} <b>${a.company}</b> — <i>${a.position}</i>\n     ⭐ Match: ${a.match_score || '?'}%`
            ).join('\n\n')
          );
        }
      }

      if (action === 'week') {
        const [ws] = await sql`
          SELECT
            COUNT(*) AS total,
            ROUND(AVG(match_score)) AS avg_score,
            COUNT(*) FILTER (WHERE current_status != 'applied' AND current_status != 'ghost') AS responded
          FROM applications
          WHERE applied_at >= CURRENT_DATE - INTERVAL '7 days'
        `;
        const days = await sql`
          SELECT applied_at::date AS day, COUNT(*) AS count
          FROM applications
          WHERE applied_at >= CURRENT_DATE - INTERVAL '7 days'
          GROUP BY day ORDER BY day DESC
        `;
        const dayStr = days.map(d => {
          const niceDate = new Date(d.day).toLocaleDateString('en-GB', {
            weekday: 'short', day: '2-digit', month: 'short',
          });
          return `• ${niceDate}: <b>${d.count}</b> apps`;
        }).join('\n');
        await sendMsg(chat_id,
          `📆 <b>This Week</b>\n\n🎯 Total: <b>${ws.total}</b>  |  ⭐ Avg: <b>${ws.avg_score || '—'}%</b>  |  💬 Responded: <b>${ws.responded}</b>\n\n${dayStr || 'No data'}`
        );
      }

      if (action === 'interviews') {
        const events = await sql`
          SELECT ae.status, ae.scheduled_at, a.company, a.position
          FROM application_events ae
          JOIN applications a ON a.id = ae.application_id
          WHERE ae.scheduled_at > NOW()
            AND ae.status IN ('hr_interview', 'technical', 'offer')
          ORDER BY ae.scheduled_at ASC
          LIMIT 10
        `;
        if (!events.length) {
          await sendMsg(chat_id, '📅 <b>Upcoming Interviews</b>\n\nNone scheduled.');
        } else {
          await sendMsg(chat_id,
            `📅 <b>Upcoming Interviews</b>\n\n` +
            events.map(e =>
              `• ${new Date(e.scheduled_at).toLocaleString('en-IT', {
                timeZone: 'Europe/Rome', day: '2-digit', month: 'short',
                hour: '2-digit', minute: '2-digit',
              })} — <b>${e.company}</b> (${e.status.replace('_', ' ')})`
            ).join('\n')
          );
        }
      }

      if (action === 'linkedin') {
        await env.JOB_TRACKER_KV?.put(`linkedin_mode:${chat_id}`, '1', { expirationTtl: 300 });
        await sendMsg(chat_id,
          `✍️ <b>LinkedIn Post Generator</b>\n\nSend me the content — article, topic, project, challenge, lesson.\nI'll write a ready-to-post LinkedIn post for you.`,
          { reply_markup: { inline_keyboard: [[{ text: '❌ Cancel', callback_data: 'cancel' }]] } }
        );
      }
      return;
    }

    // ── Cancel / dismiss ──
    if (data === 'cancel') {
      await env.JOB_TRACKER_KV?.delete(`linkedin_mode:${cb.from.id}`);
      await editMsg(chat_id, cb.message.message_id, '❌ Cancelled.');
      return;
    }

    // ── Application detail view ──
    if (data.startsWith('select_app:')) {
      const id   = data.replace('select_app:', '');
      const apps = await sql`
        SELECT id, company, position, current_status, match_score, applied_at
        FROM applications WHERE id = ${id}
      `;
      if (!apps.length) { await sendMsg(chat_id, '❌ Not found.'); return; }
      const a  = apps[0];
      const se = statusEmoji(a.current_status);
      await editMsg(chat_id, cb.message.message_id,
        `${se} <b>${a.company}</b> — ${a.position}\n⭐ ${a.match_score || '?'}%  |  📅 ${a.applied_at ? fmtDate(a.applied_at) : '?'}\nStatus: <b>${a.current_status.replace(/_/g, ' ')}</b>\n\nChoose action:`,
        { reply_markup: { inline_keyboard: [
          [{ text: '🔴 Reject', callback_data: `reject:${id}` }, { text: '🟡 HR', callback_data: `hr:${id}` }, { text: '🟣 Technical', callback_data: `technical:${id}` }],
          [{ text: '✅ Offer', callback_data: `offer:${id}` }, { text: '👻 Ghost', callback_data: `ghost:${id}` }, { text: '📄 Tailor', callback_data: `tailor:${id}` }],
          [{ text: '🗑 Delete', callback_data: `delete_app:${id}` }, { text: '« Back', callback_data: 'cancel' }],
        ]}}
      );
      return;
    }

    // ── Source picker before saving a job ──
    if (data.startsWith('save_job:')) {
      const jobKey = data.replace('save_job:', '');
      const cached = await env.JOB_TRACKER_KV?.get(`pending_job:${jobKey}`);
      if (!cached) {
        await editMsg(chat_id, cb.message.message_id, '⚠️ Job expired. Send the description again.');
        return;
      }
      await editMsg(chat_id, cb.message.message_id, '📌 <b>Select job source:</b>', {
        reply_markup: { inline_keyboard: [
          [{ text: '🔵 LinkedIn (Regular)',     callback_data: `do_save:${jobKey}:linkedin_apply` }],
          [{ text: '⚡ LinkedIn (Easy Apply)',  callback_data: `do_save:${jobKey}:linkedin_easy`  }],
          [{ text: '🟠 Indeed',                callback_data: `do_save:${jobKey}:indeed`         }],
          [{ text: '🔶 Glassdoor',             callback_data: `do_save:${jobKey}:glassdoor`      }],
          [{ text: '🇮🇹 InfoJobs',             callback_data: `do_save:${jobKey}:infojobs`       }],
          [{ text: '🌍 Welcome to the Jungle', callback_data: `do_save:${jobKey}:wttj`           }],
          [{ text: '❓ Other',                 callback_data: `do_save:${jobKey}:other`           }],
          [{ text: '❌ Cancel',                callback_data: 'cancel'                            }],
        ]},
      });
      return;
    }

    // ── Force re-analyze a potentially duplicate job ──
    if (data.startsWith('force_analyze:')) {
      const dupKey = data.replace('force_analyze:', '');
      const cached = await env.JOB_TRACKER_KV?.get(`force_job:${dupKey}`);
      if (!cached) {
        await editMsg(chat_id, cb.message.message_id, '⚠️ Expired. Send the job again.');
        return;
      }
      const { jobText, jobUrl } = JSON.parse(cached);
      const analyzeKey = `ana_${Date.now()}`;
      await env.JOB_TRACKER_KV?.put(
        `pending_analyze:${analyzeKey}`,
        JSON.stringify({ jobText, jobUrl }),
        { expirationTtl: 600 }
      );
      const profiles = await sql`SELECT key FROM settings WHERE key LIKE 'system_prompt_%' ORDER BY key`;
      const buttons  = profiles.map(p => [{
        text: `🤖 ${p.key.replace('system_prompt_', '').toUpperCase()}`,
        callback_data: `do_analyze:${analyzeKey}:${p.key}`,
      }]);
      buttons.push([{ text: '❌ Cancel', callback_data: 'cancel' }]);
      await editMsg(chat_id, cb.message.message_id,
        '🤖 <b>Which profile should I use for analysis?</b>',
        { reply_markup: { inline_keyboard: buttons } }
      );
      return;
    }

    // ── Run job analysis with selected profile ──
    if (data.startsWith('do_analyze:')) {
      const parts      = data.split(':');
      const analyzeKey = parts[1];
      const profileKey = parts[2];

      const cached = await env.JOB_TRACKER_KV?.get(`pending_analyze:${analyzeKey}`);
      if (!cached) {
        await editMsg(chat_id, cb.message.message_id, '⚠️ Session expired. Please send the job again.');
        return;
      }
      const { jobText, jobUrl } = JSON.parse(cached);
      await editMsg(chat_id, cb.message.message_id,
        `🔍 Analyzing as <b>${profileKey.replace('system_prompt_', '').toUpperCase()}</b>...`
      );

      try {
        // Load the selected profile prompt from settings.
        let activePrompt = SYSTEM_PROMPT;
        const rows = await sql`SELECT value FROM settings WHERE key = ${profileKey} LIMIT 1`;
        if (rows.length && rows[0].value) activePrompt = rows[0].value;

        const result     = await callGemini(env.GEMINI_API_KEY, activePrompt, `Analyze this job description:\n\n${jobText.slice(0, 8000)}`);
        const score      = result.match_score_overall || 0;
        const scoreEmoji = score >= 75 ? '🟢' : score >= 55 ? '🟡' : '🔴';
        const jobKey     = `job_${Date.now()}`;

        // Store Gemini result as a separate serialised string to prevent JSON nesting issues
        // when the cover letter or other fields contain special characters.
        await env.JOB_TRACKER_KV?.put(
          `pending_job:${jobKey}`,
          JSON.stringify({
            resultStr:   JSON.stringify(result),
            jobText:     jobText.slice(0, 8000),
            position:    result.job_title,
            company:     result.company_name,
            url:         jobUrl,
            usedProfile: profileKey,
          }),
          { expirationTtl: 3600 }
        );

        await editMsg(chat_id, cb.message.message_id,
          `${scoreEmoji} <b>${result.job_title || '?'}</b> @ <b>${result.company_name || '?'}</b>\n\n` +
          `⭐ Match: <b>${score}%</b> (Tech: ${result.match_score_technical}% | Exp: ${result.match_score_experience}% | Domain: ${result.match_score_domain}%)\n\n` +
          `${result.recommendation?.includes('confidence') ? '✅' : result.recommendation?.includes('manage') ? '🟡' : result.recommendation?.includes('stretch') ? '🟠' : '🔴'} <b>${result.recommendation || '—'}</b>\n${result.recommendation_reasoning || ''}\n\n` +
          `<b>Gaps:</b>\n${(result.gaps || '').slice(0, 300)}`,
          { reply_markup: { inline_keyboard: [[
            { text: '✅ Save to tracker', callback_data: `save_job:${jobKey}` },
            { text: '📝 Cover Letter',    callback_data: `get_cl:${jobKey}`   },
            { text: '❌ Skip',            callback_data: 'cancel'             },
          ]]}}
        );
      } catch (e) {
        await editMsg(chat_id, cb.message.message_id, `❌ Analysis failed: ${e.message}`);
      }
      return;
    }

    // ── Save job to tracker with selected source ──
    if (data.startsWith('do_save:')) {
      const parts  = data.split(':');
      const jobKey = parts[1];
      const source = parts[2] || 'other';

      const cached = await env.JOB_TRACKER_KV?.get(`pending_job:${jobKey}`);
      if (!cached) {
        await editMsg(chat_id, cb.message.message_id, '⚠️ Job expired. Send the description again.');
        return;
      }
      const job = JSON.parse(cached);

      // Unwrap the nested Gemini result from its serialised string wrapper.
      if (job.resultStr) job.result = JSON.parse(job.resultStr);

      const richNotes =
        `📊 SCORES: Tech: ${job.result.match_score_technical}% | Exp: ${job.result.match_score_experience}% | Domain: ${job.result.match_score_domain}%\n\n` +
        `📝 OVERVIEW:\n${job.result.job_overview || ''}\n\n` +
        `🎯 RECOMMENDATION:\n${job.result.recommendation || ''}\n${job.result.recommendation_reasoning || ''}\n\n` +
        `✅ STRONG MATCHES:\n${job.result.strong_matches || ''}\n\n` +
        `⚠️ GAPS:\n${job.result.gaps || ''}\n\n` +
        `💡 TIPS:\n${job.result.tips || ''}`;

      const inserted = await sql`
        INSERT INTO applications
          (position, company, source, link, job_description, applied_at, match_score, cover_letter, current_status, notes)
        VALUES (
          ${job.result.job_title  || job.position},
          ${job.result.company_name || job.company},
          ${source},
          ${job.url      || null},
          ${job.jobText  || null},
          ${new Date().toISOString().slice(0, 10)},
          ${job.result.match_score_overall},
          ${job.result.cover_letter || null},
          'applied',
          ${richNotes}
        )
        RETURNING id
      `;
      const appId       = inserted[0]?.id;
      const profileUsed = job.usedProfile || 'system_prompt_data';

      await env.JOB_TRACKER_KV?.delete(`pending_job:${jobKey}`);

      // Only show the "Tailor Resume" button for the primary profile.
      const finalButtons = profileUsed === 'system_prompt_data'
        ? [[{ text: '📄 Tailor Resume', callback_data: `tailor:${appId}` }, { text: '❌ Skip', callback_data: 'cancel' }]]
        : [];

      await editMsg(chat_id, cb.message.message_id,
        `✅ <b>Saved Successfully!</b>\n\n💼 <b>${job.result.job_title || ''}</b> @ <b>${job.result.company_name || ''}</b>\n📌 Source: <b>${source}</b>`,
        { reply_markup: { inline_keyboard: finalButtons } }
      );
      return;
    }

    // ── Send cover letter for a pending analysis ──
    if (data.startsWith('get_cl:')) {
      const jobKey = data.replace('get_cl:', '');
      const cached = await env.JOB_TRACKER_KV?.get(`pending_job:${jobKey}`);
      if (!cached) { await editMsg(chat_id, cb.message.message_id, '⚠️ Job expired.'); return; }
      const job = JSON.parse(cached);
      if (job.resultStr && !job.result) job.result = JSON.parse(job.resultStr);
      await editMsg(chat_id, cb.message.message_id, '📝 Cover letter sent below.');
      await sendMsg(chat_id, `📝 <b>Cover Letter:</b>\n\n${(job.result.cover_letter || '').slice(0, 3800)}`);
      return;
    }

    // ── Trigger resume tailoring in background ──
    if (data.startsWith('tailor:')) {
      const appId = data.replace('tailor:', '').trim();
      await editMsg(chat_id, cb.message.message_id, '⏳ Tailoring in background...');
      const workingRes    = await sendMsg(chat_id, '🔍 Analyzing and generating suggestions...\n\n<i>This takes ~15 seconds.</i>');
      const workingData   = await workingRes.json();
      const workingMsgId  = workingData?.result?.message_id;

      const tailorWork = async () => {
        try {
          const { result, tailorKey, company, position } = await runTailor(appId, env, sql);
          if (workingMsgId) await deleteMsg(chat_id, workingMsgId);

          let msg = `📄 <b>${esc(company)} — ${esc(position)}</b>\n`;
          msg    += `⭐ +${result.score_improvement_estimate || 0}% estimated improvement\n`;
          if (result.skills_to_highlight?.length) {
            msg += `🔑 ${esc(result.skills_to_highlight.slice(0, 4).join(', '))}\n`;
          }
          msg += '\n';
          (result.suggestions || []).slice(0, 3).forEach((s, i) => {
            msg += `${i + 1}. <b>${esc(s.target)}</b>\n<i>${esc(s.reason)}</i>\n\n`;
          });

          await sendMsg(chat_id, msg.slice(0, 3800), {
            reply_markup: { inline_keyboard: [
              [{ text: '✅ Confirm & Save', callback_data: `tconf:${tailorKey}` }],
              [{ text: '❌ Skip',           callback_data: 'cancel'             }],
            ]},
          });
        } catch (e) {
          if (workingMsgId) await deleteMsg(chat_id, workingMsgId);
          await sendMsg(chat_id, `❌ Tailoring failed: ${esc(e.message)}`);
        }
      };

      // Use waitUntil so the Worker stays alive past the HTTP response.
      if (ctx?.waitUntil) ctx.waitUntil(tailorWork());
      else tailorWork();
      return;
    }

    // ── Confirm and persist tailored resume ──
    if (data.startsWith('tconf:')) {
      const tailorKey = data.replace('tconf:', '');
      const cached    = await env.JOB_TRACKER_KV?.get(tailorKey);
      if (!cached) {
        await editMsg(chat_id, cb.message.message_id, '⚠️ Session expired. Please tailor again.');
        return;
      }
      const { appId, tailored_resume_bullets } = JSON.parse(cached);
      await sql`UPDATE applications SET tailored_resume = ${JSON.stringify(tailored_resume_bullets)} WHERE id = ${appId}`;
      await env.JOB_TRACKER_KV?.delete(tailorKey);
      await editMsg(chat_id, cb.message.message_id, '✅ <b>Tailored resume saved!</b>\nDownload the CV from the dashboard.');
      return;
    }

    // ── Ghost a job ──
    if (data.startsWith('ghost:')) {
      const id = data.replace('ghost:', '');
      await sql`UPDATE applications SET current_status='ghost', last_contact_at=NOW() WHERE id=${id}`;
      await sql`INSERT INTO application_events (application_id, status, occurred_at) VALUES (${id}, 'ghost', NOW())`;
      await editMsg(chat_id, cb.message.message_id, '👻 Marked as ghost.');
      return;
    }

    // ── Delete an application ──
    if (data.startsWith('delete_app:')) {
      const id = data.replace('delete_app:', '');
      await sql`DELETE FROM application_events WHERE application_id = ${id}`;
      await sql`DELETE FROM applications WHERE id = ${id}`;
      await editMsg(chat_id, cb.message.message_id, '🗑 Deleted.');
      return;
    }

    // ── Status update shortcuts (reject / hr / technical / offer) ──
    const STATUS_MAP = {
      'offer:':     { status: 'offer',        msg: '✅ Offer received! 🎉', rejected: false },
      'reject:':    { status: 'rejected',      msg: '🔴 Marked as rejected.', rejected: true  },
      'hr:':        { status: 'hr_interview',  msg: '🟡 HR Interview!',       rejected: false },
      'technical:': { status: 'technical',     msg: '🟣 Technical Interview!', rejected: false },
    };
    for (const [prefix, cfg] of Object.entries(STATUS_MAP)) {
      if (data.startsWith(prefix)) {
        const id = data.slice(prefix.length);
        if (cfg.rejected) {
          await sql`UPDATE applications SET current_status=${cfg.status}, rejected_at=NOW(), last_contact_at=NOW() WHERE id=${id}`;
        } else {
          await sql`UPDATE applications SET current_status=${cfg.status}, last_contact_at=NOW() WHERE id=${id}`;
        }
        await sql`INSERT INTO application_events (application_id, status, occurred_at) VALUES (${id}, ${cfg.status}, NOW())`;
        await editMsg(chat_id, cb.message.message_id, cfg.msg);
        return;
      }
    }

    return;
  }

  // ── MESSAGE HANDLER ──
  if (!update.message) return;
  const msg     = update.message;
  const chat_id = msg.chat.id;
  let text      = (msg.text || '').trim();

  if (chat_id !== ALLOWED_CHAT_ID) {
    await sendMsg(chat_id, '🔒 This bot is private.');
    return;
  }

  // Map keyboard shortcut labels to slash commands.
  const SHORTCUTS = {
    '📊 Status':        '/status',
    '📅 Today':         '/today',
    '📆 Week':          '/week',
    '🗓 Interviews':    '/interviews',
    '✍️ LinkedIn Post': '/linkedin',
    '🧹 Clear':         '/clear',
    '❓ Help':          '/help',
  };
  if (SHORTCUTS[text]) text = SHORTCUTS[text];

  // ── LinkedIn post mode ──
  // If linkedin_mode is set in KV, the next non-command message is treated as post content.
  const linkedinMode = await env.JOB_TRACKER_KV?.get(`linkedin_mode:${chat_id}`);
  if (linkedinMode && text && !text.startsWith('/')) {
    await env.JOB_TRACKER_KV?.delete(`linkedin_mode:${chat_id}`);
    await sendMsg(chat_id, '✍️ Analyzing context & writing an engaging LinkedIn post...');
    try {
      const resumeRaw = await env.JOB_TRACKER_KV?.get('master_resume');
      const prompt    = "You are a LinkedIn post writer. Write engaging posts.";
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${env.GEMINI_API_KEY}`,
        {
          method:  'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            system_instruction: { parts: [{ text: prompt }] },
            contents: [{ role: 'user', parts: [{ text: text.slice(0, 6000) }] }],
            generationConfig: { temperature: 0.8, maxOutputTokens: 2000 },
          }),
        }
      );
      const d    = await res.json();
      const post = d.candidates?.[0]?.content?.parts?.[0]?.text || '';
      if (!post) throw new Error('Gemini returned an empty response.');
      await sendMsg(chat_id, `✍️ <b>LinkedIn Post — ready to copy:</b>\n\n${post.slice(0, 3800)}`);
    } catch (e) {
      await sendMsg(chat_id, `❌ Failed: ${e.message}`);
    }
    return;
  }

  // ── /start | /help | /menu ──
  if (text === '/start' || text === '/help' || text === '/menu') {
    await tgPost('setMyCommands', {
      commands: [
        { command: 'menu',       description: '📋 Main menu'             },
        { command: 'status',     description: '📊 Pipeline overview'     },
        { command: 'today',      description: '📅 Today\'s applications' },
        { command: 'week',       description: '📆 This week summary'     },
        { command: 'interviews', description: '🗓 Upcoming interviews'   },
        { command: 'linkedin',   description: '✍️ Write a LinkedIn post' },
      ],
    });
    await sendMsg(chat_id,
      `👋 <b>Job Tracker Bot</b>\n\n` +
      `<b>🤖 Analyze & Tailor:</b>\nPaste any job description to analyze with Gemini, save to tracker, and tailor your resume.\n\n` +
      `<b>🔍 Search:</b>\nType a <code>Company name</code> to search your applications.\n\n` +
      `👇 <i>Use the menu below for quick actions:</i>`,
      {
        reply_markup: {
          keyboard: [
            [{ text: '📊 Status' }, { text: '📅 Today'         }],
            [{ text: '📆 Week'   }, { text: '🗓 Interviews'    }],
            [{ text: '✍️ LinkedIn Post' }, { text: '❓ Help'   }],
          ],
          resize_keyboard: true,
          is_persistent:   true,
        },
      }
    );
    return;
  }

  // ── /status ──
  if (text === '/status') {
    const [s] = await sql`
      SELECT
        COUNT(*) AS total,
        COUNT(*) FILTER (WHERE current_status='applied') AS applied,
        (SELECT COUNT(DISTINCT application_id) FROM application_events WHERE status='hr_interview') AS hr,
        (SELECT COUNT(DISTINCT application_id) FROM application_events WHERE status='technical')    AS technical,
        COUNT(*) FILTER (WHERE current_status='offer')   AS offer,
        COUNT(*) FILTER (WHERE current_status='rejected' OR current_status='rejected_technical') AS rejected,
        COUNT(*) FILTER (WHERE current_status='ghost')   AS ghost,
        ROUND(AVG(match_score)) AS avg_score
      FROM applications
    `;
    const total = parseInt(s.total) || 1;
    const rr = (((parseInt(s.hr) + parseInt(s.technical) + parseInt(s.offer) + parseInt(s.rejected)) / total) * 100).toFixed(1);
    const gr = ((parseInt(s.ghost) / total) * 100).toFixed(1);
    await sendMsg(chat_id,
      `📊 <b>Job Search Status</b>\n\n` +
      `📬 Total Applied: <b>${s.total}</b>\n⏳ Pending: <b>${s.applied}</b>\n` +
      `🟡 HR Interview: <b>${s.hr}</b>\n🟣 Technical: <b>${s.technical}</b>\n✅ Offers: <b>${s.offer}</b>\n` +
      `🔴 Rejected: <b>${s.rejected}</b>\n👻 Ghost: <b>${s.ghost}</b>\n\n` +
      `📈 Response Rate: <b>${rr}%</b>\n👻 Ghost Rate: <b>${gr}%</b>\n⭐ Avg Match: <b>${s.avg_score || '—'}%</b>`
    );
    return;
  }

  // ── /today ──
  if (text === '/today') {
    const apps = await sql`
      SELECT position, company, match_score, current_status
      FROM applications WHERE applied_at = CURRENT_DATE ORDER BY created_at DESC
    `;
    if (!apps.length) {
      await sendMsg(chat_id, '📅 <b>Today</b>\n\nNo applications yet. Get to it! 💪');
    } else {
      await sendMsg(chat_id,
        `📅 <b>Today's Applications (${apps.length})</b>\n\n` +
        apps.map(a =>
          `${statusEmoji(a.current_status)} <b>${a.company}</b> — <i>${a.position}</i>\n     ⭐ Match: ${a.match_score || '?'}%`
        ).join('\n\n')
      );
    }
    return;
  }

  // ── /week ──
  if (text === '/week') {
    const [ws] = await sql`
      SELECT COUNT(*) AS total, ROUND(AVG(match_score)) AS avg_score,
             COUNT(*) FILTER (WHERE current_status != 'applied' AND current_status != 'ghost') AS responded
      FROM applications WHERE applied_at >= CURRENT_DATE - INTERVAL '7 days'
    `;
    const days = await sql`
      SELECT applied_at::date AS day, COUNT(*) AS count
      FROM applications WHERE applied_at >= CURRENT_DATE - INTERVAL '7 days'
      GROUP BY day ORDER BY day DESC
    `;
    const dayStr = days.map(d => {
      const niceDate = new Date(d.day).toLocaleDateString('en-GB', {
        weekday: 'short', day: '2-digit', month: 'short',
      });
      return `• ${niceDate}: <b>${d.count}</b> apps`;
    }).join('\n');
    await sendMsg(chat_id,
      `📆 <b>This Week</b>\n\n🎯 Total: <b>${ws.total}</b>  |  ⭐ Avg: <b>${ws.avg_score || '—'}%</b>  |  💬 Responded: <b>${ws.responded}</b>\n\n${dayStr || 'No data'}`
    );
    return;
  }

  // ── /interviews ──
  if (text === '/interviews') {
    const events = await sql`
      SELECT ae.status, ae.scheduled_at, a.company, a.position
      FROM application_events ae
      JOIN applications a ON a.id = ae.application_id
      WHERE ae.scheduled_at > NOW() AND ae.status IN ('hr_interview', 'technical', 'offer')
      ORDER BY ae.scheduled_at ASC LIMIT 10
    `;
    if (!events.length) {
      await sendMsg(chat_id, '📅 <b>Upcoming Interviews</b>\n\nNo scheduled interviews.');
    } else {
      await sendMsg(chat_id,
        `📅 <b>Upcoming Interviews</b>\n\n` +
        events.map(e =>
          `• ${new Date(e.scheduled_at).toLocaleString('en-IT', {
            timeZone: 'Europe/Rome', day: '2-digit', month: 'short',
            hour: '2-digit', minute: '2-digit',
          })} — <b>${e.company}</b> (${e.status.replace('_', ' ')})`
        ).join('\n')
      );
    }
    return;
  }

  // ── /linkedin ──
  if (text === '/linkedin') {
    await env.JOB_TRACKER_KV?.put(`linkedin_mode:${chat_id}`, '1', { expirationTtl: 300 });
    await sendMsg(chat_id,
      `✍️ <b>LinkedIn Post Generator</b>\n\nSend me the content — article, topic, project, challenge, lesson.\nI'll write a ready-to-post LinkedIn post for you.`,
      { reply_markup: { inline_keyboard: [[{ text: '❌ Cancel', callback_data: 'cancel' }]] } }
    );
    return;
  }

  // ── Company search ──
  // A short message that isn't a command and isn't a job description is treated
  // as a company name search.
  const urlMatch   = text.match(/https?:\/\/[^\s]+/);
  const jobUrl     = urlMatch ? urlMatch[0] : null;
  const wordCount  = text.split(/\s+/).length;
  const isJobDesc  = wordCount > 30 || jobUrl;
  const isSearch   = !isJobDesc && !text.startsWith('/') && wordCount <= 8;

  if (isSearch) {
    try {
      const apps = await sql`
        SELECT id, position, company, current_status, applied_at, match_score
        FROM applications WHERE company ILIKE ${'%' + text + '%'}
        ORDER BY applied_at DESC LIMIT 10
      `;
      if (!apps.length) {
        await sendMsg(chat_id, `❓ No results for "<b>${text}</b>"\n\nTip: paste a job description to analyze it.`);
        return;
      }
      const NUMS = ['1️⃣','2️⃣','3️⃣','4️⃣','5️⃣','6️⃣','7️⃣','8️⃣','9️⃣','🔟'];
      let msgText = `🔍 <b>${apps.length} application${apps.length > 1 ? 's' : ''} for "${text}"</b>\n\n`;
      let buttons = [];
      let btnRow  = [];

      apps.forEach((a, i) => {
        const num       = NUMS[i];
        const dateStr   = a.applied_at ? fmtDate(a.applied_at) : 'No Date';
        const statusStr = a.current_status.replace(/_/g, ' ');
        msgText += `${num} ${statusEmoji(a.current_status)} <b>${a.company}</b> — ${a.position}\n      📅 ${dateStr}  |  <i>${statusStr}</i>\n\n`;
        btnRow.push({ text: `${num} Manage`, callback_data: `select_app:${a.id}` });
        if (btnRow.length === 2 || i === apps.length - 1) { buttons.push(btnRow); btnRow = []; }
      });
      buttons.push([{ text: '❌ Close', callback_data: 'cancel' }]);
      await sendMsg(chat_id, msgText, { reply_markup: { inline_keyboard: buttons } });
    } catch (e) {
      await sendMsg(chat_id, `❌ Search error: ${e.message}`);
    }
    return;
  }

  // ── Job description analysis ──
  if (isJobDesc) {
    let jobText = text;

    // If the message contains a URL, try to scrape the page for the full JD.
    if (jobUrl) {
      try {
        const pageRes = await fetch(jobUrl, { headers: { 'User-Agent': 'Mozilla/5.0' } });
        const html    = await pageRes.text();
        jobText = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').slice(0, 8000);
      } catch {
        jobText = text;
      }

      // Hard duplicate check by exact URL match.
      const existingLink = await sql`
        SELECT id, company, position, applied_at, current_status
        FROM applications WHERE link = ${jobUrl} LIMIT 1
      `;
      if (existingLink.length) {
        const e           = existingLink[0];
        const statusMark  = e.current_status === 'applied' ? '⏳' : e.current_status === 'offer' ? '✅' : '🔴';
        await sendMsg(chat_id,
          `⚠️ <b>Duplicate Job!</b>\n\nYou already tracked this link:\n📌 <b>${e.company} — ${e.position}</b>\n📅 ${e.applied_at ? fmtDate(e.applied_at) : '?'}  |  Status: <b>${statusMark} ${e.current_status.replace(/_/g, ' ')}</b>\n\n<i>No need to apply again! 😎</i>`
        );
        return;
      }
    }

    // Soft duplicate check by matching the first 40 characters of the JD text.
    if (jobText && jobText.length > 50) {
      const firstWords = jobText.split(/\s+/).slice(0, 8).join(' ');
      const existing   = await sql`
        SELECT id, company, position, applied_at, current_status
        FROM applications WHERE job_description ILIKE ${'%' + firstWords.slice(0, 40) + '%'} LIMIT 1
      `;
      if (existing.length) {
        const e      = existing[0];
        const dupKey = `dup_${Date.now()}`;
        await env.JOB_TRACKER_KV?.put(`force_job:${dupKey}`, JSON.stringify({ jobText, jobUrl }), { expirationTtl: 600 });
        await sendMsg(chat_id,
          `⚠️ <b>Possible Duplicate!</b>\n\nThis listing looks similar to one you already tracked:\n<b>${e.company} — ${e.position}</b>\n📅 ${e.applied_at ? fmtDate(e.applied_at) : '?'}  |  Status: <b>${e.current_status.replace(/_/g, ' ')}</b>`,
          { reply_markup: { inline_keyboard: [[
            { text: '✅ Analyze anyway', callback_data: `force_analyze:${dupKey}` },
            { text: '❌ Cancel',         callback_data: 'cancel'                  },
          ]]}}
        );
        return;
      }
    }

    // No duplicate — ask which profile to use for analysis.
    const analyzeKey = `ana_${Date.now()}`;
    await env.JOB_TRACKER_KV?.put(
      `pending_analyze:${analyzeKey}`,
      JSON.stringify({ jobText, jobUrl }),
      { expirationTtl: 600 }
    );
    const profiles = await sql`SELECT key FROM settings WHERE key LIKE 'system_prompt_%' ORDER BY key`;
    const buttons  = profiles.map(p => [{
      text: `🤖 ${p.key.replace('system_prompt_', '').toUpperCase()}`,
      callback_data: `do_analyze:${analyzeKey}:${p.key}`,
    }]);
    buttons.push([{ text: '❌ Cancel', callback_data: 'cancel' }]);
    await sendMsg(chat_id,
      '🤖 <b>Which profile should I use to analyze this job?</b>',
      { reply_markup: { inline_keyboard: buttons } }
    );
    return;
  }

  await sendMsg(chat_id, `💬 Send a job description or a company name.\nTap ❓ Help for options.`);
}