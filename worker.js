import { getCORSHeaders } from './src/config.js';
import { handleRoutes }   from './src/routes.js';
import { handleTelegram } from './src/telegram.js';

// ── CLOUDFLARE WORKER ENTRY POINT ──
// This file is intentionally minimal. All logic lives in src/.
//
//  src/config.js    — CORS, response helpers, shared constants
//  src/prompts.js   — all Gemini prompts (edit here to change model or prompts)
//  src/gemini.js    — Gemini API calls, embeddings, streaming, RAG search
//  src/auth.js      — JWT sign / verify / extract
//  src/tailor.js    — resume tailoring (shared by API and Telegram)
//  src/telegram.js  — Telegram bot handler
//  src/routes.js    — REST API endpoints

export default {
  async fetch(request, env, ctx) {
    const method = request.method;

    // Handle CORS preflight for all routes.
    if (method === 'OPTIONS') {
      return new Response(null, { headers: getCORSHeaders(request) });
    }

    const url  = new URL(request.url);
    const path = url.pathname;

    // Telegram webhook — fire-and-forget; always respond 200 immediately.
    if (path === '/telegram' && method === 'POST') {
      const update = await request.json();
      ctx.waitUntil(
        handleTelegram(update, env, ctx).catch(async e => {
          console.error('Telegram handler error:', e.message);
          const chatId = update?.message?.chat?.id || update?.callback_query?.from?.id;
          if (chatId) {
            await fetch(`https://api.telegram.org/bot${env.TELEGRAM_TOKEN}/sendMessage`, {
              method:  'POST',
              headers: { 'Content-Type': 'application/json' },
              body:    JSON.stringify({ chat_id: chatId, text: `❌ Error: ${e.message}` }),
            });
          }
        })
      );
      return new Response('ok', { status: 200 });
    }

    // All other routes.
    return handleRoutes(request, env);
  },
};