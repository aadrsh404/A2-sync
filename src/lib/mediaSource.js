/**
 * Detects and normalizes movie/video URLs for A2Sync Movie Mode.
 * Supports: YouTube, direct MP4/WebM/MOV, HLS (.m3u8), Google Drive links, and embed URLs.
 */
import { extractYouTubeId } from './youtube.js';

export function isValidHttpUrl(raw) {
  try {
    const u = new URL(String(raw || '').trim());
    return u.protocol === 'https:' || u.protocol === 'http:';
  } catch {
    return false;
  }
}

export function resolveMovieInput(rawUrl, customTitle = '') {
  const urlStr = String(rawUrl || '').trim();
  if (!urlStr) return null;

  // 1) YouTube link or ID
  const ytId = extractYouTubeId(urlStr);
  if (ytId) {
    return {
      sourceType: 'youtube',
      videoId: ytId,
      mediaUrl: '',
      title: customTitle.trim() || `YouTube Video (${ytId})`,
      author: 'YouTube',
      thumbnail: `https://i.ytimg.com/vi/${ytId}/hqdefault.jpg`,
    };
  }

  if (!isValidHttpUrl(urlStr)) return null;
  const parsed = new URL(urlStr);
  const host = parsed.hostname.toLowerCase();
  const path = parsed.pathname.toLowerCase();

  // 2) Direct video files
  if (/\.(mp4|webm|mov|m4v|ogv)(\?.*)?$/i.test(path)) {
    return {
      sourceType: 'video',
      videoId: `vid_${hashShort(urlStr)}`,
      mediaUrl: urlStr,
      title: customTitle.trim() || extractTitleFromPath(parsed.pathname) || 'Movie Night',
      author: 'Direct Video',
      thumbnail: '/logo.png',
    };
  }

  // 3) HLS streaming playlists (.m3u8)
  if (/\.m3u8(\?.*)?$/i.test(path)) {
    return {
      sourceType: 'hls',
      videoId: `hls_${hashShort(urlStr)}`,
      mediaUrl: urlStr,
      title: customTitle.trim() || 'Live Stream / Movie',
      author: 'HLS Stream',
      thumbnail: '/logo.png',
    };
  }

  // 4) Google Drive share links -> auto-convert to /preview embed!
  if (host.includes('drive.google.com')) {
    const fileMatch = urlStr.match(/\/file\/d\/([a-zA-Z0-9_-]+)/);
    const idParam = parsed.searchParams.get('id');
    const driveId = fileMatch?.[1] || idParam;
    if (driveId) {
      return {
        sourceType: 'embed',
        videoId: `drv_${driveId}`,
        mediaUrl: `https://drive.google.com/file/d/${driveId}/preview`,
        title: customTitle.trim() || 'Google Drive Movie',
        author: 'Google Drive',
        thumbnail: '/logo.png',
      };
    }
  }

  // 5) Vimeo links -> auto-convert to player embed
  if (host.includes('vimeo.com') && !host.includes('player.vimeo.com')) {
    const m = parsed.pathname.match(/\/(\d+)/);
    if (m?.[1]) {
      return {
        sourceType: 'embed',
        videoId: `vm_${m[1]}`,
        mediaUrl: `https://player.vimeo.com/video/${m[1]}`,
        title: customTitle.trim() || 'Vimeo Video',
        author: 'Vimeo',
        thumbnail: '/logo.png',
      };
    }
  }

  // 6) Any other HTTPS/HTTP iframe embed player URL
  return {
    sourceType: 'embed',
    videoId: `emb_${hashShort(urlStr)}`,
    mediaUrl: urlStr,
    title: customTitle.trim() || host.replace(/^www\./, ''),
    author: 'Embed Player',
    thumbnail: '/logo.png',
  };
}

function hashShort(str) {
  let h = 0;
  for (let i = 0; i < str.length; i++) {
    h = (Math.imul(31, h) + str.charCodeAt(i)) | 0;
  }
  return Math.abs(h).toString(36).slice(0, 10);
}

function extractTitleFromPath(pathname) {
  try {
    const last = decodeURIComponent(pathname.split('/').filter(Boolean).pop() || '');
    return last.replace(/\.(mp4|webm|mov|m4v|ogv)$/i, '').replace(/[._-]+/g, ' ').trim();
  } catch {
    return '';
  }
}
