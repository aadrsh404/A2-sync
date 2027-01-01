import express from 'express';
import http from 'http';
import { Server } from 'socket.io';
import cors from 'cors';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const DIST_DIR = path.join(ROOT_DIR, 'dist');
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');

const PORT = Number(process.env.PORT) || 3001;
const ROOM_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours after last empty activity
const MAX_MESSAGES = 200;
const MAX_ROOMS = 200;
const MAX_PARTICIPANTS_PER_ROOM = 12;
const MAX_QUEUE_SIZE = 50;
const MAX_QUERY_LEN = 160;
const ADMIN_SESSION_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const MAX_SECURITY_LOGS = 100;

// ---------------------------------------------------------------------------
// Security Helpers: Logging (Zero PII/Secrets), Origin Allowlist, Rate Limits
// ---------------------------------------------------------------------------
const securityLogs = [];

function getClientIp(reqOrSocket) {
  const headers = reqOrSocket?.headers || reqOrSocket?.handshake?.headers || {};
  const forwarded = String(headers['x-forwarded-for'] || '').split(',')[0].trim();
  return forwarded || reqOrSocket?.socket?.remoteAddress || reqOrSocket?.handshake?.address || 'unknown';
}

function maskIp(ip) {
  const s = String(ip || 'unknown');
  if (s.includes('.')) {
    const parts = s.split('.');
    return parts.length === 4 ? `${parts[0]}.${parts[1]}.x.x` : 'ipv4';
  }
  if (s.includes(':')) {
    return `${s.split(':').slice(0, 3).join(':')}:*`;
  }
  return 'unknown';
}

function logSecurityEvent(event, { ip = 'unknown', detail = '', severity = 'warn' } = {}) {
  const entry = {
    id: makeId('sec'),
    event: String(event).slice(0, 60),
    severity,
    ip: maskIp(ip),
    detail: String(detail || '').slice(0, 120),
    timestamp: Date.now(),
  };
  securityLogs.unshift(entry);
  if (securityLogs.length > MAX_SECURITY_LOGS) securityLogs.length = MAX_SECURITY_LOGS;
  if (severity === 'warn' || severity === 'high') {
    console.warn(`[SECURITY] ${entry.event} | ip=${entry.ip} | ${entry.detail}`);
  }
}

const ALLOWED_ORIGINS = new Set(
  [
    'https://a2sync.onrender.com',
    'http://localhost:3001',
    'http://localhost:5173',
    'http://127.0.0.1:3001',
    'http://127.0.0.1:5173',
    ...String(process.env.ALLOWED_ORIGINS || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  ]
);

function isOriginAllowed(origin) {
  if (!origin) return true; // Same-origin navigations, curl, server-to-server health checks
  try {
    const u = new URL(origin);
    if (ALLOWED_ORIGINS.has(u.origin)) return true;
    // Allow Render preview domains if needed
    if (process.env.RENDER_EXTERNAL_URL && u.origin === new URL(process.env.RENDER_EXTERNAL_URL).origin) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

function createRateLimiter({ windowMs, max, keyFn, onLimit }) {
  const hits = new Map();
  // Periodic pruning so memory stays bounded
  setInterval(() => {
    const now = Date.now();
    for (const [k, rec] of hits.entries()) {
      if (now > rec.resetAt) hits.delete(k);
    }
  }, Math.max(30000, windowMs)).unref();

  return (req, res, next) => {
    const key = keyFn ? keyFn(req) : getClientIp(req);
    const now = Date.now();
    let rec = hits.get(key);
    if (!rec || now > rec.resetAt) {
      rec = { count: 0, resetAt: now + windowMs };
      hits.set(key, rec);
    }
    rec.count += 1;
    if (rec.count > max) {
      const retryAfterSec = Math.max(1, Math.ceil((rec.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      onLimit?.(req, key);
      return res.status(429).json({ ok: false, error: 'Too many requests. Please slow down.' });
    }
    next();
  };
}

function checkSocketRate(bucketMap, key, windowMs, max) {
  const now = Date.now();
  let rec = bucketMap.get(key);
  if (!rec || now > rec.resetAt) {
    rec = { count: 0, resetAt: now + windowMs };
    bucketMap.set(key, rec);
  }
  rec.count += 1;
  return rec.count <= max;
}

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);

// Comprehensive Security HTTP Headers & Content Security Policy
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(self), geolocation=(), payment=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
  if (req.secure || req.headers['x-forwarded-proto'] === 'https') {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  // Tailored CSP allowing YouTube nocookie player, LRCLIB/backend APIs, Google Fonts, HLS.js CDN & HTTPS movie streams
  res.setHeader(
    'Content-Security-Policy',
    [
      "default-src 'self'",
      "script-src 'self' https://www.youtube.com https://s.ytimg.com https://cdn.jsdelivr.net",
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
      "font-src 'self' https://fonts.gstatic.com data:",
      "img-src 'self' data: blob: https:",
      "media-src 'self' blob: https: http:",
      "frame-src 'self' https://www.youtube-nocookie.com https://www.youtube.com https://drive.google.com https://player.vimeo.com https:",
      "connect-src 'self' ws: wss: https:",
      "object-src 'none'",
      "base-uri 'self'",
      "frame-ancestors 'none'",
      "form-action 'self'",
    ].join('; ')
  );
  next();
});

app.use(
  cors({
    origin(origin, cb) {
      if (isOriginAllowed(origin)) return cb(null, true);
      return cb(null, false);
    },
    methods: ['GET', 'POST', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
  })
);

app.use(express.json({ limit: '16kb' }));
app.use((err, _req, res, next) => {
  if (err && err.type === 'entity.parse.failed') {
    return res.status(400).json({ ok: false, error: 'Invalid JSON payload' });
  }
  if (err && err.type === 'entity.too.large') {
    return res.status(413).json({ ok: false, error: 'Payload too large' });
  }
  next(err);
});

const apiLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  max: 120,
  onLimit: (req) => logSecurityEvent('api_rate_limit', { ip: getClientIp(req), detail: req.path }),
});
const searchLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  max: 45,
  onLimit: (req) => logSecurityEvent('search_rate_limit', { ip: getClientIp(req), detail: req.path }),
});
app.use('/api/', apiLimiter);

// Always serve public assets like logo.png and manifest.json even before build
if (fs.existsSync(PUBLIC_DIR)) {
  app.use(express.static(PUBLIC_DIR));
}

const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin(origin, cb) {
      if (isOriginAllowed(origin)) return cb(null, true);
      return cb(new Error('Origin not allowed'), false);
    },
    methods: ['GET', 'POST'],
  },
  maxHttpBufferSize: 32 * 1024, // 32KB max Socket.io payload
  pingInterval: 25000, // Resilient heartbeat for movie streaming & mobile tabs
  pingTimeout: 60000,  // Prevent false disconnect/rejoin loops on brief network stalls
  perMessageDeflate: false, // Lower CPU & latency for tiny sync packets
});

// Lightweight TTL cache for ultra-fast repeated YouTube search / autocomplete
const searchCache = new Map();
const suggestCache = new Map();
const SEARCH_CACHE_TTL_MS = 5 * 60 * 1000;

function getCached(map, key) {
  const entry = map.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    map.delete(key);
    return null;
  }
  return entry.value;
}

function setCached(map, key, value, maxEntries = 150) {
  if (map.size >= maxEntries) {
    const oldestKey = map.keys().next().value;
    map.delete(oldestKey);
  }
  map.set(key, { value, expiresAt: Date.now() + SEARCH_CACHE_TTL_MS });
}

// ---------------------------------------------------------------------------
// Room Store & Helpers
// ---------------------------------------------------------------------------
const rooms = new Map();
const MAX_ACTIVITY = 150;
const adminStats = {
  startedAt: Date.now(),
  totalRoomsCreated: 0,
  totalJoins: 0,
  totalSongsPlayed: 0,
  recentActivity: [],
};

function detectDevice(userAgent = '') {
  const ua = String(userAgent || '');
  if (/iPhone/i.test(ua)) return 'iPhone';
  if (/iPad/i.test(ua)) return 'iPad';
  if (/Android/i.test(ua)) return 'Android';
  if (/Macintosh|Mac OS/i.test(ua)) return 'Mac';
  if (/Windows/i.test(ua)) return 'Windows';
  if (/Linux/i.test(ua)) return 'Linux';
  return 'Web';
}

function logActivity({ type, roomId, name, detail = '', device = 'Web' }) {
  adminStats.recentActivity.unshift({
    id: makeId('act'),
    type,
    roomId,
    name: sanitizeName(name),
    detail: String(detail || '').slice(0, 120),
    device,
    timestamp: Date.now(),
  });
  if (adminStats.recentActivity.length > MAX_ACTIVITY) {
    adminStats.recentActivity.length = MAX_ACTIVITY;
  }
}

const CURATED_FALLBACK_TRACKS = [
  {
    videoId: '4xDzrJKXOOY',
    title: 'synthwave radio — beats to chill/game to',
    author: 'Lofi Girl',
    duration: 'Live',
    thumbnail: 'https://i.ytimg.com/vi/4xDzrJKXOOY/hqdefault.jpg',
  },
  {
    videoId: 'jfKfPfyJRdk',
    title: 'lofi hip hop radio — beats to relax/study to',
    author: 'Lofi Girl',
    duration: 'Live',
    thumbnail: 'https://i.ytimg.com/vi/jfKfPfyJRdk/hqdefault.jpg',
  },
  {
    videoId: 'rUxyKA_-grg',
    title: 'lofi hip hop radio — beats to sleep/chill to',
    author: 'Lofi Girl',
    duration: 'Live',
    thumbnail: 'https://i.ytimg.com/vi/rUxyKA_-grg/hqdefault.jpg',
  },
  {
    videoId: '2Vv-BfVoq4g',
    title: 'Ed Sheeran - Perfect (Official Music Video)',
    author: 'Ed Sheeran',
    duration: '4:40',
    thumbnail: 'https://i.ytimg.com/vi/2Vv-BfVoq4g/hqdefault.jpg',
  },
  {
    videoId: '450p7goxZqg',
    title: 'John Legend - All of Me (Official Video)',
    author: 'John Legend',
    duration: '5:08',
    thumbnail: 'https://i.ytimg.com/vi/450p7goxZqg/hqdefault.jpg',
  },
  {
    videoId: 'Umqb9KENgmk',
    title: 'Arijit Singh - Tum Hi Ho (Aashiqui 2)',
    author: 'T-Series',
    duration: '4:28',
    thumbnail: 'https://i.ytimg.com/vi/Umqb9KENgmk/hqdefault.jpg',
  },
];

function generateRoomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = 'A2';
  for (let i = 0; i < 4; i++) {
    code += chars[Math.floor(Math.random() * chars.length)];
  }
  return rooms.has(code) ? generateRoomCode() : code;
}

function normalizeRoomCode(raw) {
  return String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 12);
}

function sanitizeName(raw) {
  const clean = String(raw || '').trim().slice(0, 24);
  return clean || 'Guest';
}

function makeId(prefix = 'id') {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function getOrCreateRoom(roomId) {
  const code = normalizeRoomCode(roomId) || generateRoomCode();
  let room = rooms.get(code);
  if (!room) {
    room = {
      id: code,
      createdAt: Date.now(),
      lastActiveAt: Date.now(),
      emptyAt: null,
      participants: new Map(),
      playback: {
        sourceType: 'youtube',
        videoId: null,
        mediaUrl: '',
        title: '',
        author: '',
        thumbnail: '',
        duration: '',
        isPlaying: false,
        currentTime: 0,
        updatedAt: Date.now(),
        updatedBy: 'System',
      },
      queue: [],
      history: [],
      titleHistory: [],
      voicePeers: new Map(),
      pendingLeaves: new Map(),
      hostControlEnabled: false,
      hostId: null,
      hostName: '',
      radioMode: true,
      crossfadeSec: 6,
      prefetchedNext: null,
      sleepEndsAt: null,
      messages: [
        {
          id: makeId('sys'),
          type: 'system',
          sender: 'A2Sync',
          text: `Room ${code} created. ✨`,
          timestamp: Date.now(),
        },
      ],
    };
    rooms.set(code, room);
  }
  room.lastActiveAt = Date.now();
  room.emptyAt = null;
  return room;
}

function getEffectivePlayback(playback) {
  const now = Date.now();
  const elapsed = playback.isPlaying && playback.videoId ? Math.max(0, (now - playback.updatedAt) / 1000) : 0;
  return {
    ...playback,
    currentTime: Math.max(0, Number(playback.currentTime || 0) + elapsed),
    serverTime: now,
  };
}

function serializeParticipants(room) {
  return Array.from(room.participants.values()).map((p) => ({
    id: p.id,
    name: p.name,
    joinedAt: p.joinedAt,
    isTyping: Boolean(p.isTyping),
  }));
}

function serializeRoom(room) {
  return {
    id: room.id,
    createdAt: room.createdAt,
    participants: serializeParticipants(room),
    playback: getEffectivePlayback(room.playback),
    queue: room.queue,
    radioMode: Boolean(room.radioMode),
    crossfadeSec: typeof room.crossfadeSec === 'number' ? room.crossfadeSec : 6,
    sleepEndsAt: room.sleepEndsAt || null,
    hostControlEnabled: Boolean(room.hostControlEnabled),
    hostId: room.hostId || null,
    hostName: room.hostName || '',
    messages: room.messages,
    serverTime: Date.now(),
  };
}

function pushSystemMessage(room, text) {
  const msg = {
    id: makeId('sys'),
    type: 'system',
    sender: 'A2Sync',
    text,
    timestamp: Date.now(),
  };
  room.messages.push(msg);
  if (room.messages.length > MAX_MESSAGES) {
    room.messages.splice(0, room.messages.length - MAX_MESSAGES);
  }
  io.to(room.id).emit('chat:message', msg);
  return msg;
}

function isSafeHttpUrl(raw) {
  try {
    const u = new URL(String(raw || '').trim());
    return u.protocol === 'https:' || u.protocol === 'http:';
  } catch {
    return false;
  }
}

function normalizeTrack(input) {
  if (!input || !input.videoId) return null;
  const sourceType = ['youtube', 'video', 'hls', 'embed'].includes(input.sourceType)
    ? input.sourceType
    : 'youtube';
  const videoId = String(input.videoId).trim().slice(0, 64);
  if (!/^[a-zA-Z0-9_-]{4,64}$/.test(videoId)) return null;

  let mediaUrl = '';
  if (sourceType !== 'youtube') {
    if (!isSafeHttpUrl(input.mediaUrl)) return null;
    mediaUrl = String(input.mediaUrl).trim().slice(0, 1200);
  }

  return {
    sourceType,
    videoId,
    mediaUrl,
    title: String(input.title || (sourceType === 'youtube' ? 'YouTube Video' : 'Movie')).trim().slice(0, 140),
    author: String(input.author || (sourceType === 'youtube' ? 'YouTube' : 'Movie Night')).trim().slice(0, 80),
    thumbnail:
      String(input.thumbnail || '').trim() ||
      (sourceType === 'youtube' ? `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg` : '/logo.png'),
    duration: String(input.duration || '').trim().slice(0, 20),
  };
}

function extractYouTubeId(input) {
  const text = String(input || '').trim();
  if (!text) return null;
  if (/^[a-zA-Z0-9_-]{11}$/.test(text)) return text;
  try {
    const url = new URL(text.startsWith('http') ? text : `https://${text}`);
    const host = url.hostname.replace(/^www\./, '');
    if (host === 'youtu.be') {
      const id = url.pathname.split('/').filter(Boolean)[0];
      return id && /^[a-zA-Z0-9_-]{11}$/.test(id) ? id : null;
    }
    if (host.includes('youtube.com') || host.includes('youtube-nocookie.com')) {
      const v = url.searchParams.get('v');
      if (v && /^[a-zA-Z0-9_-]{11}$/.test(v)) return v;
      const parts = url.pathname.split('/').filter(Boolean);
      const markerIdx = parts.findIndex((p) => ['embed', 'shorts', 'live', 'v'].includes(p));
      if (markerIdx !== -1 && parts[markerIdx + 1] && /^[a-zA-Z0-9_-]{11}$/.test(parts[markerIdx + 1])) {
        return parts[markerIdx + 1];
      }
    }
  } catch {
    // not a valid URL
  }
  return null;
}

async function fetchYouTubeOEmbed(videoId) {
  const targetUrl = `https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v=${encodeURIComponent(
    videoId
  )}&format=json`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch(targetUrl, { signal: controller.signal });
    if (!res.ok) throw new Error(`oEmbed status ${res.status}`);
    const data = await res.json();
    return {
      videoId,
      title: data.title || 'YouTube Video',
      author: data.author_name || 'YouTube',
      duration: '',
      thumbnail: data.thumbnail_url || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
    };
  } finally {
    clearTimeout(timer);
  }
}

