/**
 * Hardened Netlify Serverless Proxy for ElevenLabs Multilingual TTS (English & Hindi)
 * Keeps ELEVENLABS_API_KEY strictly server-side per 20-Point Security Architecture.
 */

const DEFAULT_VOICE_ID = '21m00Tcm4TlvDq8ikWAM';
const DEFAULT_MODEL_ID = 'eleven_multilingual_v2';
const MAX_TEXT_LENGTH = 500;

const EXACT_ALLOWED_ORIGINS = new Set([
  'https://khandeshwar51.netlify.app',
  'http://localhost:8888',
  'http://localhost:5173',
  'http://localhost:3000',
  'http://127.0.0.1:8888',
  'http://127.0.0.1:5173',
  'http://127.0.0.1:3000'
]);

const RATE_WINDOW_MS = 60 * 1000;
const RATE_MAX_REQUESTS = 10;
const ipBuckets = new Map();

function isAllowedOrigin(origin) {
  if (!origin) return false;
  if (EXACT_ALLOWED_ORIGINS.has(origin)) return true;
  if (/^https:\/\/[a-z0-9-]+\.ngrok-free\.dev$/i.test(origin)) return true;
  return false;
}

function buildHeaders(origin, contentType = 'application/json; charset=utf-8') {
  const allowedOrigin = isAllowedOrigin(origin)
    ? origin
    : 'https://khandeshwar51.netlify.app';
  return {
    'Access-Control-Allow-Origin': allowedOrigin,
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Vary': 'Origin',
    'Content-Type': contentType,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  };
}

function isRateLimited(clientIp) {
  const now = Date.now();
  const key = String(clientIp || 'unknown').slice(0, 64);
  const recent = (ipBuckets.get(key) || []).filter(ts => now - ts < RATE_WINDOW_MS);
  if (recent.length >= RATE_MAX_REQUESTS) {
    ipBuckets.set(key, recent);
    return true;
  }
  recent.push(now);
  ipBuckets.set(key, recent);
  if (ipBuckets.size > 500) {
    for (const [k, stamps] of ipBuckets.entries()) {
      if (!stamps.length || now - stamps[stamps.length - 1] >= RATE_WINDOW_MS) {
        ipBuckets.delete(k);
      }
    }
  }
  return false;
}

exports.handler = async function handler(event) {
  const headers = event && event.headers ? event.headers : {};
  const origin = headers.origin || headers.Origin || '';

  if (event.httpMethod === 'OPTIONS') {
    if (!isAllowedOrigin(origin)) {
      return { statusCode: 403, headers: buildHeaders(origin), body: JSON.stringify({ error: 'Origin not allowed' }) };
    }
    return { statusCode: 204, headers: buildHeaders(origin), body: '' };
  }

  if (event.httpMethod !== 'POST') {
    return { statusCode: 405, headers: buildHeaders(origin), body: JSON.stringify({ error: 'Method not allowed' }) };
  }

  if (origin && !isAllowedOrigin(origin)) {
    return { statusCode: 403, headers: buildHeaders(origin), body: JSON.stringify({ error: 'Origin not allowed' }) };
  }

  const clientIp = headers['x-nf-client-connection-ip'] || headers['x-forwarded-for'] || 'unknown';
  if (isRateLimited(clientIp)) {
    return { statusCode: 429, headers: buildHeaders(origin), body: JSON.stringify({ error: 'Rate limit exceeded' }) };
  }

  const apiKey = process.env.ELEVENLABS_API_KEY || process.env.API_KEY;
  if (!apiKey) {
    return { statusCode: 503, headers: buildHeaders(origin), body: JSON.stringify({ error: 'TTS service unconfigured' }) };
  }

  if (!event.body || event.body.length > 4000) {
    return { statusCode: 400, headers: buildHeaders(origin), body: JSON.stringify({ error: 'Invalid payload size' }) };
  }

  let parsed;
  try {
    parsed = JSON.parse(event.body);
  } catch (_) {
    return { statusCode: 400, headers: buildHeaders(origin), body: JSON.stringify({ error: 'Malformed JSON body' }) };
  }

  const text = typeof parsed.text === 'string' ? parsed.text.trim().slice(0, MAX_TEXT_LENGTH) : '';
  if (!text) {
    return { statusCode: 400, headers: buildHeaders(origin), body: JSON.stringify({ error: 'Text is required' }) };
  }

  const voiceId = (process.env.ELEVENLABS_VOICE_ID || DEFAULT_VOICE_ID).replace(/[^a-zA-Z0-9]/g, '') || DEFAULT_VOICE_ID;
  const endpoint = `https://api.elevenlabs.io/v1/text-to-speech/${voiceId}`;

  try {
    const upstream = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'xi-api-key': apiKey,
        'Content-Type': 'application/json',
        'Accept': 'audio/mpeg'
      },
      body: JSON.stringify({
        text,
        model_id: DEFAULT_MODEL_ID,
        voice_settings: {
          stability: 0.45,
          similarity_boost: 0.75
        }
      })
    });

    if (!upstream.ok) {
      return {
        statusCode: upstream.status === 429 ? 429 : 502,
        headers: buildHeaders(origin),
        body: JSON.stringify({ error: 'TTS upstream unavailable' })
      };
    }

    const audioBuffer = Buffer.from(await upstream.arrayBuffer());
    return {
      statusCode: 200,
      headers: buildHeaders(origin, 'audio/mpeg'),
      isBase64Encoded: true,
      body: audioBuffer.toString('base64')
    };
  } catch (_) {
    return {
      statusCode: 502,
      headers: buildHeaders(origin),
      body: JSON.stringify({ error: 'TTS upstream error' })
    };
  }
};
