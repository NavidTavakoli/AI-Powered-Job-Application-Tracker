// ── CORS ──
// Returns CORS headers allowing the Chrome extension and the personal site.
export function getCORSHeaders(request) {
  const origin = request ? (request.headers.get('Origin') || '') : '';
  const isAllowed =
    origin.startsWith('chrome-extension://') ||
    origin.includes('your-domain.com');
  return {
    'Access-Control-Allow-Origin': isAllowed ? origin : 'https://your-domain.com',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  };
}

// ── JSON RESPONSE HELPERS ──
export function json(data, status = 200, req) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...getCORSHeaders(req), 'Content-Type': 'application/json' },
  });
}

export function error(msg, status = 400, req) {
  return json({ error: msg }, status, req);
}

// ── HTML ESCAPE ──
// Used when inserting user-supplied text into Telegram HTML messages.
export function esc(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

// ── DATE FORMATTER ──
export function fmtDate(d) {
  return d ? new Date(d).toISOString().slice(0, 10) : '?';
}

// ── STATUS EMOJI MAP ──
// Maps application status strings to display emojis used across Telegram messages.
export const STATUS_EMOJI = {
  applied:             '⏳',
  hr_interview:        '🟡',
  technical:           '🟣',
  offer:               '✅',
  rejected:            '🔴',
  rejected_technical:  '🔴',
  ghost:               '👻',
  withdrawn:           '⬜',
};

export function statusEmoji(s) {
  return STATUS_EMOJI[s] || '❓';
}