function parseYtInitialData(html) {
  const patterns = [
    /var ytInitialData = (\{.+?\});<\/script>/s,
    /window\["ytInitialData"\] = (\{.+?\});<\/script>/s,
    /ytInitialData\s*=\s*(\{.+?\});/s,
  ];
  let rawJson = null;
  for (const regex of patterns) {
    const match = html.match(regex);
    if (match && match[1]) {
      rawJson = match[1];
      break;
    }
  }
  if (!rawJson) return [];

  let data;
  try {
    data = JSON.parse(rawJson);
  } catch {
    return [];
  }

  const sections =
    data?.contents?.twoColumnSearchResultsRenderer?.primaryContents?.sectionListRenderer?.contents || [];
  const results = [];
  const seen = new Set();

  for (const section of sections) {
    const items = section?.itemSectionRenderer?.contents || [];
    for (const item of items) {
      const vr = item?.videoRenderer;
      if (!vr || !vr.videoId || seen.has(vr.videoId)) continue;
      seen.add(vr.videoId);

      const title =
        vr.title?.runs?.map((r) => r.text).join('') ||
        vr.title?.simpleText ||
        'YouTube Video';
      const author =
        vr.ownerText?.runs?.map((r) => r.text).join('') ||
        vr.longBylineText?.runs?.map((r) => r.text).join('') ||
        vr.shortBylineText?.runs?.map((r) => r.text).join('') ||
        'YouTube';
      const duration =
        vr.lengthText?.simpleText ||
        vr.lengthText?.accessibility?.accessibilityData?.label ||
        (vr.badges?.some((b) =>
          String(b?.metadataBadgeRenderer?.label || '').toUpperCase().includes('LIVE')
        )
          ? 'Live'
          : '');
      const thumbs = vr.thumbnail?.thumbnails || [];
      const thumbnail =
        thumbs[thumbs.length - 1]?.url || `https://i.ytimg.com/vi/${vr.videoId}/hqdefault.jpg`;

      results.push({
        videoId: vr.videoId,
        title,
        author,
        duration,
        thumbnail,
      });

      if (results.length >= 12) return results;
    }
  }
  return results;
}

async function searchYouTubeInnertube(query) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 7000);
  try {
    const res = await fetch('https://www.youtube.com/youtubei/v1/search?prettyPrint=false', {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        'Accept-Language': 'en-US,en;q=0.9',
      },
      body: JSON.stringify({
        context: {
          client: {
            clientName: 'WEB',
            clientVersion: '2.20240701.01.00',
            hl: 'en',
            gl: 'IN',
          },
        },
        query,
        params: 'EgIQAQ%3D%3D', // Filter: Videos only (clean music/watch party results)
      }),
    });
    if (!res.ok) return [];
    const data = await res.json();
    const sections =
      data?.contents?.twoColumnSearchResultsRenderer?.primaryContents?.sectionListRenderer
        ?.contents || [];
    const results = [];
    const seen = new Set();

    for (const section of sections) {
      const items = section?.itemSectionRenderer?.contents || [];
      for (const item of items) {
        const vr = item?.videoRenderer;
        if (!vr || !vr.videoId || seen.has(vr.videoId)) continue;
        seen.add(vr.videoId);

        const title =
          vr.title?.runs?.map((r) => r.text).join('') ||
          vr.title?.simpleText ||
          'YouTube Video';
        const author =
          vr.ownerText?.runs?.map((r) => r.text).join('') ||
          vr.longBylineText?.runs?.map((r) => r.text).join('') ||
          'YouTube';
        const duration =
          vr.lengthText?.simpleText ||
          (vr.badges?.some((b) =>
            String(b?.metadataBadgeRenderer?.label || '').toUpperCase().includes('LIVE')
          )
            ? 'Live'
            : '');
        const thumbs = vr.thumbnail?.thumbnails || [];
        const thumbnail =
          thumbs[thumbs.length - 1]?.url || `https://i.ytimg.com/vi/${vr.videoId}/hqdefault.jpg`;

        results.push({
          videoId: vr.videoId,
          title,
          author,
          duration,
          thumbnail,
        });

        if (results.length >= 12) return results;
      }
    }
    return results;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchYouTubeSuggestions(query) {
  const q = String(query || '').trim();
  if (!q) return [];
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3500);
  try {
    const url = `https://suggestqueries-clients6.youtube.com/complete/search?client=youtube&ds=yt&hl=en&q=${encodeURIComponent(
      q
    )}`;
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) return [];
    const text = await res.text();
    const match = text.match(/window\.google\.ac\.h\((.+)\)\s*$/);
    if (!match) return [];
    const parsed = JSON.parse(match[1]);
    const list = Array.isArray(parsed?.[1]) ? parsed[1] : [];
    return list
      .map((entry) => (Array.isArray(entry) ? String(entry[0] || '') : ''))
      .filter(Boolean)
      .slice(0, 6);
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

async function searchYouTube(query) {
  const q = String(query || '').trim();
  if (!q) {
    return { source: 'curated', items: CURATED_FALLBACK_TRACKS };
  }

  // 1) Direct URL or 11-char video ID
  const directId = extractYouTubeId(q);
  if (directId) {
    try {
      const meta = await fetchYouTubeOEmbed(directId);
      return { source: 'oembed', items: [meta] };
    } catch {
      return {
        source: 'id',
        items: [
          {
            videoId: directId,
            title: `YouTube Video (${directId})`,
            author: 'Direct Link',
            duration: '',
            thumbnail: `https://i.ytimg.com/vi/${directId}/hqdefault.jpg`,
          },
        ],
      };
    }
  }

  // 2) Optional official YouTube Data API v3 key
  const apiKey = process.env.YOUTUBE_API_KEY;
  if (apiKey) {
    try {
      const url = `https://www.googleapis.com/youtube/v3/search?part=snippet&type=video&maxResults=12&q=${encodeURIComponent(
        q
      )}&key=${encodeURIComponent(apiKey)}`;
      const res = await fetch(url);
      if (res.ok) {
        const json = await res.json();
        const items = (json.items || [])
          .filter((it) => it?.id?.videoId)
          .map((it) => ({
            videoId: it.id.videoId,
            title: it.snippet?.title || 'YouTube Video',
            author: it.snippet?.channelTitle || 'YouTube',
            duration: '',
            thumbnail:
              it.snippet?.thumbnails?.high?.url ||
              it.snippet?.thumbnails?.medium?.url ||
              `https://i.ytimg.com/vi/${it.id.videoId}/hqdefault.jpg`,
          }));
        if (items.length > 0) return { source: 'api', items };
      }
    } catch (err) {
      console.warn('YouTube Data API search failed, falling back:', err.message);
    }
  }

  // 3) Keyless YouTube Innertube JSON Search (fast & reliable)
  try {
    const items = await searchYouTubeInnertube(q);
    if (items.length > 0) {
      return { source: 'youtube', items };
    }
  } catch (err) {
    console.warn('YouTube Innertube search unavailable:', err.message);
  }

  // 4) Secondary desktop HTML ytInitialData fallback
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 7000);
    const searchUrl = `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}&hl=en`;
    const res = await fetch(searchUrl, {
      signal: controller.signal,
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        'Accept-Language': 'en-US,en;q=0.9',
      },
    });
    clearTimeout(timer);
    if (res.ok) {
      const html = await res.text();
      const items = parseYtInitialData(html);
      if (items.length > 0) {
        return { source: 'youtube', items };
      }
    }
  } catch (err) {
    console.warn('YouTube desktop fallback unavailable:', err.message);
  }

  // 5) Curated fallback filtered by query
  const lower = q.toLowerCase();
  const filtered = CURATED_FALLBACK_TRACKS.filter(
    (t) => t.title.toLowerCase().includes(lower) || t.author.toLowerCase().includes(lower)
  );
  return {
    source: 'curated',
    items: filtered.length > 0 ? filtered : CURATED_FALLBACK_TRACKS,
    note: 'Live YouTube search is temporarily unavailable; paste any YouTube link or pick a starter vibe below.',
  };
}

