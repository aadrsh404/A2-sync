/**
 * iOS Lock Screen & Control Center Media Session integration.
 * Uses navigator.mediaSession with A2Sync logo artwork and play/pause/seek handlers.
 */
export function updateMediaSessionMetadata({ title, author, thumbnail, isPlaying }) {
  if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
  try {
    const origin = window.location.origin;
    const logoUrl = `${origin}/logo.png`;
    const artwork = [];

    if (thumbnail && thumbnail.startsWith('http')) {
      artwork.push({ src: thumbnail, sizes: '480x360', type: 'image/jpeg' });
    }
    artwork.push(
      { src: logoUrl, sizes: '192x192', type: 'image/png' },
      { src: logoUrl, sizes: '512x512', type: 'image/png' }
    );

    if (typeof window.MediaMetadata === 'function') {
      navigator.mediaSession.metadata = new window.MediaMetadata({
        title: title || 'A2Sync Live Room',
        artist: author ? `${author} • A2Sync` : 'Aadu & Anshi',
        album: 'A2Sync — Built by Aadu & Anshi',
        artwork,
      });
    }

    navigator.mediaSession.playbackState = isPlaying ? 'playing' : 'paused';
  } catch {
    // Ignore unsupported Safari edge cases
  }
}

export function updateMediaSessionPosition({ duration, position, playbackRate = 1 }) {
  if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
  if (typeof navigator.mediaSession.setPositionState !== 'function') return;
  if (!Number.isFinite(duration) || duration <= 0) return;

  try {
    const clamped = Math.max(0, Math.min(duration, Number(position) || 0));
    navigator.mediaSession.setPositionState({
      duration,
      playbackRate,
      position: clamped,
    });
  } catch {
    // Ignore invalid position errors during video transitions
  }
}

export function registerMediaSessionHandlers({ onPlay, onPause, onSeekTo, onNextTrack }) {
  if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return () => {};
  const handlers = [
    ['play', onPlay],
    ['pause', onPause],
    [
      'seekto',
      (details) => {
        if (details && Number.isFinite(details.seekTime)) {
          onSeekTo?.(details.seekTime);
        }
      },
    ],
    ['nexttrack', onNextTrack],
  ];

  handlers.forEach(([action, fn]) => {
    try {
      navigator.mediaSession.setActionHandler(action, fn || null);
    } catch {
      // Unsupported action
    }
  });

  return () => {
    handlers.forEach(([action]) => {
      try {
        navigator.mediaSession.setActionHandler(action, null);
      } catch {
        // Ignore
      }
    });
  };
}
