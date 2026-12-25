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

const app = express();
app.use(cors({ origin: '*' }));
app.use(express.json());

// Always serve public assets like logo.png and manifest.json even before build
if (fs.existsSync(PUBLIC_DIR)) {
  app.use(express.static(PUBLIC_DIR));
}

const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: '*',
    methods: ['GET', 'POST'],
  },
  pingInterval: 10000,
  pingTimeout: 15000,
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
    videoId: 'cNGjD0VG4R8',
    title: 'Arijit Singh - Tum Hi Ho (Aashiqui 2)',
    author: 'T-Series',
    duration: '4:22',
    thumbnail: 'https://i.ytimg.com/vi/cNGjD0VG4R8/hqdefault.jpg',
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
      radioMode: true,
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
    sleepEndsAt: room.sleepEndsAt || null,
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

function scoreLrclibCandidate(item, cleanTitle, cleanAuthor, rawTitleLower, targetDuration) {
  if (!item) return -9999;
  const hasSynced = Boolean(item.syncedLyrics && item.syncedLyrics.trim().length > 20);
  const hasPlain = Boolean(item.plainLyrics && item.plainLyrics.trim().length > 20);
  if (!hasSynced && !hasPlain) return -9999;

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
  const itemDur = Number(item.duration || 0);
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

  allMatches.sort(
    (a, b) =>
      scoreLrclibCandidate(b, title, author, rawTitleLower, targetDuration) -
      scoreLrclibCandidate(a, title, author, rawTitleLower, targetDuration)
  );

  const best = allMatches[0];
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

function recordHistory(room, videoId) {
  if (!videoId) return;
  room.history = [videoId, ...(room.history || []).filter((id) => id !== videoId)].slice(0, 30);
}

async function fetchSimilarTrack(playback, history = []) {
  const { title, author } = cleanSongQuery(playback?.title, playback?.author);
  const blocked = new Set([...history, playback?.videoId].filter(Boolean));
  const queries = [
    title ? `${title} romantic song mix` : '',
    author && author.length < 30 ? `${author} romantic songs` : '',
    'Arijit Singh romantic songs',
    'Hindi lofi romantic songs',
  ].filter(Boolean);

  for (const q of queries) {
    try {
      const items = await searchYouTubeInnertube(q);
      const pick = items.find(
        (it) =>
          it.videoId &&
          !blocked.has(it.videoId) &&
          !/jukebox|mashup|1 hour|2 hour|nonstop|playlist/i.test(it.title)
      );
      if (pick) return pick;
      const fallbackPick = items.find((it) => it.videoId && !blocked.has(it.videoId));
      if (fallbackPick) return fallbackPick;
    } catch {
      // Try next query
    }
  }

  return CURATED_FALLBACK_TRACKS.find((t) => !blocked.has(t.videoId)) || CURATED_FALLBACK_TRACKS[0];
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
// Discreet Admin / Private Mode Unlock (Server-Side Hash Verification)
// ---------------------------------------------------------------------------
const ADMIN_SALT = 'a2sync_v1_salt';
const DEFAULT_ADMIN_HASH = '62f76d2b2c73e0f8ef1dc93c88f66caf458fb03d6f8d2fff3026369ef509027a';
const ADMIN_TOKENS = new Set();
const PIN_ATTEMPTS = new Map();

function hashAdminPin(pin) {
  return crypto.createHash('sha256').update(`${ADMIN_SALT}:${String(pin || '').trim()}`).digest('hex');
}

function verifyAdminPin(rawPin) {
  const pin = String(rawPin || '').trim();
  if (!pin) return false;
  const expectedHex = process.env.ADMIN_PASSCODE
    ? hashAdminPin(process.env.ADMIN_PASSCODE)
    : DEFAULT_ADMIN_HASH;
  const actualBuf = Buffer.from(hashAdminPin(pin), 'hex');
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  if (actualBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(actualBuf, expectedBuf);
}

function getAdminPayload() {
  return {
    ok: true,
    brandCredit: 'Built by Aadu & Anshi',
    profiles: ['Aadu', 'Anshi'],
  };
}

app.post('/api/admin/unlock', (req, res) => {
  const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown')
    .split(',')[0]
    .trim();
  const now = Date.now();
  const rec = PIN_ATTEMPTS.get(ip) || { count: 0, resetAt: now + 60000 };
  if (now > rec.resetAt) {
    rec.count = 0;
    rec.resetAt = now + 60000;
  }
  if (rec.count >= 12) {
    return res.status(429).json({ ok: false, error: 'Too many attempts. Wait a minute.' });
  }

  const pin = String(req.body?.pin || '').trim();
  if (!verifyAdminPin(pin)) {
    rec.count += 1;
    PIN_ATTEMPTS.set(ip, rec);
    return res.status(401).json({ ok: false, error: 'Incorrect PIN' });
  }

  PIN_ATTEMPTS.delete(ip);
  const token = crypto.randomBytes(24).toString('hex');
  ADMIN_TOKENS.add(token);
  if (ADMIN_TOKENS.size > 500) {
    const oldest = ADMIN_TOKENS.values().next().value;
    ADMIN_TOKENS.delete(oldest);
  }
  res.json({ ...getAdminPayload(), token });
});

app.get('/api/admin/verify', (req, res) => {
  const token = String(req.query.token || '').trim();
  if (!token || !ADMIN_TOKENS.has(token)) {
    return res.json({ ok: false });
  }
  res.json(getAdminPayload());
});

app.get('/api/admin/stats', (req, res) => {
  const authHeader = String(req.headers.authorization || '');
  const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  const token = bearer || String(req.query.token || '').trim();
  if (!token || !ADMIN_TOKENS.has(token)) {
    return res.status(401).json({ ok: false, error: 'Unauthorized' });
  }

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
  });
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

app.get('/api/lyrics', async (req, res) => {
  try {
    const title = String(req.query.title || '').trim();
    const artist = String(req.query.artist || '').trim();
    const duration = Number(req.query.duration || 0);
    if (!title) return res.json({ found: false, lines: [], plainLyrics: '', synced: false });
    const data = await fetchLyricsFromLrclib(title, artist, duration);
    res.json(data);
  } catch {
    res.json({ found: false, lines: [], plainLyrics: '', synced: false });
  }
});

app.get('/api/suggest', async (req, res) => {
  try {
    const q = String(req.query.q || '').trim();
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

app.get('/api/search', async (req, res) => {
  try {
    const q = String(req.query.q || '').trim();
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
  } catch (err) {
    res.status(500).json({ error: 'Search failed', details: err.message, items: [] });
  }
});

app.get('/api/oembed', async (req, res) => {
  const raw = String(req.query.url || req.query.id || '').trim();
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
  res.json({
    exists: true,
    id: room.id,
    participantCount: room.participants.size,
    participants: serializeParticipants(room).map((p) => p.name),
    hasTrack: Boolean(room.playback.videoId),
  });
});

// ---------------------------------------------------------------------------
// Socket.IO Real-Time Sync Engine
// ---------------------------------------------------------------------------
io.on('connection', (socket) => {
  let activeRoomId = null;

  function leaveCurrentRoom() {
    if (!activeRoomId) return;
    const room = rooms.get(activeRoomId);
    if (room) {
      const leaving = room.participants.get(socket.id);
      room.participants.delete(socket.id);
      socket.leave(activeRoomId);
      if (leaving) {
        io.to(activeRoomId).emit('room:participants', serializeParticipants(room));
        pushSystemMessage(room, `${leaving.name} left the room.`);
      }
      if (room.participants.size === 0) {
        room.emptyAt = Date.now();
      }
    }
    activeRoomId = null;
  }

  function joinRoomInternal(roomId, name, isCreate = false) {
    leaveCurrentRoom();
    const existed = rooms.has(normalizeRoomCode(roomId));
    const room = getOrCreateRoom(roomId);
    const cleanName = sanitizeName(name);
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

    if (isCreate || !existed) {
      adminStats.totalRoomsCreated += 1;
    }
    adminStats.totalJoins += 1;
    logActivity({
      type: isCreate ? 'create' : 'join',
      roomId: room.id,
      name: cleanName,
      detail: isCreate ? 'Created room' : 'Joined room',
      device,
    });

    socket.emit('room:joined', {
      room: serializeRoom(room),
      self: { id: socket.id, name: cleanName },
      serverTime: Date.now(),
    });

    socket.to(room.id).emit('room:participants', serializeParticipants(room));
    pushSystemMessage(room, `${cleanName} joined the live sync.`);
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
    const code = generateRoomCode();
    joinRoomInternal(code, payload.name || 'Host', true);
  });

  socket.on('room:join', (payload = {}) => {
    const code = normalizeRoomCode(payload.roomId);
    if (!code) {
      socket.emit('room:error', { message: 'Please enter a valid room code.' });
      return;
    }
    joinRoomInternal(code, payload.name || 'Guest', false);
  });

  socket.on('room:leave', () => {
    leaveCurrentRoom();
    socket.emit('room:left');
  });

  socket.on('player:load', (payload = {}) => {
    const room = rooms.get(activeRoomId || normalizeRoomCode(payload.roomId));
    if (!room) return;
    const participant = room.participants.get(socket.id);
    const sender = participant?.name || 'Someone';
    const track = normalizeTrack(payload.track);
    if (!track) return;
    if (track.sourceType !== 'youtube') {
      const authToken = String(payload.adminToken || '').trim();
      if (!authToken || !ADMIN_TOKENS.has(authToken)) {
        socket.emit('room:error', { message: 'Unlock admin mode to load movie links.' });
        return;
      }
    }

    recordHistory(room, track.videoId);
    room.playback = {
      ...track,
      isPlaying: track.sourceType === 'embed' ? true : payload.autoplay !== false,
      currentTime: 0,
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
    const room = rooms.get(activeRoomId || normalizeRoomCode(payload.roomId));
    if (!room || !room.playback.videoId) return;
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
    const room = rooms.get(activeRoomId || normalizeRoomCode(payload.roomId));
    if (!room || !room.playback.videoId) return;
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
    const room = rooms.get(activeRoomId || normalizeRoomCode(payload.roomId));
    if (!room || !room.playback.videoId) return;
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

  socket.on('player:ended', async (payload = {}) => {
    const room = rooms.get(activeRoomId || normalizeRoomCode(payload.roomId));
    if (!room) return;
    if (payload.videoId && room.playback.videoId !== payload.videoId) return;

    if (room.queue.length > 0) {
      const next = room.queue.shift();
      recordHistory(room, next.videoId);
      room.playback = {
        videoId: next.videoId,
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
      });
      pushSystemMessage(room, `Up next: "${next.title}"`);
    } else if (room.radioMode && room.playback.videoId) {
      const prevPlayback = { ...room.playback };
      const radioTrack = await fetchSimilarTrack(prevPlayback, room.history || []);
      if (radioTrack && room.playback.videoId === prevPlayback.videoId) {
        recordHistory(room, radioTrack.videoId);
        room.playback = {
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
        });
        pushSystemMessage(room, `📻 Radio picked "${radioTrack.title}"`);
      }
    } else {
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
    const room = rooms.get(activeRoomId || normalizeRoomCode(payload.roomId));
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

  socket.on('sleep:set', (payload = {}) => {
    const room = rooms.get(activeRoomId || normalizeRoomCode(payload.roomId));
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
    const room = rooms.get(activeRoomId || normalizeRoomCode(payload.roomId));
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
    const room = rooms.get(activeRoomId || normalizeRoomCode(payload.roomId));
    if (!room) return;
    const track = normalizeTrack(payload.track);
    if (!track) return;
    if (track.sourceType !== 'youtube') {
      const authToken = String(payload.adminToken || '').trim();
      if (!authToken || !ADMIN_TOKENS.has(authToken)) {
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
    room.lastActiveAt = Date.now();

    io.to(room.id).emit('queue:updated', room.queue);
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
    const room = rooms.get(activeRoomId || normalizeRoomCode(payload.roomId));
    if (!room) return;
    room.queue = room.queue.filter((item) => item.queueId !== payload.queueId);
    io.to(room.id).emit('queue:updated', room.queue);
  });

  socket.on('queue:playNext', async (payload = {}) => {
    const room = rooms.get(activeRoomId || normalizeRoomCode(payload.roomId));
    if (!room) return;
    const sender = room.participants.get(socket.id)?.name || 'Someone';

    if (room.queue.length === 0) {
      if (room.radioMode && room.playback.videoId) {
        const radioTrack = await fetchSimilarTrack(room.playback, room.history || []);
        if (!radioTrack) return;
        recordHistory(room, radioTrack.videoId);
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

    recordHistory(room, next.videoId);
    room.playback = {
      videoId: next.videoId,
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
    const room = rooms.get(activeRoomId || normalizeRoomCode(payload.roomId));
    if (!room) return;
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
    const room = rooms.get(activeRoomId || normalizeRoomCode(payload.roomId));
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
    const room = rooms.get(activeRoomId || normalizeRoomCode(payload.roomId));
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
    const room = rooms.get(activeRoomId || normalizeRoomCode(payload.roomId));
    if (!room) return;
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

  socket.on('disconnect', () => {
    leaveCurrentRoom();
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