function cleanSongQuery(rawTitle, rawAuthor = '') {
  let title = String(rawTitle || '')
    .replace(/\[[^\]]*\]|\([^)]*\)/g, ' ')
    .replace(/\|.*$/, ' ')
    .replace(
      /\b(official|music|video|audio|lyrical|lyrics|full song|4k|hd|uhd|mv|ft\.?|feat\.?|prod\.?|remix|status|whatsapp|slowed|reverb)\b/gi,
      ' '
    )
    .replace(/[^\p{L}\p{N}\s'-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const author = String(rawAuthor || '')
    .replace(/\b(official|vevo|music|topic|channel|records|t-series|sony|zee)\b/gi, ' ')
    .replace(/[^\p{L}\p{N}\s'-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!title) title = String(rawTitle || '').slice(0, 60).trim();
  return { title, author };
}

function parseLrc(lrcText) {
  if (!lrcText) return [];
  const lines = [];
  for (const rawLine of String(lrcText).split('\n')) {
    const match = rawLine.match(/^\[(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?\]\s*(.*)$/);
    if (!match) continue;
    const mins = Number(match[1]);
    const secs = Number(match[2]);
    const msRaw = match[3] || '0';
    const ms = Number(msRaw.padEnd(3, '0').slice(0, 3));
    const text = match[4].trim();
    if (!text) continue;
    lines.push({
      time: mins * 60 + secs + ms / 1000,
      text,
    });
  }
  return lines.sort((a, b) => a.time - b.time);
}

const VARIANT_KEYWORDS = ['remix', 'slowed', 'reverb', 'lofi', 'lo-fi', 'cover', 'karaoke', 'instrumental', 'acoustic', 'unplugged', 'reprise', 'mashup', 'live', 'dj', 'sped up'];
const STOP_WORDS = new Set(['the', 'and', 'for', 'with', 'from', 'song', 'new', 'full', 'hindi', 'punjabi', 'english', 'bollywood', 'latest', 'best', 'top', 'hits', 'love', 'sad', 'romantic', 'version', 'part', 'feat', 'ft']);

function tokenizeMeaningful(str) {
  return String(str || '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 2 && !STOP_WORDS.has(w));
}

function titlesMatchStrictly(rawQueryTitle, candTrackName) {
  const qNorm = String(rawQueryTitle || '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const cNorm = String(candTrackName || '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!qNorm || !cNorm) return false;
  if (qNorm === cNorm) return true;
  if (cNorm.length >= 4 && qNorm.includes(cNorm)) return true;
  if (qNorm.length >= 4 && cNorm.includes(qNorm)) return true;

  const qTokens = tokenizeMeaningful(qNorm);
  const cTokens = new Set(tokenizeMeaningful(cNorm));
  if (qTokens.length === 0 || cTokens.size === 0) return false;

  const overlap = qTokens.filter((t) => cTokens.has(t)).length;
  const ratio = overlap / Math.min(qTokens.length, cTokens.size);
  // Require meaningful overlap so unrelated songs sharing one generic word are rejected
  if (Math.min(qTokens.length, cTokens.size) === 1) {
    return overlap === 1 && cTokens.size <= 3;
  }
  return overlap >= 2 && ratio >= 0.6;
}

function scoreLrclibCandidate(item, cleanTitle, cleanAuthor, rawTitleLower, targetDuration) {
  if (!item) return -9999;
  const hasSynced = Boolean(item.syncedLyrics && item.syncedLyrics.trim().length > 20);
  const hasPlain = Boolean(item.plainLyrics && item.plainLyrics.trim().length > 20);
  if (!hasSynced && !hasPlain) return -9999;

  // Hard reject if track title does not genuinely match the playing video
  if (!titlesMatchStrictly(cleanTitle, item.trackName)) {
    return -9999;
  }

  // Hard reject huge duration mismatches (wrong version/edit/completely different track)
  const itemDur = Number(item.duration || 0);
  if (Number.isFinite(targetDuration) && targetDuration > 15 && itemDur > 15) {
    if (Math.abs(itemDur - targetDuration) > 18) {
      return -9999;
    }
  }

  let score = hasSynced ? 200 : 20;
  const tName = String(item.trackName || '').toLowerCase().trim();
  const aName = String(item.artistName || '').toLowerCase().trim();
  const ct = String(cleanTitle || '').toLowerCase().trim();
  const ca = String(cleanAuthor || '').toLowerCase().trim();

  // Exact/partial title similarity
  if (ct && tName === ct) score += 90;
  else if (ct && (tName.includes(ct) || ct.includes(tName))) score += 50;

  // Artist match
  if (ca && (aName.includes(ca) || ca.includes(aName))) score += 35;

  // Penalize mismatched variants (e.g., matching a Slowed/Remix when playing original!)
  for (const kw of VARIANT_KEYWORDS) {
    const queryHas = rawTitleLower.includes(kw);
    const candHas = tName.includes(kw) || aName.includes(kw);
    if (!queryHas && candHas) score -= 75;
    if (queryHas && candHas) score += 25;
  }

  // Duration closeness is HUGE for Apple-Music-exact sync!
  if (Number.isFinite(targetDuration) && targetDuration > 15 && itemDur > 15) {
    const diff = Math.abs(itemDur - targetDuration);
    if (diff <= 1.5) score += 160;
    else if (diff <= 3.5) score += 110;
    else if (diff <= 6) score += 60;
    else if (diff <= 12) score += 10;
    else score -= Math.min(180, diff * 4);
  }

  return score;
}

async function fetchLyricsFromLrclib(rawTitle, rawAuthor, targetDuration = 0) {
  const { title, author } = cleanSongQuery(rawTitle, rawAuthor);
  const rawTitleLower = String(rawTitle || '').toLowerCase();
  const parts = String(title).split(/\s*-\s*/).map((s) => s.trim()).filter(Boolean);
  const candidates = [];

  if (parts.length >= 2) {
    candidates.push(`${parts[1]} ${parts[0]}`);
    candidates.push(parts[1]);
    candidates.push(parts[0]);
  }
  if (title) {
    candidates.push(title);
    if (author && author.length < 28 && !title.toLowerCase().includes(author.toLowerCase())) {
      candidates.push(`${title} ${author}`);
    }
  }

  const allMatches = [];
  const seenIds = new Set();
  const seenQueries = new Set();

  for (const q of candidates) {
    const cleanQ = q.trim();
    if (!cleanQ || cleanQ.length < 2 || seenQueries.has(cleanQ.toLowerCase())) continue;
    seenQueries.add(cleanQ.toLowerCase());

    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      const res = await fetch(`https://lrclib.net/api/search?q=${encodeURIComponent(cleanQ)}`, {
        signal: controller.signal,
        headers: { 'User-Agent': 'A2Sync/1.0 (https://a2sync.onrender.com)' },
      });
      clearTimeout(timer);
      if (!res.ok) continue;
      const list = await res.json();
      if (!Array.isArray(list)) continue;

      for (const item of list) {
        const key = item.id || `${item.trackName}|${item.artistName}|${item.duration}`;
        if (seenIds.has(key)) continue;
        seenIds.add(key);
        allMatches.push(item);
      }
      // Stop early if we already found an exact synced duration match!
      if (targetDuration > 15) {
        const exact = allMatches.find(
          (m) => m.syncedLyrics && Math.abs(Number(m.duration || 0) - targetDuration) <= 1.5
        );
        if (exact) break;
      } else if (allMatches.some((m) => m.syncedLyrics)) {
        break;
      }
    } catch {
      // Try next candidate
    }
  }

  if (allMatches.length === 0) {
    return { found: false, lines: [], plainLyrics: '', synced: false, durationDiff: null };
  }

  const scored = allMatches
    .map((item) => ({
      item,
      score: scoreLrclibCandidate(item, title, author, rawTitleLower, targetDuration),
    }))
    .filter((x) => x.score >= 50)
    .sort((a, b) => b.score - a.score);

  if (scored.length === 0) {
    return { found: false, lines: [], plainLyrics: '', synced: false, durationDiff: null };
  }

  const best = scored[0].item;
  const parsedLines = parseLrc(best.syncedLyrics);
  const durationDiff =
    targetDuration > 15 && Number(best.duration) > 15
      ? Number((targetDuration - Number(best.duration)).toFixed(1))
      : null;

  return {
    found: Boolean(parsedLines.length > 0 || best.plainLyrics),
    trackName: best.trackName || title,
    artistName: best.artistName || author,
    synced: parsedLines.length > 0,
    lines: parsedLines,
    plainLyrics: best.plainLyrics || '',
    trackDuration: Number(best.duration || 0),
    durationDiff,
  };
}

const SONG_JUNK_WORDS_RE =
  /\b(official|video|audio|lyrical|lyrics|full|song|music|hd|4k|1080p|8k|mv|visualizer|teaser|trailer|promo|from|feat|ft|prod|by|new|latest|hit|hits|best|trending|romantic|love|sad|hindi|bollywood|punjabi|indian|movie|film|ost|original|soundtrack|motion|picture|version|ver|reprised|reprise|female|male|duet|slowed|reverb|sped|speed|up|nightcore|lofi|lo-fi|acoustic|unplugged|live|concert|session|studio|cover|karaoke|instrumental|remix|dj|club|mashup|edit|8d|bass|boosted|status|whatsapp|ringtone|shorts|t-series|sony|zee|yrf|saregama|tips|universal|warner)\b/gi;

const ALT_VERSION_RE =
  /\b(slowed|reverb|sped up|speed up|nightcore|8d|bass boosted|karaoke|instrumental|ringtone|whatsapp status|shorts|cover|teaser|trailer|reaction|review|mashup|jukebox|1 hour|2 hour|nonstop|non-stop|full album|playlist|compilation|dialogue|promo)\b/i;

const GENERIC_LABEL_RE =
  /t-series|sony music|zee music|yrf|saregama|tips official|universal music|warner music|desi music|youtube|vevo|speed records|eros now|shemaroo/i;

const KNOWN_ARTIST_SEG_RE =
  /^(arijit singh|darshan raval|jubin nautiyal|atif aslam|shreya ghoshal|sonu nigam|arman malik|armaan malik|vishal mishra|anuv jain|prateek kuhad|pritam|neha kakkar|tony kakkar|badshah|honey singh|kk|mohit chauhan|rahat fateh ali khan|nusrat fateh ali khan|b praak|jaani|ap dhillon|diljit dosanjh|karan aujla|shubh|sachin jigar|mithoon|shankar ehsaan loy|a r rahman|ar rahman|ed sheeran|the weeknd|coldplay|billie eilish|taylor swift|john legend|justin bieber|dua lipa|bruno mars|cigarettes after sex|lofi girl|palak muchhal|tulsi kumar|sunidhi chauhan|asees kaur|stebin ben|sachet tandon|parampara tandon|amit trivedi|vishal dadlani|shekhar ravjiani|salim sulaiman|himesh reshammiya|udit narayan|kumar sanu|alka yagnik|kishore kumar|lata mangeshkar|shaan|kailash kher|papon|benny dayal|shilpa rao|jonita gandhi|jasleen royal|king|mc stan|divine|sidhu moose wala|ammy virk|harrdy sandhu|guru randhawa|dhvani bhanushali|tanishk bagchi|rochak kohli|ajeet|amaal mallik)$/i;

function normalizeSongPhrase(raw = '') {
  return String(raw || '')
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\{[^}]*\}/g, ' ')
    .replace(SONG_JUNK_WORDS_RE, ' ')
    .replace(/[^a-z0-9\s]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractSongSegments(rawTitle = '', rawAuthor = '') {
  const authorClean = String(rawAuthor || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const base = String(rawTitle || '')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\[[^\]]*\]/g, ' ');
  const parts = base
    .split(/\s*(?:\||—|–|-|:|\/)\s*/)
    .map((p) => normalizeSongPhrase(p))
    .filter((p) => p.length >= 3);

  const segments = [];
  for (const p of parts) {
    // Skip pure label / artist-name segments so same-artist different songs are kept!
    if (GENERIC_LABEL_RE.test(p)) continue;
    if (KNOWN_ARTIST_SEG_RE.test(p)) continue;
    if (authorClean && !GENERIC_LABEL_RE.test(authorClean) && p === authorClean) continue;
    segments.push(p);
  }
  if (segments.length === 0) {
    const whole = normalizeSongPhrase(rawTitle);
    if (whole.length >= 3) segments.push(whole);
  }
  return segments;
}

function isSameSongVersion(candidateTitle, candidateAuthor, blockedEntries = []) {
  const candWhole = normalizeSongPhrase(candidateTitle);
  const candSegs = extractSongSegments(candidateTitle, candidateAuthor);
  const candAll = new Set([candWhole, ...candSegs].filter(Boolean));
  const candTokens = new Set(candWhole.split(' ').filter((w) => w.length >= 2));

  for (const entry of blockedEntries) {
    const bTitle = typeof entry === 'string' ? entry : entry?.title || '';
    const bAuthor = typeof entry === 'string' ? '' : entry?.author || '';
    if (!bTitle) continue;

    const bSegs = extractSongSegments(bTitle, bAuthor);
    const primary = bSegs[0] || '';

    // 1) Exact PRIMARY song-name phrase check (never match artist/movie secondary segments!)
    const seg = primary;
    if (seg && seg.length >= 4) {
      const segWords = seg.split(' ').filter(Boolean);
      if (segWords.length === 1) {
        if (seg.length >= 5) {
          const re = new RegExp(`\\b${seg}\\b`, 'i');
          if (re.test(candWhole)) return true;
        }
      } else {
        const phraseRe = new RegExp(`\\b${seg.replace(/\s+/g, '\\s+')}\\b`, 'i');
        if (phraseRe.test(candWhole)) return true;
        for (const cs of candAll) {
          if (cs === seg) return true;
        }
      }
    }

    // 2) Reverse check: candidate's primary song title inside blocked title
    if (candSegs[0] && candSegs[0].length >= 4) {
      const cWords = candSegs[0].split(' ').filter(Boolean);
      const bWhole = normalizeSongPhrase(bTitle);
      if (cWords.length >= 2) {
        const revRe = new RegExp(`\\b${candSegs[0].replace(/\s+/g, '\\s+')}\\b`, 'i');
        if (revRe.test(bWhole)) return true;
      }
    }

    // 3) High word-overlap safeguard for reordered titles
    if (primary) {
      const pWords = primary.split(' ').filter((w) => w.length >= 2);
      if (pWords.length >= 2) {
        const overlap = pWords.filter((w) => candTokens.has(w)).length;
        if (overlap / pWords.length >= 0.8) return true;
      }
    }
  }
  return false;
}

function parseDurationToSeconds(dur = '') {
  const parts = String(dur || '').trim().split(':').map((n) => Number(n));
  if (parts.length < 2 || parts.some((n) => !Number.isFinite(n))) return 0;
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return parts[0] * 60 + parts[1];
}

function recordHistory(room, videoId, title = '', author = '') {
  if (!videoId) return;
  room.history = [videoId, ...(room.history || []).filter((id) => id !== videoId)].slice(0, 30);
  if (title) {
    const key = normalizeSongPhrase(title);
    const prev = Array.isArray(room.titleHistory) ? room.titleHistory : [];
    room.titleHistory = [
      { title, author, key },
      ...prev.filter((item) => (typeof item === 'string' ? normalizeSongPhrase(item) : item?.key) !== key),
    ].slice(0, 30);
  }
}

async function fetchYouTubeRadioMix(videoId) {
  if (!videoId || !/^[a-zA-Z0-9_-]{11}$/.test(videoId)) return [];
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  try {
    const res = await fetch('https://www.youtube.com/youtubei/v1/next?prettyPrint=false', {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        'Accept-Language': 'en-US,en;q=0.9',
      },
      body: JSON.stringify({
        context: {
          client: {
            clientName: 'WEB',
            clientVersion: '2.20250101.01.00',
            hl: 'en',
            gl: 'IN',
          },
        },
        videoId,
        playlistId: `RD${videoId}`,
      }),
    });
    if (!res.ok) return [];
    const data = await res.json();
    const items =
      data?.contents?.twoColumnWatchNextResults?.playlist?.playlist?.contents || [];
    const results = [];
    for (const entry of items) {
      const v = entry?.playlistPanelVideoRenderer;
      if (!v || !v.videoId) continue;
      const title =
        v.title?.simpleText ||
        v.title?.runs?.map((r) => r.text).join('') ||
        'YouTube Video';
      const author =
        v.shortBylineText?.runs?.map((r) => r.text).join('') ||
        v.longBylineText?.runs?.map((r) => r.text).join('') ||
        'YouTube';
      const duration = v.lengthText?.simpleText || '';
      const thumbs = v.thumbnail?.thumbnails || [];
      const thumbnail =
        thumbs[thumbs.length - 1]?.url || `https://i.ytimg.com/vi/${v.videoId}/hqdefault.jpg`;
      results.push({
        sourceType: 'youtube',
        videoId: v.videoId,
        mediaUrl: '',
        title,
        author,
        duration,
        thumbnail,
      });
    }
    return results;
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

async function fetchSimilarTrack(playback, history = [], titleHistory = []) {
  const blockedIds = new Set([...history, playback?.videoId].filter(Boolean));
  const blockedTitles = [
    ...(playback?.title ? [{ title: playback.title, author: playback.author || '' }] : []),
    ...(Array.isArray(titleHistory) ? titleHistory : []),
  ];

  const isGoodCandidate = (it, { allowAltVersion = false } = {}) => {
    if (!it || !it.videoId || blockedIds.has(it.videoId)) return false;
    if (isSameSongVersion(it.title, it.author, blockedTitles)) return false;
    if (!allowAltVersion && ALT_VERSION_RE.test(it.title || '')) return false;
    const durSec = parseDurationToSeconds(it.duration);
    if (durSec > 600 || (durSec > 0 && durSec < 60)) return false; // skip reels/shorts & >10m jukeboxes
    return true;
  };

  // 1) Primary: Real YouTube RD<videoId> Radio Mix — filtered to DIFFERENT songs with same vibe!
  if (playback?.videoId && (!playback.sourceType || playback.sourceType === 'youtube')) {
    const mixItems = await fetchYouTubeRadioMix(playback.videoId);
    const cleanVibe = mixItems.find((it) => isGoodCandidate(it));
    if (cleanVibe) return cleanVibe;
    const altVibe = mixItems.find((it) => isGoodCandidate(it, { allowAltVersion: true }));
    if (altVibe) return altVibe;
  }

  // 2) Fallback: Search by artist / vibe (NEVER by "${title} mix", which returns copies of the same song!)
  const { author } = cleanSongQuery(playback?.title, playback?.author);
  const rawTitle = String(playback?.title || '');
  const artistFromTitle =
    rawTitle.match(
      /\b(arijit singh|darshan raval|jubin nautiyal|atif aslam|shreya ghoshal|sonu nigam|arman malik|armaan malik|vishal mishra|anuv jain|prateek kuhad|pritam|a\.?r\.?\s*rahman|sachin-jigar|shankar-ehsaan-loy|kk|mohit chauhan|ed sheeran|weeknd|coldplay|billie eilish|taylor swift|ap dhillon|diljit dosanjh|karan aujla)\b/i
    )?.[0] || '';

  const artistQuery =
    artistFromTitle ||
    (author && author.length < 30 && !GENERIC_LABEL_RE.test(author) ? author : '');

  const queries = [
    artistQuery ? `${artistQuery} best romantic songs` : '',
    artistQuery ? `${artistQuery} hit songs` : '',
    'best bollywood romantic songs official video',
  ].filter(Boolean);

  for (const q of queries) {
    try {
      const items = await searchYouTubeInnertube(q);
      const pick = items.find((it) => isGoodCandidate(it));
      if (pick) return { sourceType: 'youtube', mediaUrl: '', ...pick };
    } catch {
      // Try next query
    }
  }

  const fb =
    CURATED_FALLBACK_TRACKS.find(
      (t) => !blockedIds.has(t.videoId) && !isSameSongVersion(t.title, t.author, blockedTitles)
    ) || CURATED_FALLBACK_TRACKS[0];
  return { sourceType: 'youtube', mediaUrl: '', ...fb };
}

// Cleanup idle empty rooms + enforce synced sleep timers
setInterval(() => {
  const now = Date.now();
  for (const [id, room] of rooms.entries()) {
    if (room.sleepEndsAt && now >= room.sleepEndsAt) {
      room.sleepEndsAt = null;
      if (room.playback.isPlaying) {
        const eff = getEffectivePlayback(room.playback);
        room.playback.isPlaying = false;
        room.playback.currentTime = eff.currentTime;
        room.playback.updatedAt = now;
        room.playback.updatedBy = 'Sleep Timer';
        io.to(room.id).emit('player:state', {
          playback: getEffectivePlayback(room.playback),
          reason: 'sleep-timer',
          actor: 'Sleep Timer',
        });
      }
      io.to(room.id).emit('sleep:updated', { sleepEndsAt: null });
      pushSystemMessage(room, 'Sleep timer ended — sweet dreams 🌙');
    }

    if (room.participants.size === 0 && room.emptyAt && now - room.emptyAt > ROOM_TTL_MS) {
      rooms.delete(id);
    }
  }
}, 2000).unref();

// ---------------------------------------------------------------------------
// Discreet Admin / Private Mode Unlock (Server-Side Hash Verification + Sessions)
// ---------------------------------------------------------------------------
const ADMIN_SALT = 'a2sync_v1_salt';
const DEFAULT_ADMIN_HASH = '62f76d2b2c73e0f8ef1dc93c88f66caf458fb03d6f8d2fff3026369ef509027a';
const DEFAULT_SECONDARY_HASH = 'a81bbfabddb3c8771085567bf591f81631412108007d2b253e12bcb476d90793';
// Store ONLY SHA-256 hashes of active session tokens with 24h expiry
const ADMIN_SESSIONS = new Map();
const PIN_ATTEMPTS = new Map();
let globalFailedPinWindow = { count: 0, resetAt: Date.now() + 15 * 60 * 1000 };

function hashToken(rawToken) {
  return crypto.createHash('sha256').update(String(rawToken || '')).digest('hex');
}

function hashAdminPinLegacy(pin) {
  return crypto.createHash('sha256').update(`${ADMIN_SALT}:${String(pin || '').trim()}`).digest('hex');
}

// Pre-compute scrypt digests when env vars are configured on host
const ENV_PASSCODE_SCRYPT = process.env.ADMIN_PASSCODE
  ? crypto.scryptSync(String(process.env.ADMIN_PASSCODE).trim(), ADMIN_SALT, 32)
  : null;
const ENV_SECONDARY_SCRYPT = process.env.ADMIN_PASSCODE_SECONDARY
  ? crypto.scryptSync(String(process.env.ADMIN_PASSCODE_SECONDARY).trim(), ADMIN_SALT, 32)
  : null;

function timingSafeHexMatch(actualHex, expectedHex) {
  const actualBuf = Buffer.from(actualHex, 'hex');
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  if (actualBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(actualBuf, expectedBuf);
}

/**
 * Returns 'primary', 'secondary', or null based on server-side hashed PINs.
 */
function resolveAdminPinSlot(rawPin) {
  const pin = String(rawPin || '').trim();
  if (!pin || pin.length > 64) return null;

  if (ENV_PASSCODE_SCRYPT) {
    const candidate = crypto.scryptSync(pin, ADMIN_SALT, 32);
    if (crypto.timingSafeEqual(candidate, ENV_PASSCODE_SCRYPT)) return 'primary';
  } else if (timingSafeHexMatch(hashAdminPinLegacy(pin), DEFAULT_ADMIN_HASH)) {
    return 'primary';
  }

  if (ENV_SECONDARY_SCRYPT) {
    const candidate = crypto.scryptSync(pin, ADMIN_SALT, 32);
    if (crypto.timingSafeEqual(candidate, ENV_SECONDARY_SCRYPT)) return 'secondary';
  } else if (timingSafeHexMatch(hashAdminPinLegacy(pin), DEFAULT_SECONDARY_HASH)) {
    return 'secondary';
  }

  return null;
}

function findActiveAdminRoomId() {
  let best = null;
  for (const room of rooms.values()) {
    if (!room.hostControlEnabled || room.participants.size === 0) continue;
    if (!best || (room.lastActiveAt || 0) > (best.lastActiveAt || 0)) {
      best = room;
    }
  }
  return best ? best.id : null;
}

function extractAdminToken(req) {
  const authHeader = String(req.headers.authorization || '');
  if (authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }
  return '';
}

function isValidAdminToken(rawToken) {
  if (!rawToken || rawToken.length < 32 || rawToken.length > 128) return false;
  const key = hashToken(rawToken);
  const sess = ADMIN_SESSIONS.get(key);
  if (!sess) return false;
  if (Date.now() > sess.expiresAt) {
    ADMIN_SESSIONS.delete(key);
    return false;
  }
  return true;
}

function requireAdmin(req, res, next) {
  const token = extractAdminToken(req);
  if (!isValidAdminToken(token)) {
    logSecurityEvent('admin_unauthorized_access', {
      ip: getClientIp(req),
      detail: `${req.method} ${req.path}`,
    });
    return res.status(401).json({ ok: false, error: 'Unauthorized' });
  }
  next();
}

// Periodically expire stale admin sessions & PIN lockout entries
setInterval(() => {
  const now = Date.now();
  for (const [k, s] of ADMIN_SESSIONS.entries()) {
    if (now > s.expiresAt) ADMIN_SESSIONS.delete(k);
  }
  for (const [ip, rec] of PIN_ATTEMPTS.entries()) {
    if (now > rec.resetAt) PIN_ATTEMPTS.delete(ip);
  }
}, 5 * 60 * 1000).unref();

function getAdminPayload() {
  return {
    ok: true,
    role: 'admin',
    brandCredit: 'Built by Aadu & Anshi',
    profiles: ['Aadu', 'Anshi'],
  };
}

app.post('/api/admin/unlock', (req, res) => {
  const ip = getClientIp(req);
  const now = Date.now();

  // Global distributed brute-force guard (protects short PIN across rotating IPs)
  if (now > globalFailedPinWindow.resetAt) {
    globalFailedPinWindow = { count: 0, resetAt: now + 15 * 60 * 1000 };
  }
  if (globalFailedPinWindow.count >= 25) {
    logSecurityEvent('admin_global_lockout', { ip, detail: 'Global PIN attempts exceeded', severity: 'high' });
    return res.status(429).json({ ok: false, error: 'Admin unlock temporarily locked. Try later.' });
  }

  // Strict per-IP lockout (5 failed tries per 15 min)
  const rec = PIN_ATTEMPTS.get(ip) || { count: 0, resetAt: now + 15 * 60 * 1000 };
  if (now > rec.resetAt) {
    rec.count = 0;
    rec.resetAt = now + 15 * 60 * 1000;
  }
  if (rec.count >= 5) {
    logSecurityEvent('admin_ip_lockout', { ip, detail: 'Per-IP PIN lockout triggered', severity: 'high' });
    return res.status(429).json({ ok: false, error: 'Too many failed attempts. Try again in 15 min.' });
  }

  const pin = String(req.body?.pin || '').trim();
  const profileSlot = resolveAdminPinSlot(pin);
  if (!profileSlot) {
    rec.count += 1;
    globalFailedPinWindow.count += 1;
    PIN_ATTEMPTS.set(ip, rec);
    logSecurityEvent('admin_failed_login', { ip, detail: `Failed attempt #${rec.count}` });
    return res.status(401).json({ ok: false, error: 'Incorrect PIN' });
  }

  PIN_ATTEMPTS.delete(ip);
  const token = crypto.randomBytes(32).toString('hex');
  const payload = getAdminPayload();
  const autoName = profileSlot === 'secondary' ? payload.profiles[1] : payload.profiles[0];
  const activeRoomId = findActiveAdminRoomId();

  ADMIN_SESSIONS.set(hashToken(token), {
    role: 'admin',
    profileSlot,
    createdAt: now,
    expiresAt: now + ADMIN_SESSION_TTL_MS,
  });
  if (ADMIN_SESSIONS.size > 100) {
    const oldest = ADMIN_SESSIONS.keys().next().value;
    ADMIN_SESSIONS.delete(oldest);
  }
  logSecurityEvent('admin_login_success', { ip, detail: `Admin session issued (${profileSlot})`, severity: 'info' });
  res.json({
    ...payload,
    token,
    profileSlot,
    autoName,
    activeRoomId,
    expiresInMs: ADMIN_SESSION_TTL_MS,
  });
});

app.post('/api/admin/logout', (req, res) => {
  const token = extractAdminToken(req);
  if (token) {
    ADMIN_SESSIONS.delete(hashToken(token));
  }
  res.json({ ok: true });
});

app.get('/api/admin/verify', (req, res) => {
  const token = extractAdminToken(req);
  if (!isValidAdminToken(token)) {
    return res.json({ ok: false });
  }
  res.json(getAdminPayload());
});

app.get('/api/admin/stats', requireAdmin, (_req, res) => {
  const activeRooms = Array.from(rooms.values())
    .filter((r) => r.participants.size > 0)
    .map((r) => ({
      id: r.id,
      count: r.participants.size,
      users: Array.from(r.participants.values()).map((p) => p.name),
      currentTrack: r.playback?.videoId ? r.playback.title : '',
      isPlaying: Boolean(r.playback?.isPlaying),
      messageCount: r.messages.filter((m) => m.type === 'chat').length,
      createdAt: r.createdAt,
    }));

  const onlineNow = activeRooms.reduce((sum, r) => sum + r.count, 0);

  res.json({
    ok: true,
    startedAt: adminStats.startedAt,
    totalRoomsCreated: adminStats.totalRoomsCreated,
    totalJoins: adminStats.totalJoins,
    totalSongsPlayed: adminStats.totalSongsPlayed,
    activeRoomsCount: activeRooms.length,
    onlineNow,
    activeRooms,
    recentActivity: adminStats.recentActivity.slice(0, 60),
    securityEventsCount: securityLogs.filter((l) => l.severity !== 'info').length,
    securityLogs: securityLogs.slice(0, 20),
    envPasscodeConfigured: Boolean(ENV_PASSCODE_SCRYPT),
  });
});

// ---------------------------------------------------------------------------
// Admin-Only Liked Songs (dual persistence: server JSON + browser backup)
// ---------------------------------------------------------------------------
const ADMIN_LIKES_DIR = path.join(__dirname, '..', 'data');
const ADMIN_LIKES_FILE = path.join(ADMIN_LIKES_DIR, 'admin-likes.json');
const MAX_ADMIN_LIKES = 500;

function formatMsDuration(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n) || n <= 0) return '';
  const totalSec = Math.round(n / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

function normalizeLikedItem(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const title = String(raw.title || '').trim().slice(0, 140);
  if (!title) return null;
  const author = String(raw.author || '').replace(/\u00a0/g, ' ').trim().slice(0, 100) || 'Music';
  const rawVid = String(raw.videoId || '').trim();
  const videoId = /^[a-zA-Z0-9_-]{11}$/.test(rawVid) ? rawVid : '';
  const rawThumb = String(raw.thumbnail || '').trim();
  const thumbnail =
    rawThumb && /^https:\/\//i.test(rawThumb)
      ? rawThumb.slice(0, 300)
      : videoId
      ? `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`
      : '';
  const duration = String(raw.duration || '').trim().slice(0, 20);
  const source = raw.source === 'spotify' ? 'spotify' : 'youtube';
  const normKey = videoId
    ? `yt:${videoId}`
    : `sp:${title.toLowerCase().replace(/[^a-z0-9]+/g, '')}:${author.toLowerCase().replace(/[^a-z0-9]+/g, '').slice(0, 24)}`;
  const id = String(raw.id || '').trim().slice(0, 80) || makeId('lk');
  const addedAt = Number.isFinite(Number(raw.addedAt)) ? Number(raw.addedAt) : Date.now();
  return { id, normKey, videoId, title, author, duration, thumbnail, source, addedAt };
}

function loadAdminLikes() {
  try {
    if (!fs.existsSync(ADMIN_LIKES_FILE)) return [];
    const parsed = JSON.parse(fs.readFileSync(ADMIN_LIKES_FILE, 'utf8'));
    if (!Array.isArray(parsed)) return [];
    return parsed.map(normalizeLikedItem).filter(Boolean).slice(0, MAX_ADMIN_LIKES);
  } catch {
    return [];
  }
}

let adminLikes = loadAdminLikes();

function saveAdminLikes() {
  try {
    if (!fs.existsSync(ADMIN_LIKES_DIR)) {
      fs.mkdirSync(ADMIN_LIKES_DIR, { recursive: true });
    }
    const tmp = `${ADMIN_LIKES_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(adminLikes, null, 2), 'utf8');
    fs.renameSync(tmp, ADMIN_LIKES_FILE);
  } catch {
    // Ephemeral FS fallback keeps in-memory list alive + browser localStorage mirrors it
  }
}

function extractSpotifyPlaylistId(rawUrl) {
  const text = String(rawUrl || '').trim();
  const match = text.match(/open\.spotify\.com\/(?:embed\/)?playlist\/([a-zA-Z0-9]{15,30})/);
  if (match && match[1]) return match[1];
  if (/^[a-zA-Z0-9]{22}$/.test(text)) return text;
  return null;
}

app.get('/api/admin/likes', requireAdmin, (_req, res) => {
  res.json({ ok: true, items: adminLikes });
});

app.post('/api/admin/likes/toggle', requireAdmin, (req, res) => {
  const item = normalizeLikedItem({
    ...(req.body?.track || {}),
    source: req.body?.track?.source || 'youtube',
  });
  if (!item) {
    return res.status(400).json({ ok: false, error: 'Invalid song details.' });
  }
  const existingIdx = adminLikes.findIndex(
    (x) => (item.videoId && x.videoId === item.videoId) || x.normKey === item.normKey
  );
  let liked = false;
  if (existingIdx !== -1) {
    adminLikes.splice(existingIdx, 1);
    liked = false;
  } else {
    adminLikes.unshift(item);
    if (adminLikes.length > MAX_ADMIN_LIKES) adminLikes.length = MAX_ADMIN_LIKES;
    liked = true;
  }
  saveAdminLikes();
  res.json({ ok: true, liked, items: adminLikes });
});

app.post('/api/admin/likes/remove', requireAdmin, (req, res) => {
  const id = String(req.body?.id || '').trim();
  const videoId = String(req.body?.videoId || '').trim();
  if (!id && !videoId) {
    return res.status(400).json({ ok: false, error: 'Missing song id.' });
  }
  adminLikes = adminLikes.filter((x) => {
    if (id && x.id === id) return false;
    if (videoId && x.videoId === videoId) return false;
    return true;
  });
  saveAdminLikes();
  res.json({ ok: true, items: adminLikes });
});

app.post('/api/admin/likes/update', requireAdmin, (req, res) => {
  const id = String(req.body?.id || '').trim();
  const videoId = String(req.body?.videoId || '').trim();
  if (!id || !/^[a-zA-Z0-9_-]{11}$/.test(videoId)) {
    return res.status(400).json({ ok: false, error: 'Invalid update payload.' });
  }
  const target = adminLikes.find((x) => x.id === id);
  if (target) {
    target.videoId = videoId;
    const thumb = String(req.body?.thumbnail || '').trim();
    if (/^https:\/\//i.test(thumb)) {
      target.thumbnail = thumb.slice(0, 300);
    } else if (!target.thumbnail) {
      target.thumbnail = `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
    }
    if (req.body?.duration) {
      target.duration = String(req.body.duration).trim().slice(0, 20);
    }
    saveAdminLikes();
  }
  res.json({ ok: true, items: adminLikes });
});

app.post('/api/admin/likes/sync', requireAdmin, (req, res) => {
  const incoming = Array.isArray(req.body?.items) ? req.body.items : [];
  if (incoming.length === 0) {
    return res.json({ ok: true, items: adminLikes });
  }
  const seenKeys = new Set(adminLikes.map((x) => x.normKey));
  const seenVids = new Set(adminLikes.map((x) => x.videoId).filter(Boolean));
  let added = 0;
  for (const raw of incoming) {
    const clean = normalizeLikedItem(raw);
    if (!clean) continue;
    if (clean.videoId && seenVids.has(clean.videoId)) continue;
    if (seenKeys.has(clean.normKey)) continue;
    adminLikes.push(clean);
    seenKeys.add(clean.normKey);
    if (clean.videoId) seenVids.add(clean.videoId);
    added += 1;
    if (adminLikes.length >= MAX_ADMIN_LIKES) break;
  }
  if (added > 0) saveAdminLikes();
  res.json({ ok: true, added, items: adminLikes });
});

app.post('/api/admin/likes/import-spotify', requireAdmin, async (req, res) => {
  const playlistId = extractSpotifyPlaylistId(req.body?.url);
  if (!playlistId) {
    return res.status(400).json({
      ok: false,
      error: 'Paste a valid public Spotify playlist link (open.spotify.com/playlist/...).',
    });
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 9000);
  try {
    const embedUrl = `https://open.spotify.com/embed/playlist/${playlistId}`;
    const response = await fetch(embedUrl, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
      },
    });
    if (!response.ok) {
      return res.status(400).json({
        ok: false,
        error: 'Could not read that Spotify playlist. Make sure it is public.',
      });
    }
    const html = await response.text();
    const markerIdx = html.indexOf('__NEXT_DATA__');
    if (markerIdx === -1) {
      return res.status(400).json({
        ok: false,
        error: 'Spotify returned no track data for that link.',
      });
    }
    const jsonStart = html.indexOf('>', markerIdx) + 1;
    const jsonEnd = html.indexOf('</script>', jsonStart);
    const data = JSON.parse(html.slice(jsonStart, jsonEnd));
    const entity = data?.props?.pageProps?.state?.data?.entity || {};
    const trackList = Array.isArray(entity.trackList) ? entity.trackList : [];
    const coverSources = entity.visualIdentity?.image || [];
    const fallbackThumb = coverSources[0]?.url || '';
    const playlistName = String(entity.name || 'Spotify Playlist').slice(0, 80);

    if (trackList.length === 0) {
      return res.status(400).json({
        ok: false,
        error: 'No songs found in that playlist (is it empty or private?).',
      });
    }

    const seenKeys = new Set(adminLikes.map((x) => x.normKey));
    const newItems = [];
    for (const t of trackList) {
      const title = String(t?.title || '').trim();
      const author = String(t?.subtitle || '').replace(/\u00a0/g, ' ').trim();
      if (!title) continue;
      const item = normalizeLikedItem({
        title,
        author,
        duration: formatMsDuration(t?.duration),
        thumbnail: fallbackThumb,
        source: 'spotify',
        addedAt: Date.now(),
      });
      if (!item || seenKeys.has(item.normKey)) continue;
      seenKeys.add(item.normKey);
      newItems.push(item);
    }

    adminLikes = [...newItems, ...adminLikes].slice(0, MAX_ADMIN_LIKES);
    saveAdminLikes();
    res.json({
      ok: true,
      playlistName,
      imported: newItems.length,
      totalFound: trackList.length,
      items: adminLikes,
    });
  } catch {
    res.status(500).json({
      ok: false,
      error: 'Could not reach Spotify right now. Try again in a moment.',
    });
  } finally {
    clearTimeout(timer);
  }
});

// ---------------------------------------------------------------------------
// Admin-Only Profile Avatars (slots: 'primary' & 'secondary', zero public leaks)
// ---------------------------------------------------------------------------
const ADMIN_AVATARS_FILE = path.join(ADMIN_LIKES_DIR, 'admin-avatars.json');
const ADMIN_AVATARS_SEED_FILE = path.join(__dirname, 'admin-avatars-seed.json');
const SAFE_AVATAR_RE = /^data:image\/(?:jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/;
const MAX_AVATAR_LENGTH = 15500; // Fits safely inside global 16kb JSON limit (~11kb compressed JPEG)

function sanitizeAvatarDataUrl(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (s.length > MAX_AVATAR_LENGTH) return null;
  if (!SAFE_AVATAR_RE.test(s)) return null;
  return s;
}

function loadAdminAvatars() {
  let seed = { primary: '', secondary: '' };
  try {
    if (fs.existsSync(ADMIN_AVATARS_SEED_FILE)) {
      const parsedSeed = JSON.parse(fs.readFileSync(ADMIN_AVATARS_SEED_FILE, 'utf8'));
      seed = {
        primary: sanitizeAvatarDataUrl(parsedSeed?.primary) || '',
        secondary: sanitizeAvatarDataUrl(parsedSeed?.secondary) || '',
      };
    }
  } catch {
    // Ignore malformed seed file
  }
  try {
    if (!fs.existsSync(ADMIN_AVATARS_FILE)) return seed;
    const parsed = JSON.parse(fs.readFileSync(ADMIN_AVATARS_FILE, 'utf8'));
    return {
      primary: sanitizeAvatarDataUrl(parsed?.primary) || seed.primary,
      secondary: sanitizeAvatarDataUrl(parsed?.secondary) || seed.secondary,
    };
  } catch {
    return seed;
  }
}

let adminAvatars = loadAdminAvatars();

function saveAdminAvatars() {
  try {
    if (!fs.existsSync(ADMIN_LIKES_DIR)) {
      fs.mkdirSync(ADMIN_LIKES_DIR, { recursive: true });
    }
    const tmp = `${ADMIN_AVATARS_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(adminAvatars, null, 2), 'utf8');
    fs.renameSync(tmp, ADMIN_AVATARS_FILE);
  } catch {
    // Ephemeral FS fallback keeps in-memory object alive + browser localStorage mirrors it
  }
}

app.get('/api/admin/avatars', requireAdmin, (_req, res) => {
  res.json({ ok: true, avatars: adminAvatars });
});

app.post('/api/admin/avatars', requireAdmin, (req, res) => {
  const slot = req.body?.slot === 'secondary' ? 'secondary' : req.body?.slot === 'primary' ? 'primary' : '';
  if (!slot) {
    return res.status(400).json({ ok: false, error: 'Invalid profile slot.' });
  }
  const clean = sanitizeAvatarDataUrl(req.body?.dataUrl);
  if (clean === null) {
    return res.status(400).json({ ok: false, error: 'Invalid or oversized image.' });
  }
  adminAvatars[slot] = clean;
  saveAdminAvatars();
  // Notify only via an empty ping so unlocked admin clients re-fetch with their Bearer token
  io.emit('admin:avatars-changed');
  res.json({ ok: true, avatars: adminAvatars });
});

app.post('/api/admin/avatars/sync', requireAdmin, (req, res) => {
  const incoming = req.body?.avatars || {};
  let changed = false;
  for (const slot of ['primary', 'secondary']) {
    if (!adminAvatars[slot] && incoming[slot]) {
      const clean = sanitizeAvatarDataUrl(incoming[slot]);
      if (clean) {
        adminAvatars[slot] = clean;
        changed = true;
      }
    }
  }
  if (changed) {
    saveAdminAvatars();
    io.emit('admin:avatars-changed');
  }
  res.json({ ok: true, avatars: adminAvatars });
});

// ---------------------------------------------------------------------------
// REST API
// ---------------------------------------------------------------------------
app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    app: 'A2Sync',
    rooms: rooms.size,
    uptimeSeconds: Math.round(process.uptime()),
    serverTime: Date.now(),
  });
});

const BOLLYWOOD_LABEL_RE =
  /t-series|sony music india|zee music|yrf|saregama|tips official|universal music india|warner music india|desi music factory/i;
const TRENDING_BAD_RE =
  /jukebox|mashup|nonstop|non-stop|1 hour|2 hour|playlist|album|collection|top 10|top 20|best of|audio jukebox|compilation|trailer|teaser|reaction|review|remix|lofi|slowed|mixtape|dialogue|promo/i;

const EVERGREEN_BOLLYWOOD_HITS = [
  { videoId: 'Umqb9KENgmk', shortTitle: 'Tum Hi Ho', title: 'Arijit Singh - Tum Hi Ho (Aashiqui 2)', author: 'T-Series', duration: '4:28', thumbnail: 'https://i.ytimg.com/vi/Umqb9KENgmk/hqdefault.jpg' },
  { videoId: 'BddP6PYo2gs', shortTitle: 'Kesariya', title: 'Kesariya - Brahmāstra | Arijit Singh', author: 'Sony Music India', duration: '2:53', thumbnail: 'https://i.ytimg.com/vi/BddP6PYo2gs/hqdefault.jpg' },
  { videoId: 'orYf6VDtj_k', shortTitle: 'Raataan Lambiyan', title: 'Raataan Lambiyan - Shershaah | Jubin Nautiyal', author: 'Sony Music India', duration: '3:54', thumbnail: 'https://i.ytimg.com/vi/orYf6VDtj_k/hqdefault.jpg' },
  { videoId: '9pIXNy-pS10', shortTitle: 'Khairiyat', title: 'Khairiyat - Chhichhore | Arijit Singh', author: 'T-Series', duration: '3:46', thumbnail: 'https://i.ytimg.com/vi/9pIXNy-pS10/hqdefault.jpg' },
  { videoId: 'Nnop2walGmM', shortTitle: 'Tum Se', title: 'Tum Se - Teri Baaton Mein Aisa Uljha Jiya', author: 'T-Series', duration: '4:22', thumbnail: 'https://i.ytimg.com/vi/Nnop2walGmM/hqdefault.jpg' },
  { videoId: 'VdyBtGaspss', shortTitle: 'Chahun Main Ya Naa', title: 'Chahun Main Ya Naa - Aashiqui 2', author: 'T-Series', duration: '4:01', thumbnail: 'https://i.ytimg.com/vi/VdyBtGaspss/hqdefault.jpg' },
  { videoId: 'FJ55SHCzt88', shortTitle: 'Humdard', title: 'Humdard - Ek Villain | Arijit Singh', author: 'T-Series', duration: '4:19', thumbnail: 'https://i.ytimg.com/vi/FJ55SHCzt88/hqdefault.jpg' },
  { videoId: 'H2f7MZaw3Yo', shortTitle: 'Samjhawan', title: 'Samjhawan - Arijit Singh, Shreya Ghoshal', author: 'Sony Music India', duration: '4:26', thumbnail: 'https://i.ytimg.com/vi/H2f7MZaw3Yo/hqdefault.jpg' },
];

let trendingCache = { items: [], expiresAt: 0 };

function makeShortSongLabel(rawTitle) {
  let clean = String(rawTitle || '')
    .split('|')[0]
    .replace(/\[[^\]]*\]|\([^)]*\)/g, ' ')
    .replace(/:\s*.*$/, (m) => (m.length > 26 ? '' : m))
    .replace(
      /\b(full video|full song|official video|official music video|lyric video|lyrical|audio|8k|4k|hd|bonus track|song|video|film version|reprise)\b/gi,
      ' '
    )
    .replace(/\s+-\s+.*$/, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) clean = String(rawTitle || '').slice(0, 24).trim();
  if (clean.length > 26) clean = clean.slice(0, 24).trim() + '…';
  return clean;
}

async function fetchTrendingBollywood() {
  if (trendingCache.items.length >= 6 && Date.now() < trendingCache.expiresAt) {
    return trendingCache.items;
  }

  const queries = [
    'trending bollywood songs T-Series Sony Music India Zee Music',
    'latest hindi romantic songs Arijit Singh T-Series',
  ];
  const seen = new Set();
  const collected = [];

  for (const q of queries) {
    try {
      const items = await searchYouTubeInnertube(q);
      for (const it of items) {
        if (!it?.videoId || seen.has(it.videoId)) continue;
        if (TRENDING_BAD_RE.test(it.title)) continue;
        if (!BOLLYWOOD_LABEL_RE.test(it.author)) continue;
        // Skip anything with > 7 min duration (compilations/jukeboxes)
        const durParts = String(it.duration || '').split(':').map(Number);
        if (durParts.length === 3 || (durParts.length === 2 && durParts[0] >= 8)) continue;
        seen.add(it.videoId);
        collected.push({
          sourceType: 'youtube',
          videoId: it.videoId,
          mediaUrl: '',
          shortTitle: makeShortSongLabel(it.title),
          title: it.title,
          author: it.author,
          duration: it.duration || '',
          thumbnail: it.thumbnail || `https://i.ytimg.com/vi/${it.videoId}/hqdefault.jpg`,
        });
      }
    } catch {
      // Try next query
    }
  }

  // Top up with verified evergreen Bollywood hits so pool is always rich & reliable
  for (const hit of EVERGREEN_BOLLYWOOD_HITS) {
    if (!seen.has(hit.videoId)) {
      seen.add(hit.videoId);
      collected.push({ sourceType: 'youtube', mediaUrl: '', ...hit });
    }
  }

  if (collected.length > 0) {
    trendingCache = {
      items: collected.slice(0, 24),
      expiresAt: Date.now() + 30 * 60 * 1000, // 30-min cache
    };
  }

  return trendingCache.items.length > 0 ? trendingCache.items : EVERGREEN_BOLLYWOOD_HITS;
}

app.get('/api/trending', searchLimiter, async (_req, res) => {
  try {
    const items = await fetchTrendingBollywood();
    res.json({ items });
  } catch {
    res.json({ items: EVERGREEN_BOLLYWOOD_HITS });
  }
});

app.get('/api/lyrics', searchLimiter, async (req, res) => {
  try {
    const title = String(req.query.title || '').trim().slice(0, MAX_QUERY_LEN);
    const artist = String(req.query.artist || '').trim().slice(0, 100);
    const duration = Number(req.query.duration || 0);
    if (!title) return res.json({ found: false, lines: [], plainLyrics: '', synced: false });
    const data = await fetchLyricsFromLrclib(title, artist, duration);
    res.json(data);
  } catch {
    res.json({ found: false, lines: [], plainLyrics: '', synced: false });
  }
});

app.get('/api/suggest', searchLimiter, async (req, res) => {
  try {
    const q = String(req.query.q || '').trim().slice(0, MAX_QUERY_LEN);
    if (!q) return res.json({ suggestions: [] });
    const cacheKey = q.toLowerCase();
    const cached = getCached(suggestCache, cacheKey);
    if (cached) return res.json({ suggestions: cached });
    const suggestions = await fetchYouTubeSuggestions(q);
    if (suggestions.length > 0) setCached(suggestCache, cacheKey, suggestions);
    res.json({ suggestions });
  } catch {
    res.json({ suggestions: [] });
  }
});

app.get('/api/search', searchLimiter, async (req, res) => {
  try {
    const q = String(req.query.q || '').trim().slice(0, MAX_QUERY_LEN);
    const cacheKey = q.toLowerCase();
    if (q) {
      const cached = getCached(searchCache, cacheKey);
      if (cached) return res.json(cached);
    }
    const result = await searchYouTube(q);
    if (q && result?.source !== 'curated' && result?.items?.length > 0) {
      setCached(searchCache, cacheKey, result);
    }
    res.json(result);
  } catch {
    res.status(500).json({ error: 'Search failed', items: [] });
  }
});

app.get('/api/oembed', searchLimiter, async (req, res) => {
  const raw = String(req.query.url || req.query.id || '').trim().slice(0, 300);
  const id = extractYouTubeId(raw);
  if (!id) {
    return res.status(400).json({ error: 'Invalid YouTube URL or video ID' });
  }
  try {
    const meta = await fetchYouTubeOEmbed(id);
    res.json(meta);
  } catch {
    res.json({
      videoId: id,
      title: `YouTube Video (${id})`,
      author: 'YouTube',
      duration: '',
      thumbnail: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
    });
  }
});

app.get('/api/rooms/:roomId', (req, res) => {
  const code = normalizeRoomCode(req.params.roomId);
  const room = rooms.get(code);
  if (!room) {
    return res.json({ exists: false, id: code, participantCount: 0 });
  }
  // Do not leak participant names or track metadata to unauthenticated room code probes
  res.json({
    exists: true,
    id: room.id,
    participantCount: room.participants.size,
  });
});

// ---------------------------------------------------------------------------
// Socket.IO Real-Time Sync Engine
// ---------------------------------------------------------------------------
io.on('connection', (socket) => {
  let activeRoomId = null;
  const socketRateBuckets = new Map();
  const socketIp = getClientIp(socket);

  // Strict server-side room membership check (prevents cross-room spoofing/IDOR)
  function getAuthorizedRoom(payload = {}) {
    if (!activeRoomId) {
      if (payload?.roomId) {
        logSecurityEvent('cross_room_attempt', {
          ip: socketIp,
          detail: `Unjoined socket targeted room ${normalizeRoomCode(payload.roomId)}`,
        });
      }
      return null;
    }
    const target = normalizeRoomCode(payload?.roomId);
    if (target && target !== activeRoomId) {
      logSecurityEvent('cross_room_attempt', {
        ip: socketIp,
        detail: `Socket in ${activeRoomId} targeted ${target}`,
      });
      return null;
    }
    const room = rooms.get(activeRoomId);
    if (!room || !room.participants.has(socket.id)) return null;
    return room;
  }

  function allowEvent(bucket, windowMs, max) {
    return checkSocketRate(socketRateBuckets, bucket, windowMs, max);
  }

  function leaveCurrentRoom({ isDisconnect = false } = {}) {
    if (!activeRoomId) return;
    const leavingRoomId = activeRoomId;
    const room = rooms.get(leavingRoomId);
    if (room) {
      const leaving = room.participants.get(socket.id);
      room.participants.delete(socket.id);
      if (room.voicePeers && room.voicePeers.has(socket.id)) {
        room.voicePeers.delete(socket.id);
        socket.to(leavingRoomId).emit('voice:peer-left', { id: socket.id });
      }
      socket.leave(leavingRoomId);

      if (leaving) {
        const pendingKey = leaving.name.toLowerCase();
        if (!room.pendingLeaves) room.pendingLeaves = new Map();

        if (isDisconnect) {
          // Grace period (12s): absorb brief Wi-Fi/5G/movie-buffering blips without left/join spam!
          const existingTimer = room.pendingLeaves.get(pendingKey);
          if (existingTimer) clearTimeout(existingTimer);

          const timer = setTimeout(() => {
            const liveRoom = rooms.get(leavingRoomId);
            if (!liveRoom) return;
            if (liveRoom.pendingLeaves?.get(pendingKey) !== timer) return;
            liveRoom.pendingLeaves.delete(pendingKey);
            // Only announce left if the user hasn't reconnected under the same name
            const stillPresent = Array.from(liveRoom.participants.values()).some(
              (p) => p.name.toLowerCase() === pendingKey
            );
            if (!stillPresent) {
              if (liveRoom.hostControlEnabled && liveRoom.hostName.toLowerCase() === pendingKey) {
                const nextHost = liveRoom.participants.values().next().value || null;
                liveRoom.hostId = nextHost ? nextHost.id : null;
                liveRoom.hostName = nextHost ? nextHost.name : '';
                io.to(leavingRoomId).emit('room:host', {
                  hostControlEnabled: liveRoom.hostControlEnabled,
                  hostId: liveRoom.hostId,
                  hostName: liveRoom.hostName,
                });
              }
              io.to(leavingRoomId).emit('room:participants', serializeParticipants(liveRoom));
              pushSystemMessage(liveRoom, `${leaving.name} left the room.`);
            }
          }, 12000);
          room.pendingLeaves.set(pendingKey, timer);
        } else {
          // Explicit Leave button: notify immediately
          const existingTimer = room.pendingLeaves.get(pendingKey);
          if (existingTimer) {
            clearTimeout(existingTimer);
            room.pendingLeaves.delete(pendingKey);
          }
          if (room.hostControlEnabled && room.hostId === socket.id) {
            const nextHost = room.participants.values().next().value || null;
            room.hostId = nextHost ? nextHost.id : null;
            room.hostName = nextHost ? nextHost.name : '';
            io.to(leavingRoomId).emit('room:host', {
              hostControlEnabled: room.hostControlEnabled,
              hostId: room.hostId,
              hostName: liveRoomHostName(room),
            });
          }
          io.to(leavingRoomId).emit('room:participants', serializeParticipants(room));
          pushSystemMessage(room, `${leaving.name} left the room.`);
        }
      }
      if (room.participants.size === 0) {
        room.emptyAt = Date.now();
      }
    }
    activeRoomId = null;
  }

  function liveRoomHostName(room) {
    return room?.hostName || '';
  }

  function hasPlaybackAccess(room) {
    if (!room?.hostControlEnabled) return true;
    if (!room.hostId) return true;
    return room.hostId === socket.id;
  }

  function denyPlaybackAccess(room) {
    socket.emit('room:error', {
      message: `👑 Only ${room.hostName || 'the host'} controls play/pause.`,
    });
    socket.emit('player:state', {
      playback: getEffectivePlayback(room.playback),
      reason: 'resync',
      actor: 'System',
      forceSeek: true,
    });
  }

  function joinRoomInternal(roomId, name, isCreate = false, isRejoin = false, enableHostCrown = false) {
    const targetCode = normalizeRoomCode(roomId);
    const existed = rooms.has(targetCode);
    if (!existed && rooms.size >= MAX_ROOMS) {
      logSecurityEvent('max_rooms_reached', { ip: socketIp, detail: `Limit ${MAX_ROOMS}` });
      socket.emit('room:error', { message: 'Server room limit reached. Try again later.' });
      return;
    }
    if (existed) {
      const existingRoom = rooms.get(targetCode);
      if (
        existingRoom &&
        !existingRoom.participants.has(socket.id) &&
        existingRoom.participants.size >= MAX_PARTICIPANTS_PER_ROOM
      ) {
        socket.emit('room:error', { message: 'This room is full.' });
        return;
      }
    }
    leaveCurrentRoom({ isDisconnect: false });
    const room = getOrCreateRoom(targetCode);
    const cleanName = sanitizeName(name);
    const pendingKey = cleanName.toLowerCase();
    if (!room.pendingLeaves) room.pendingLeaves = new Map();
    const pendingTimer = room.pendingLeaves.get(pendingKey);
    const absorbedReconnect = Boolean(pendingTimer) || isRejoin;
    if (pendingTimer) {
      clearTimeout(pendingTimer);
      room.pendingLeaves.delete(pendingKey);
    }

    const device = detectDevice(socket.handshake.headers?.['user-agent'] || '');
    const participant = {
      id: socket.id,
      name: cleanName,
      device,
      joinedAt: Date.now(),
      isTyping: false,
    };

    room.participants.set(socket.id, participant);
    activeRoomId = room.id;
    socket.join(room.id);

    // Assign Host crown when an Admin creates a room, or restore it on silent reconnect
    if (isCreate && enableHostCrown) {
      room.hostControlEnabled = true;
      room.hostId = socket.id;
      room.hostName = cleanName;
    } else if (room.hostControlEnabled) {
      if (!room.hostId || room.hostName.toLowerCase() === cleanName.toLowerCase()) {
        room.hostId = socket.id;
        room.hostName = cleanName;
        io.to(room.id).emit('room:host', {
          hostControlEnabled: true,
          hostId: room.hostId,
          hostName: room.hostName,
        });
      }
    }

    if (isCreate || !existed) {
      adminStats.totalRoomsCreated += 1;
    }
    if (!absorbedReconnect) {
      adminStats.totalJoins += 1;
      logActivity({
        type: isCreate ? 'create' : 'join',
        roomId: room.id,
        name: cleanName,
        detail: isCreate ? 'Created room' : 'Joined room',
        device,
      });
    }

    socket.emit('room:joined', {
      room: serializeRoom(room),
      self: { id: socket.id, name: cleanName },
      serverTime: Date.now(),
      reconnected: absorbedReconnect,
    });

    socket.to(room.id).emit('room:participants', serializeParticipants(room));
    if (!absorbedReconnect) {
      pushSystemMessage(room, `${cleanName} joined the live sync.`);
    }
  }

  // Clock calibration for tight cross-device sync
  socket.on('time:ping', (clientSentAt, ack) => {
    if (typeof ack === 'function') {
      ack({
        clientSentAt,
        serverTime: Date.now(),
      });
    }
  });

  socket.on('room:create', (payload = {}) => {
    if (!allowEvent('room_create', 60 * 1000, 10)) {
      socket.emit('room:error', { message: 'Too many rooms created. Please wait a moment.' });
      return;
    }
    const enableHostCrown = isValidAdminToken(String(payload.adminToken || '').trim());
    const code = generateRoomCode();
    joinRoomInternal(code, payload.name || 'Host', true, false, enableHostCrown);
  });

  socket.on('room:transferHost', (payload = {}) => {
    const room = getAuthorizedRoom(payload);
    if (!room || !room.hostControlEnabled) return;
    if (room.hostId !== socket.id) {
      socket.emit('room:error', { message: 'Only the current host can pass the crown.' });
      return;
    }
    const targetId = String(payload.targetId || '').trim();
    const target = targetId
      ? room.participants.get(targetId)
      : Array.from(room.participants.values()).find((p) => p.id !== socket.id);
    if (!target || target.id === socket.id) return;

    room.hostId = target.id;
    room.hostName = target.name;
    io.to(room.id).emit('room:host', {
      hostControlEnabled: true,
      hostId: room.hostId,
      hostName: room.hostName,
    });
    pushSystemMessage(room, `👑 ${target.name} now has host control.`);
  });

  socket.on('room:join', (payload = {}) => {
    if (!allowEvent('room_join', 60 * 1000, 20)) {
      socket.emit('room:error', { message: 'Too many join attempts. Please wait a moment.' });
      return;
    }
    const code = normalizeRoomCode(payload.roomId);
    if (!code) {
      socket.emit('room:error', { message: 'Please enter a valid room code.' });
      return;
    }
    joinRoomInternal(code, payload.name || 'Guest', false, Boolean(payload.rejoin));
  });

  socket.on('room:leave', () => {
    leaveCurrentRoom({ isDisconnect: false });
    socket.emit('room:left');
  });

  socket.on('player:load', (payload = {}) => {
    const room = getAuthorizedRoom(payload);
    if (!room) return;
    if (!hasPlaybackAccess(room)) {
      denyPlaybackAccess(room);
      return;
    }
    const participant = room.participants.get(socket.id);
    const sender = participant?.name || 'Someone';
    const track = normalizeTrack(payload.track);
    if (!track) return;
    if (track.sourceType !== 'youtube') {
      const authToken = String(payload.adminToken || '').trim();
      if (!isValidAdminToken(authToken)) {
        logSecurityEvent('unauthorized_movie_load', { ip: socketIp, detail: `source=${track.sourceType}` });
        socket.emit('room:error', { message: 'Unlock admin mode to load movie links.' });
        return;
      }
    }

    recordHistory(room, track.videoId, track.title, track.author);
    room.prefetchedNext = null;
    room.playback = {
      ...track,
      isPlaying: track.sourceType === 'embed' ? true : payload.autoplay !== false,
      currentTime: 0,
      dedication: null,
      updatedAt: Date.now(),
      updatedBy: sender,
    };
    room.lastActiveAt = Date.now();
    adminStats.totalSongsPlayed += 1;
    logActivity({
      type: 'play',
      roomId: room.id,
      name: sender,
      detail: track.title,
      device: participant?.device || detectDevice(socket.handshake.headers?.['user-agent'] || ''),
    });

    io.to(room.id).emit('player:state', {
      playback: getEffectivePlayback(room.playback),
      reason: 'load',
      actor: sender,
      actorId: socket.id,
      forceSeek: true,
    });
    pushSystemMessage(room, `${sender} started playing "${track.title}"`);
  });

  socket.on('player:play', (payload = {}) => {
    const room = getAuthorizedRoom(payload);
    if (!room || !room.playback.videoId) return;
    if (!hasPlaybackAccess(room)) {
      denyPlaybackAccess(room);
      return;
    }
    const sender = room.participants.get(socket.id)?.name || 'Someone';
    const t = Number.isFinite(Number(payload.currentTime))
      ? Math.max(0, Number(payload.currentTime))
      : getEffectivePlayback(room.playback).currentTime;

    room.playback.isPlaying = true;
    room.playback.currentTime = t;
    room.playback.updatedAt = Date.now();
    room.playback.updatedBy = sender;
    room.lastActiveAt = Date.now();

    io.to(room.id).emit('player:state', {
      playback: getEffectivePlayback(room.playback),
      reason: 'play',
      actor: sender,
      actorId: socket.id,
      forceSeek: Boolean(payload.forceSeek),
    });
  });

  socket.on('player:pause', (payload = {}) => {
    const room = getAuthorizedRoom(payload);
    if (!room || !room.playback.videoId) return;
    if (!hasPlaybackAccess(room)) {
      denyPlaybackAccess(room);
      return;
    }
    const sender = room.participants.get(socket.id)?.name || 'Someone';
    const t = Number.isFinite(Number(payload.currentTime))
      ? Math.max(0, Number(payload.currentTime))
      : getEffectivePlayback(room.playback).currentTime;

    room.playback.isPlaying = false;
    room.playback.currentTime = t;
    room.playback.updatedAt = Date.now();
    room.playback.updatedBy = sender;
    room.lastActiveAt = Date.now();

    io.to(room.id).emit('player:state', {
      playback: getEffectivePlayback(room.playback),
      reason: 'pause',
      actor: sender,
      actorId: socket.id,
    });
  });

  socket.on('player:seek', (payload = {}) => {
    const room = getAuthorizedRoom(payload);
    if (!room || !room.playback.videoId) return;
    if (!hasPlaybackAccess(room)) {
      denyPlaybackAccess(room);
      return;
    }
    const sender = room.participants.get(socket.id)?.name || 'Someone';
    const t = Math.max(0, Number(payload.currentTime || 0));

    room.playback.currentTime = t;
    if (typeof payload.isPlaying === 'boolean') {
      room.playback.isPlaying = payload.isPlaying;
    }
    room.playback.updatedAt = Date.now();
    room.playback.updatedBy = sender;
    room.lastActiveAt = Date.now();

    io.to(room.id).emit('player:state', {
      playback: getEffectivePlayback(room.playback),
      reason: 'seek',
      actor: sender,
      actorId: socket.id,
      forceSeek: true,
    });
  });

  socket.on('player:dedicate', (payload = {}) => {
    const room = getAuthorizedRoom(payload);
    if (!room || !room.playback?.videoId) return;
    if (!allowEvent('dedicate', 5000, 8)) return;
    const sender = room.participants.get(socket.id)?.name || 'Someone';
    const text = String(payload.text || '').trim().slice(0, 120);

    room.playback.dedication = text
      ? { text, by: sender, timestamp: Date.now() }
      : null;
    room.lastActiveAt = Date.now();

    io.to(room.id).emit('player:dedication', {
      videoId: room.playback.videoId,
      dedication: room.playback.dedication,
    });
    if (text) {
      pushSystemMessage(room, `💌 ${sender} dedicated this song: "${text}"`);
    }
  });

  socket.on('player:ended', async (payload = {}) => {
    const room = getAuthorizedRoom(payload);
    if (!room) return;
    if (payload.videoId && room.playback.videoId !== payload.videoId) return;

    if (room.queue.length > 0) {
      const next = room.queue.shift();
      recordHistory(room, next.videoId, next.title, next.author);
      room.prefetchedNext = null;
      room.playback = {
        sourceType: next.sourceType || 'youtube',
        videoId: next.videoId,
        mediaUrl: next.mediaUrl || '',
        title: next.title,
        author: next.author,
        thumbnail: next.thumbnail,
        duration: next.duration,
        isPlaying: true,
        currentTime: 0,
        updatedAt: Date.now(),
        updatedBy: 'Auto-Queue',
      };
      io.to(room.id).emit('queue:updated', room.queue);
      io.to(room.id).emit('player:state', {
        playback: getEffectivePlayback(room.playback),
        reason: 'auto-next',
        actor: 'Auto-Queue',
        forceSeek: true,
        crossfade: payload.transition === 'crossfade',
      });
      pushSystemMessage(room, `Up next: "${next.title}"`);
    } else if (room.radioMode && room.playback.videoId && (!room.playback.sourceType || room.playback.sourceType === 'youtube')) {
      const prevPlayback = { ...room.playback };
      const prefetched =
        room.prefetchedNext &&
        room.prefetchedNext.forVideoId === prevPlayback.videoId &&
        room.prefetchedNext.track
          ? room.prefetchedNext.track
          : null;
      room.prefetchedNext = null;
      const radioTrack =
        prefetched || (await fetchSimilarTrack(prevPlayback, room.history || [], room.titleHistory || []));
      if (radioTrack && room.playback.videoId === prevPlayback.videoId) {
        recordHistory(room, radioTrack.videoId, radioTrack.title, radioTrack.author);
        room.playback = {
          sourceType: 'youtube',
          mediaUrl: '',
          ...radioTrack,
          isPlaying: true,
          currentTime: 0,
          updatedAt: Date.now(),
          updatedBy: 'Radio',
        };
        io.to(room.id).emit('player:state', {
          playback: getEffectivePlayback(room.playback),
          reason: 'radio-next',
          actor: 'Radio',
          forceSeek: true,
          crossfade: payload.transition === 'crossfade',
        });
        pushSystemMessage(room, `📻 Radio picked "${radioTrack.title}"`);
      }
    } else {
      room.prefetchedNext = null;
      room.playback.isPlaying = false;
      room.playback.updatedAt = Date.now();
      io.to(room.id).emit('player:state', {
        playback: getEffectivePlayback(room.playback),
        reason: 'ended',
        actor: 'System',
      });
    }
  });

  socket.on('room:radio', (payload = {}) => {
    const room = getAuthorizedRoom(payload);
    if (!room) return;
    room.radioMode = Boolean(payload.enabled);
    io.to(room.id).emit('room:settings', { radioMode: room.radioMode });
    const sender = room.participants.get(socket.id)?.name || 'Someone';
    pushSystemMessage(
      room,
      room.radioMode
        ? `${sender} turned Radio autoplay on 📻`
        : `${sender} turned Radio autoplay off`
    );
  });

  socket.on('room:crossfade', (payload = {}) => {
    const room = getAuthorizedRoom(payload);
    if (!room) return;
    const allowed = [0, 3, 6, 8];
    const sec = allowed.includes(Number(payload.seconds)) ? Number(payload.seconds) : 0;
    room.crossfadeSec = sec;
    io.to(room.id).emit('room:settings', { crossfadeSec: sec });
    const sender = room.participants.get(socket.id)?.name || 'Someone';
    pushSystemMessage(
      room,
      sec > 0
        ? `${sender} set Song Transitions to ${sec}s crossfade`
        : `${sender} turned Song Transitions off`
    );
  });

  socket.on('queue:prefetchNext', async (payload = {}) => {
    const room = getAuthorizedRoom(payload);
    if (!room || !room.playback?.videoId) return;
    if (room.playback.sourceType && room.playback.sourceType !== 'youtube') return;
    if (!allowEvent('prefetch_next', 3500, 4)) return;

    const currentVideoId = room.playback.videoId;
    if (payload.forVideoId && payload.forVideoId !== currentVideoId) return;

    if (room.queue.length > 0) {
      io.to(room.id).emit('player:nextPreview', {
        forVideoId: currentVideoId,
        track: room.queue[0],
        source: 'queue',
      });
      return;
    }

    if (!room.radioMode) return;
    if (room.prefetchedNext?.forVideoId === currentVideoId && room.prefetchedNext?.track) {
      socket.emit('player:nextPreview', {
        forVideoId: currentVideoId,
        track: room.prefetchedNext.track,
        source: 'radio',
      });
      return;
    }

    if (room._prefetchInFlightFor === currentVideoId) return;
    room._prefetchInFlightFor = currentVideoId;
    try {
      const prevPlayback = { ...room.playback };
      const radioTrack = await fetchSimilarTrack(prevPlayback, room.history || [], room.titleHistory || []);
      if (radioTrack && room.playback.videoId === currentVideoId && room.queue.length === 0) {
        room.prefetchedNext = { forVideoId: currentVideoId, track: radioTrack };
        io.to(room.id).emit('player:nextPreview', {
          forVideoId: currentVideoId,
          track: radioTrack,
          source: 'radio',
        });
      }
    } finally {
      if (room._prefetchInFlightFor === currentVideoId) {
        room._prefetchInFlightFor = null;
      }
    }
  });

  socket.on('sleep:set', (payload = {}) => {
    const room = getAuthorizedRoom(payload);
    if (!room) return;
    const mins = Number(payload.minutes || 0);
    const sender = room.participants.get(socket.id)?.name || 'Someone';
    if (!Number.isFinite(mins) || mins <= 0) {
      room.sleepEndsAt = null;
      io.to(room.id).emit('sleep:updated', { sleepEndsAt: null });
      pushSystemMessage(room, `${sender} cancelled the sleep timer`);
      return;
    }
    const clamped = Math.min(180, Math.round(mins));
    room.sleepEndsAt = Date.now() + clamped * 60 * 1000;
    io.to(room.id).emit('sleep:updated', { sleepEndsAt: room.sleepEndsAt });
    pushSystemMessage(room, `${sender} set a ${clamped}m sleep timer 🌙`);
  });

  socket.on('moment:send', (payload = {}) => {
    const room = getAuthorizedRoom(payload);
    if (!room) return;
    const type = payload.type === 'miss' ? 'miss' : 'hug';
    const sender = room.participants.get(socket.id)?.name || 'Someone';
    const burst = {
      id: makeId('mm'),
      type,
      sender,
      timestamp: Date.now(),
      particles: Array.from({ length: 16 }).map((_, i) => ({
        id: i,
        x: 6 + Math.random() * 88,
        drift: (Math.random() - 0.5) * 90,
        delay: Math.round(Math.random() * 550),
        duration: 1900 + Math.round(Math.random() * 1100),
        size: 18 + Math.round(Math.random() * 18),
        emoji:
          type === 'miss'
            ? ['💖', '🥺', '🤍', '✨', '❤️'][i % 5]
            : ['🤗', '🤍', '❤️', '🥰', '✨'][i % 5],
      })),
    };
    io.to(room.id).emit('moment:burst', burst);
    pushSystemMessage(
      room,
      type === 'miss' ? `${sender} misses you 💖` : `${sender} sent a warm hug 🤗`
    );
  });

  socket.on('queue:add', (payload = {}) => {
    const room = getAuthorizedRoom(payload);
    if (!room) return;
    if (!allowEvent('queue_add', 10 * 1000, 12)) return;
    if (room.queue.length >= MAX_QUEUE_SIZE) {
      socket.emit('room:error', { message: 'Queue is full (max 50 items).' });
      return;
    }
    const track = normalizeTrack(payload.track);
    if (!track) return;
    if (track.sourceType !== 'youtube') {
      const authToken = String(payload.adminToken || '').trim();
      if (!isValidAdminToken(authToken)) {
        logSecurityEvent('unauthorized_movie_load', { ip: socketIp, detail: `source=${track.sourceType}` });
        socket.emit('room:error', { message: 'Unlock admin mode to load movie links.' });
        return;
      }
    }
    const sender = room.participants.get(socket.id)?.name || 'Someone';

    const entry = {
      queueId: makeId('q'),
      ...track,
      addedBy: sender,
      addedAt: Date.now(),
    };
    room.queue.push(entry);
    room.prefetchedNext = null;
    room.lastActiveAt = Date.now();

    io.to(room.id).emit('queue:updated', room.queue);
    if (room.playback.videoId && room.queue[0]) {
      io.to(room.id).emit('player:nextPreview', {
        forVideoId: room.playback.videoId,
        track: room.queue[0],
        source: 'queue',
      });
    }
    pushSystemMessage(room, `${sender} queued "${track.title}"`);

    // Auto-start if nothing is currently loaded
    if (!room.playback.videoId) {
      const first = room.queue.shift();
      room.playback = {
        videoId: first.videoId,
        title: first.title,
        author: first.author,
        thumbnail: first.thumbnail,
        duration: first.duration,
        isPlaying: true,
        currentTime: 0,
        updatedAt: Date.now(),
        updatedBy: sender,
      };
      io.to(room.id).emit('queue:updated', room.queue);
      io.to(room.id).emit('player:state', {
        playback: getEffectivePlayback(room.playback),
        reason: 'load',
        actor: sender,
        forceSeek: true,
      });
    }
  });

  socket.on('queue:remove', (payload = {}) => {
    const room = getAuthorizedRoom(payload);
    if (!room) return;
    room.queue = room.queue.filter((item) => item.queueId !== payload.queueId);
    io.to(room.id).emit('queue:updated', room.queue);
    if (room.playback.videoId) {
      io.to(room.id).emit('player:nextPreview', {
        forVideoId: room.playback.videoId,
        track: room.queue[0] || null,
        source: room.queue[0] ? 'queue' : '',
      });
    }
  });

  socket.on('queue:playNext', async (payload = {}) => {
    const room = getAuthorizedRoom(payload);
    if (!room) return;
    if (!hasPlaybackAccess(room)) {
      denyPlaybackAccess(room);
      return;
    }
    const sender = room.participants.get(socket.id)?.name || 'Someone';

    if (room.queue.length === 0) {
      if (room.radioMode && room.playback.videoId) {
        const prefetched =
          room.prefetchedNext &&
          room.prefetchedNext.forVideoId === room.playback.videoId &&
          room.prefetchedNext.track
            ? room.prefetchedNext.track
            : null;
        room.prefetchedNext = null;
        const radioTrack =
          prefetched || (await fetchSimilarTrack(room.playback, room.history || [], room.titleHistory || []));
        if (!radioTrack) return;
        recordHistory(room, radioTrack.videoId, radioTrack.title, radioTrack.author);
        room.playback = {
          ...radioTrack,
          isPlaying: true,
          currentTime: 0,
          updatedAt: Date.now(),
          updatedBy: sender,
        };
        io.to(room.id).emit('player:state', {
          playback: getEffectivePlayback(room.playback),
          reason: 'radio-next',
          actor: sender,
          forceSeek: true,
        });
        pushSystemMessage(room, `📻 ${sender} skipped to Radio: "${radioTrack.title}"`);
      }
      return;
    }

    let next = null;
    if (payload.queueId) {
      const idx = room.queue.findIndex((item) => item.queueId === payload.queueId);
      if (idx !== -1) {
        [next] = room.queue.splice(idx, 1);
      }
    } else {
      next = room.queue.shift();
    }
    if (!next) return;

    recordHistory(room, next.videoId, next.title, next.author);
    room.prefetchedNext = null;
    room.playback = {
      sourceType: next.sourceType || 'youtube',
      videoId: next.videoId,
      mediaUrl: next.mediaUrl || '',
      title: next.title,
      author: next.author,
      thumbnail: next.thumbnail,
      duration: next.duration,
      isPlaying: true,
      currentTime: 0,
      updatedAt: Date.now(),
      updatedBy: sender,
    };
    io.to(room.id).emit('queue:updated', room.queue);
    io.to(room.id).emit('player:state', {
      playback: getEffectivePlayback(room.playback),
      reason: 'next',
      actor: sender,
      forceSeek: true,
    });
    pushSystemMessage(room, `${sender} skipped to "${next.title}"`);
  });

  socket.on('chat:send', (payload = {}) => {
    const room = getAuthorizedRoom(payload);
    if (!room) return;
    if (!allowEvent('chat_send', 5 * 1000, 15)) return;
    const text = String(payload.text || '').trim().slice(0, 500);
    if (!text) return;
    const participant = room.participants.get(socket.id);
    const sender = participant?.name || 'Guest';

    const wasTyping = Boolean(participant?.isTyping);
    if (participant) participant.isTyping = false;
    room.lastActiveAt = Date.now();

    const replyTo =
      payload.replyTo && payload.replyTo.id && payload.replyTo.text
        ? {
            id: String(payload.replyTo.id),
            sender: sanitizeName(payload.replyTo.sender),
            text: String(payload.replyTo.text).slice(0, 120),
          }
        : null;

    const msg = {
      id: makeId('msg'),
      type: 'chat',
      sender,
      senderId: socket.id,
      text,
      replyTo,
      reactions: {},
      timestamp: Date.now(),
    };
    room.messages.push(msg);
    if (room.messages.length > MAX_MESSAGES) {
      room.messages.splice(0, room.messages.length - MAX_MESSAGES);
    }

    io.to(room.id).emit('chat:message', msg);
    if (wasTyping) {
      socket.to(room.id).emit('chat:typing', {
        id: socket.id,
        name: sender,
        isTyping: false,
      });
    }
  });

  socket.on('chat:react', (payload = {}) => {
    const room = getAuthorizedRoom(payload);
    if (!room) return;
    const allowed = ['❤️', '😂', '🥺', '🔥', '✨'];
    const emoji = allowed.includes(payload.emoji) ? payload.emoji : '❤️';
    const msg = room.messages.find((m) => m.id === payload.messageId && m.type === 'chat');
    if (!msg) return;
    const sender = room.participants.get(socket.id)?.name || 'Guest';

    if (!msg.reactions) msg.reactions = {};
    const list = Array.isArray(msg.reactions[emoji]) ? msg.reactions[emoji] : [];
    const idx = list.indexOf(sender);
    if (idx !== -1) {
      list.splice(idx, 1);
    } else {
      list.push(sender);
    }
    if (list.length === 0) {
      delete msg.reactions[emoji];
    } else {
      msg.reactions[emoji] = list;
    }

    io.to(room.id).emit('chat:reaction', {
      messageId: msg.id,
      reactions: msg.reactions,
    });
  });

  socket.on('chat:typing', (payload = {}) => {
    const room = getAuthorizedRoom(payload);
    if (!room) return;
    const participant = room.participants.get(socket.id);
    if (!participant) return;
    const typing = Boolean(payload.isTyping);
    if (participant.isTyping === typing) return;
    participant.isTyping = typing;
    socket.to(room.id).emit('chat:typing', {
      id: socket.id,
      name: participant.name,
      isTyping: typing,
    });
  });

  socket.on('reaction:send', (payload = {}) => {
    const room = getAuthorizedRoom(payload);
    if (!room) return;
    // Allow generous rate for press-and-hold heart stream while blocking floods
    if (!allowEvent('reaction', 2 * 1000, 20)) return;
    const allowed = ['❤️', '🔥', '🥹', '🎧', '✨'];
    const emoji = allowed.includes(payload.emoji) ? payload.emoji : '❤️';
    const sender = room.participants.get(socket.id)?.name || 'Someone';

    io.to(room.id).emit('reaction:burst', {
      id: makeId('rx'),
      emoji,
      sender,
      x: 12 + Math.random() * 76,
      drift: (Math.random() - 0.5) * 70,
      scale: 0.9 + Math.random() * 0.45,
      duration: 2100 + Math.round(Math.random() * 700),
      timestamp: Date.now(),
    });
  });

  socket.on('sync:request', () => {
    if (!activeRoomId) return;
    const room = rooms.get(activeRoomId);
    if (!room) return;
    socket.emit('player:state', {
      playback: getEffectivePlayback(room.playback),
      reason: 'resync',
      actor: 'System',
      forceSeek: true,
    });
  });

  // -------------------------------------------------------------------------
  // Admin-Only WebRTC Live Voice Signaling (Strictly verified by admin token)
  // -------------------------------------------------------------------------
  function getVoiceIceServers() {
    const servers = [
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'stun:stun1.l.google.com:19302' },
    ];
    if (process.env.TURN_URL) {
      servers.push({
        urls: String(process.env.TURN_URL).trim(),
        username: String(process.env.TURN_USERNAME || '').trim(),
        credential: String(process.env.TURN_CREDENTIAL || '').trim(),
      });
    }
    return servers;
  }

  function authorizeVoice(payload = {}) {
    const room = getAuthorizedRoom(payload);
    if (!room) return null;
    const token = String(payload.adminToken || '').trim();
    if (!isValidAdminToken(token)) {
      logSecurityEvent('unauthorized_voice_attempt', { ip: socketIp, detail: room.id });
      socket.emit('room:error', { message: 'Unlock admin mode to use live voice.' });
      return null;
    }
    if (!room.voicePeers) room.voicePeers = new Map();
    return room;
  }

  socket.on('voice:join', (payload = {}) => {
    const room = authorizeVoice(payload);
    if (!room) return;
    if (room.voicePeers.size >= 4 && !room.voicePeers.has(socket.id)) {
      socket.emit('room:error', { message: 'Voice room is full.' });
      return;
    }
    const sender = room.participants.get(socket.id)?.name || 'Guest';
    const existingPeers = Array.from(room.voicePeers.values()).filter((p) => p.id !== socket.id);

    room.voicePeers.set(socket.id, { id: socket.id, name: sender, muted: false });

    socket.emit('voice:peers', {
      peers: existingPeers,
      iceServers: getVoiceIceServers(),
    });
    for (const peer of existingPeers) {
      io.to(peer.id).emit('voice:peer-joined', {
        id: socket.id,
        name: sender,
        muted: false,
      });
    }
    pushSystemMessage(room, `🎙️ ${sender} joined live voice`);
  });

  socket.on('voice:offer', (payload = {}) => {
    const room = authorizeVoice(payload);
    if (!room || !payload.targetId || !payload.sdp) return;
    if (!room.voicePeers.has(socket.id) || !room.voicePeers.has(payload.targetId)) return;
    const sender = room.participants.get(socket.id)?.name || 'Guest';
    io.to(payload.targetId).emit('voice:offer', {
      fromId: socket.id,
      fromName: sender,
      sdp: payload.sdp,
    });
  });

  socket.on('voice:answer', (payload = {}) => {
    const room = authorizeVoice(payload);
    if (!room || !payload.targetId || !payload.sdp) return;
    if (!room.voicePeers.has(socket.id) || !room.voicePeers.has(payload.targetId)) return;
    io.to(payload.targetId).emit('voice:answer', {
      fromId: socket.id,
      sdp: payload.sdp,
    });
  });

  socket.on('voice:ice', (payload = {}) => {
    const room = authorizeVoice(payload);
    if (!room || !payload.targetId || !payload.candidate) return;
    if (!room.voicePeers.has(socket.id) || !room.voicePeers.has(payload.targetId)) return;
    io.to(payload.targetId).emit('voice:ice', {
      fromId: socket.id,
      candidate: payload.candidate,
    });
  });

  socket.on('voice:mute', (payload = {}) => {
    const room = authorizeVoice(payload);
    if (!room) return;
    const entry = room.voicePeers.get(socket.id);
    if (!entry) return;
    entry.muted = Boolean(payload.muted);
    for (const peer of room.voicePeers.values()) {
      if (peer.id !== socket.id) {
        io.to(peer.id).emit('voice:peer-mute', { id: socket.id, muted: entry.muted });
      }
    }
  });

  socket.on('voice:leave', (payload = {}) => {
    const room = getAuthorizedRoom(payload);
    if (!room || !room.voicePeers?.has(socket.id)) return;
    const sender = room.participants.get(socket.id)?.name || 'Guest';
    room.voicePeers.delete(socket.id);
    for (const peer of room.voicePeers.values()) {
      io.to(peer.id).emit('voice:peer-left', { id: socket.id });
    }
    pushSystemMessage(room, `${sender} left live voice`);
  });

  // -------------------------------------------------------------------------
  // Admin-Only Live FaceTime-Style Screen Drawing (Auto-Fade Glowing Strokes)
  // -------------------------------------------------------------------------
  const ALLOWED_DRAW_COLORS = new Set(['#fb7185', '#38bdf8', '#facc15', '#34d399', '#f8fafc']);

  socket.on('draw:stroke', (payload = {}) => {
    const room = getAuthorizedRoom(payload);
    if (!room) return;
    if (!isValidAdminToken(String(payload.adminToken || '').trim())) return;
    if (!allowEvent('draw_stroke', 2000, 140)) return;
    const x = Number(payload.x);
    const y = Number(payload.y);
    const strokeId = String(payload.strokeId || '').trim().slice(0, 40);
    if (!strokeId || !Number.isFinite(x) || !Number.isFinite(y)) return;
    const color = ALLOWED_DRAW_COLORS.has(payload.color) ? payload.color : '#fb7185';
    const sender = room.participants.get(socket.id)?.name || '';

    socket.to(room.id).emit('draw:stroke', {
      strokeId,
      x: Math.min(1, Math.max(0, x)),
      y: Math.min(1, Math.max(0, y)),
      color,
      width: Math.min(8, Math.max(2, Number(payload.width) || 4)),
      isStart: Boolean(payload.isStart),
      isEnd: Boolean(payload.isEnd),
      sender,
    });
  });

  socket.on('draw:clear', (payload = {}) => {
    const room = getAuthorizedRoom(payload);
    if (!room) return;
    if (!isValidAdminToken(String(payload.adminToken || '').trim())) return;
    io.to(room.id).emit('draw:clear');
  });

  socket.on('disconnect', () => {
    leaveCurrentRoom({ isDisconnect: true });
  });
});

// ---------------------------------------------------------------------------
// Serve Built React Frontend + SPA Fallback
// ---------------------------------------------------------------------------
if (fs.existsSync(DIST_DIR)) {
  app.use(express.static(DIST_DIR));
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api/') || req.path.startsWith('/socket.io')) return next();
    res.sendFile(path.join(DIST_DIR, 'index.html'));
  });
} else {
  app.get('/', (_req, res) => {
    res.send('<h1>A2Sync Server Running</h1><p>Run <code>npm run build</code> to serve the web app.</p>');
  });
}

server.listen(PORT, '0.0.0.0', () => {
  console.log(`✨ A2Sync server listening on http://localhost:${PORT}`);
});
