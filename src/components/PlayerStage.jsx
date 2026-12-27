import React, { useEffect, useRef, useState } from 'react';
import {
  Play,
  Pause,
  SkipForward,
  Volume2,
  Disc3,
  Headphones,
  RefreshCw,
  Heart,
  Music2,
  Moon,
  Radio,
  Sun,
} from 'lucide-react';
import { formatTime, getThumbnailUrl, loadYouTubeAPI } from '../lib/youtube';
import {
  registerMediaSessionHandlers,
  updateMediaSessionMetadata,
  updateMediaSessionPosition,
} from '../lib/mediaSession';

const STARTER_VIBES = [
  {
    videoId: 'Umqb9KENgmk',
    label: 'Tum Hi Ho',
    title: 'Arijit Singh - Tum Hi Ho (Aashiqui 2)',
    author: 'T-Series',
    duration: '4:28',
    thumbnail: 'https://i.ytimg.com/vi/Umqb9KENgmk/hqdefault.jpg',
  },
  {
    videoId: '2Vv-BfVoq4g',
    label: 'Perfect',
    title: 'Ed Sheeran - Perfect (Official Music Video)',
    author: 'Ed Sheeran',
    duration: '4:40',
    thumbnail: 'https://i.ytimg.com/vi/2Vv-BfVoq4g/hqdefault.jpg',
  },
  {
    videoId: '450p7goxZqg',
    label: 'All of Me',
    title: 'John Legend - All of Me',
    author: 'John Legend',
    duration: '5:08',
    thumbnail: 'https://i.ytimg.com/vi/450p7goxZqg/hqdefault.jpg',
  },
  {
    videoId: '4xDzrJKXOOY',
    label: 'Late Night Lofi',
    title: 'synthwave radio — beats to chill/game to',
    author: 'Lofi Girl',
    duration: 'Live',
    thumbnail: 'https://i.ytimg.com/vi/4xDzrJKXOOY/hqdefault.jpg',
  },
];

const QUICK_REACTIONS = ['❤️', '🔥', '🥹', '🎧', '✨'];
const SLEEP_OPTIONS = [15, 30, 60];

export default function PlayerStage({
  playback,
  playbackVersion,
  clockOffset,
  selfId,
  participants,
  adminUnlocked,
  queueCount,
  radioMode,
  sleepEndsAt,
  ambientLight,
  vibeMode,
  reactions,
  moments,
  onPlayEmit,
  onPauseEmit,
  onSeekEmit,
  onEndedEmit,
  onNextEmit,
  onToggleRadio,
  onSetSleepTimer,
  onToggleAmbient,
  onResync,
  onLoadStarter,
  onReaction,
  onMoment,
  onToggleVibe,
  onTimeTick,
  onDurationChange,
}) {
  const hostRef = useRef(null);
  const videoElRef = useRef(null);
  const embedRef = useRef(null);
  const hlsRef = useRef(null);
  const playerRef = useRef(null);
  const readyRef = useRef(false);
  const suppressEmitRef = useRef(false);
  const currentVideoIdRef = useRef(null);
  const playbackRef = useRef(playback);
  const clockOffsetRef = useRef(clockOffset);
  const callbacksRef = useRef({ onPlayEmit, onPauseEmit, onEndedEmit });
  const unlockTimerRef = useRef(null);
  const sleepMenuRef = useRef(null);

  callbacksRef.current = { onPlayEmit, onPauseEmit, onEndedEmit };

  const [playerReady, setPlayerReady] = useState(false);
  const [needsUnlock, setNeedsUnlock] = useState(false);
  const [localTime, setLocalTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [isDragging, setIsDragging] = useState(false);
  const [localPlaying, setLocalPlaying] = useState(false);
  const [sleepMenuOpen, setSleepMenuOpen] = useState(false);
  const [sleepRemaining, setSleepRemaining] = useState(0);

  playbackRef.current = playback;
  clockOffsetRef.current = clockOffset;

  useEffect(() => {
    function handleOutside(e) {
      if (sleepMenuRef.current && !sleepMenuRef.current.contains(e.target)) {
        setSleepMenuOpen(false);
      }
    }
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('touchstart', handleOutside);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('touchstart', handleOutside);
    };
  }, []);

  // Live countdown for Sleep Timer
  useEffect(() => {
    if (!sleepEndsAt) {
      setSleepRemaining(0);
      return;
    }
    const tick = () => {
      const rem = Math.max(0, Math.floor((sleepEndsAt - (Date.now() + clockOffsetRef.current)) / 1000));
      setSleepRemaining(rem);
    };
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [sleepEndsAt]);

  function computeTargetTime(pb) {
    if (!pb || !pb.videoId) return 0;
    if (!pb.isPlaying) return Math.max(0, Number(pb.currentTime || 0));
    const serverNow = Date.now() + clockOffsetRef.current;
    const elapsed = Math.max(0, (serverNow - Number(pb.serverTime || serverNow)) / 1000);
    return Math.max(0, Number(pb.currentTime || 0) + elapsed);
  }

  function applyRemoteState(pb, { forceSeek = false } = {}) {
    const player = playerRef.current;
    if (!player || !readyRef.current || !pb?.videoId) return;

    const targetTime = computeTargetTime(pb);
    const sameVideo = currentVideoIdRef.current === pb.videoId;
    const isSelfEcho =
      Boolean(selfId) &&
      pb._actorId === selfId &&
      sameVideo &&
      pb._reason !== 'resync' &&
      pb._reason !== 'load';

    // Never jump-back seek the sender's own player when their own play/pause/seek echoes back
    if (isSelfEcho) return;

    suppressEmitRef.current = true;
    setTimeout(() => {
      suppressEmitRef.current = false;
    }, 380);

    if (!sameVideo) {
      currentVideoIdRef.current = pb.videoId;
      try {
        if (pb.isPlaying) {
          player.loadVideoById({ videoId: pb.videoId, startSeconds: targetTime });
        } else {
          player.cueVideoById({ videoId: pb.videoId, startSeconds: targetTime });
        }
      } catch {
        // Ignore transient iframe busy errors
      }
      setLocalTime(targetTime);
      onTimeTick?.(targetTime);
    } else if (forceSeek) {
      try {
        player.seekTo(targetTime, true);
      } catch {
        // Ignore
      }
      setLocalTime(targetTime);
      onTimeTick?.(targetTime);
    } else {
      try {
        const current = Number(player.getCurrentTime?.() || 0);
        if (Math.abs(current - targetTime) > 0.9) {
          player.seekTo(targetTime, true);
        }
      } catch {
        // Ignore
      }
    }

    if (pb.isPlaying) {
      try {
        player.playVideo();
      } catch {
        // Ignore
      }
      if (unlockTimerRef.current) clearTimeout(unlockTimerRef.current);
      unlockTimerRef.current = setTimeout(() => {
        try {
          const state = player.getPlayerState?.();
          if (state !== 1 && state !== 3 && playbackRef.current?.isPlaying) {
            setNeedsUnlock(true);
          } else {
            setNeedsUnlock(false);
          }
        } catch {
          if (playbackRef.current?.isPlaying) setNeedsUnlock(true);
        }
      }, 1400);
    } else {
      if (unlockTimerRef.current) clearTimeout(unlockTimerRef.current);
      setNeedsUnlock(false);
      try {
        player.pauseVideo();
      } catch {
        // Ignore
      }
    }
  }

  useEffect(() => {
    let mounted = true;
    loadYouTubeAPI()
      .then((YT) => {
        if (!mounted || !hostRef.current) return;
        playerRef.current = new YT.Player(hostRef.current, {
          host: 'https://www.youtube-nocookie.com',
          width: '100%',
          height: '100%',
          playerVars: {
            playsinline: 1,
            enablejsapi: 1,
            rel: 0,
            modestbranding: 1,
            origin: window.location.origin,
            iv_load_policy: 3,
            controls: 1,
          },
          events: {
            onReady: () => {
              if (!mounted) return;
              readyRef.current = true;
              setPlayerReady(true);
              if (playbackRef.current?.videoId) {
                applyRemoteState(playbackRef.current, { forceSeek: true });
              }
            },
            onStateChange: (event) => {
              const YTState = window.YT?.PlayerState || { ENDED: 0, PLAYING: 1, PAUSED: 2 };
              if (event.data === YTState.PLAYING) {
                setNeedsUnlock(false);
                setLocalPlaying(true);
                if (unlockTimerRef.current) clearTimeout(unlockTimerRef.current);
                if (!suppressEmitRef.current && !playbackRef.current?.isPlaying) {
                  callbacksRef.current.onPlayEmit?.(Number(event.target.getCurrentTime?.() || 0));
                }
              } else if (event.data === YTState.PAUSED) {
                setLocalPlaying(false);
                if (!suppressEmitRef.current && playbackRef.current?.isPlaying) {
                  callbacksRef.current.onPauseEmit?.(Number(event.target.getCurrentTime?.() || 0));
                }
              } else if (event.data === YTState.ENDED) {
                setLocalPlaying(false);
                const endedId = currentVideoIdRef.current || playbackRef.current?.videoId;
                if (endedId) callbacksRef.current.onEndedEmit?.(endedId);
              }
            },
            onError: () => setNeedsUnlock(false),
          },
        });
      })
      .catch(() => {});

    return () => {
      mounted = false;
      if (unlockTimerRef.current) clearTimeout(unlockTimerRef.current);
      try {
        playerRef.current?.destroy?.();
      } catch {
        // Ignore
      }
      readyRef.current = false;
    };
  }, []);

  const sourceType = playback?.sourceType || 'youtube';
  const isYouTube = sourceType === 'youtube';
  const isNativeVideo = sourceType === 'video' || sourceType === 'hls';
  const isEmbed = sourceType === 'embed';

  // Pause YouTube player cleanly whenever switching to a Movie link (video/hls/embed)
  useEffect(() => {
    if (!isYouTube && readyRef.current) {
      suppressEmitRef.current = true;
      try {
        playerRef.current?.pauseVideo?.();
      } catch {
        // Ignore
      }
      setTimeout(() => {
        suppressEmitRef.current = false;
      }, 400);
    }
  }, [isYouTube, playback?.videoId]);

  // Attach native HTML5 <video> or dynamically-loaded HLS.js for .m3u8 streams
  useEffect(() => {
    if (!isNativeVideo || !playback?.mediaUrl) return;
    const video = videoElRef.current;
    if (!video) return;

    let cancelled = false;

    const setupSource = async () => {
      if (hlsRef.current) {
        try {
          hlsRef.current.destroy();
        } catch {
          // Ignore
        }
        hlsRef.current = null;
      }

      if (sourceType === 'hls' && !video.canPlayType('application/vnd.apple.mpegurl')) {
        try {
          if (!window.Hls) {
            await new Promise((resolve, reject) => {
              const s = document.createElement('script');
              s.src = 'https://cdn.jsdelivr.net/npm/hls.js@1.5.17/dist/hls.min.js';
              s.async = true;
              s.onload = resolve;
              s.onerror = reject;
              document.head.appendChild(s);
            });
          }
          if (!cancelled && window.Hls?.isSupported()) {
            const hls = new window.Hls();
            hls.loadSource(playback.mediaUrl);
            hls.attachMedia(video);
            hlsRef.current = hls;
            return;
          }
        } catch {
          // Fall back to direct src
        }
      }

      if (!cancelled) {
        video.src = playback.mediaUrl;
      }
    };

    setupSource();

    return () => {
      cancelled = true;
      if (hlsRef.current) {
        try {
          hlsRef.current.destroy();
        } catch {
          // Ignore
        }
        hlsRef.current = null;
      }
    };
  }, [isNativeVideo, sourceType, playback?.mediaUrl]);

  function applyRemoteNativeVideoState(pb, { forceSeek = false } = {}) {
    const video = videoElRef.current;
    if (!video || !pb?.mediaUrl) return;
    const targetTime = computeTargetTime(pb);
    const isSelfEcho =
      Boolean(selfId) &&
      pb._actorId === selfId &&
      pb._reason !== 'resync' &&
      pb._reason !== 'load';
    if (isSelfEcho) return;

    suppressEmitRef.current = true;
    setTimeout(() => {
      suppressEmitRef.current = false;
    }, 450);

    try {
      if (forceSeek || Math.abs((video.currentTime || 0) - targetTime) > 1.2) {
        video.currentTime = targetTime;
      }
      if (pb.isPlaying) {
        video.play()?.catch(() => setNeedsUnlock(true));
      } else {
        video.pause();
        setNeedsUnlock(false);
      }
    } catch {
      // Ignore
    }
  }

  useEffect(() => {
    if (!playback?.videoId) return;
    if (isNativeVideo) {
      applyRemoteNativeVideoState(playback, { forceSeek: Boolean(playback._forceSeek) });
      return;
    }
    if (!isYouTube || !playerReady) return;
    applyRemoteState(playback, { forceSeek: Boolean(playback._forceSeek) });
  }, [playerReady, playbackVersion, isNativeVideo, isYouTube]);

  useEffect(() => {
    const id = setInterval(() => {
      const player = playerRef.current;
      if (!player || !readyRef.current || !playbackRef.current?.videoId) return;
      if (playbackRef.current.sourceType && playbackRef.current.sourceType !== 'youtube') return;
      try {
        const d = Number(player.getDuration?.() || 0);
        if (Number.isFinite(d) && d > 0) {
          setDuration((prev) => {
            if (Math.abs(prev - d) > 1) onDurationChange?.(d);
            return d;
          });
        }
        if (!isDragging) {
          const t = Number(player.getCurrentTime?.() || 0);
          if (Number.isFinite(t)) {
            setLocalTime(t);
            onTimeTick?.(t);
            updateMediaSessionPosition({ duration: d, position: t });
          }
        }
      } catch {
        // Ignore
      }
    }, 250);
    return () => clearInterval(id);
  }, [isDragging]);

  useEffect(() => {
    updateMediaSessionMetadata({
      title: playback?.title,
      author: playback?.author,
      thumbnail: playback?.thumbnail,
      isPlaying: Boolean(playback?.isPlaying || localPlaying),
    });
  }, [playback?.title, playback?.author, playback?.thumbnail, playback?.isPlaying, localPlaying]);

  useEffect(() => {
    return registerMediaSessionHandlers({
      onPlay: () => {
        setNeedsUnlock(false);
        const t = Number(playerRef.current?.getCurrentTime?.() || localTime || 0);
        playerRef.current?.playVideo?.();
        onPlayEmit(t);
      },
      onPause: () => {
        const t = Number(playerRef.current?.getCurrentTime?.() || localTime || 0);
        playerRef.current?.pauseVideo?.();
        onPauseEmit(t);
      },
      onSeekTo: (seekTime) => {
        playerRef.current?.seekTo?.(seekTime, true);
        setLocalTime(seekTime);
        onSeekEmit(seekTime);
      },
      onNextTrack: queueCount > 0 || radioMode ? onNextEmit : null,
    });
  }, [localTime, queueCount, radioMode]);

  function handleUnlockTap() {
    setNeedsUnlock(false);
    if (isNativeVideo) {
      const video = videoElRef.current;
      if (!video) return;
      const target = computeTargetTime(playback);
      suppressEmitRef.current = true;
      setTimeout(() => {
        suppressEmitRef.current = false;
      }, 600);
      try {
        video.muted = false;
        video.currentTime = target;
        video.play()?.catch(() => {});
      } catch {
        // Ignore
      }
      return;
    }
    const player = playerRef.current;
    if (!player || !playback?.videoId) return;
    const target = computeTargetTime(playback);
    suppressEmitRef.current = true;
    setTimeout(() => {
      suppressEmitRef.current = false;
    }, 700);
    try {
      player.unMute?.();
      player.seekTo?.(target, true);
      player.playVideo?.();
    } catch {
      // Ignore
    }
  }

  function handleTogglePlayPause() {
    if (!playback?.videoId || isEmbed) return;
    setNeedsUnlock(false);
    if (isNativeVideo) {
      const video = videoElRef.current;
      if (!video) return;
      const current = Number(video.currentTime || localTime || 0);
      suppressEmitRef.current = true;
      setTimeout(() => {
        suppressEmitRef.current = false;
      }, 450);
      if (playback.isPlaying) {
        video.pause();
        onPauseEmit(current);
      } else {
        video.muted = false;
        video.play()?.catch(() => {});
        onPlayEmit(current);
      }
      return;
    }
    const player = playerRef.current;
    const current = Number(player?.getCurrentTime?.() || localTime || 0);
    if (playback.isPlaying) {
      suppressEmitRef.current = true;
      player?.pauseVideo?.();
      setTimeout(() => {
        suppressEmitRef.current = false;
      }, 500);
      onPauseEmit(current);
    } else {
      suppressEmitRef.current = true;
      player?.unMute?.();
      player?.playVideo?.();
      setTimeout(() => {
        suppressEmitRef.current = false;
      }, 500);
      onPlayEmit(current);
    }
  }

  function handleSeekCommit(value) {
    const t = Number(value);
    setLocalTime(t);
    onTimeTick?.(t);
    setIsDragging(false);
    suppressEmitRef.current = true;
    if (isNativeVideo && videoElRef.current) {
      videoElRef.current.currentTime = t;
    } else {
      playerRef.current?.seekTo?.(t, true);
    }
    setTimeout(() => {
      suppressEmitRef.current = false;
    }, 600);
    onSeekEmit(t);
  }

  const hasTrack = Boolean(playback?.videoId);
  const thumbUrl = getThumbnailUrl(playback?.videoId, playback?.thumbnail);
  const selfOnline = participants.length >= 1;
  const partnerOnline = participants.length >= 2;
  const latestMoment = moments[moments.length - 1] || null;

  function handleEmbedFullscreen() {
    const el = embedRef.current;
    if (!el) return;
    try {
      if (document.fullscreenElement) {
        document.exitFullscreen?.();
      } else if (el.requestFullscreen) {
        el.requestFullscreen();
      } else if (el.webkitRequestFullscreen) {
        el.webkitRequestFullscreen();
      }
    } catch {
      // Ignore if browser restricts fullscreen
    }
  }

  return (
    <div className="player-column">
      {/* Dynamic Ambient Light Cinema Halo around the player */}
      <div className="player-ambient-shell">
        {ambientLight && (
          <div
            className={`ambient-halo ${hasTrack && playback.isPlaying ? 'ambient-halo--pulse' : ''}`}
            style={{
              backgroundImage: hasTrack
                ? `url("${thumbUrl}")`
                : 'radial-gradient(circle at 30% 35%, rgba(251,113,133,0.45), transparent 60%), radial-gradient(circle at 75% 65%, rgba(56,189,248,0.42), transparent 60%)',
            }}
            aria-hidden="true"
          />
        )}

        <div className="player-card">
          <div
            className={`player-viewport ${
              vibeMode && hasTrack && isYouTube ? 'player-viewport--vibe' : ''
            } ${hasTrack && isEmbed ? 'player-viewport--embed' : ''}`}
          >
            {/* YouTube Player Host (hidden when playing Movie link) */}
            <div className="yt-host" style={{ display: isYouTube ? 'block' : 'none' }}>
              <div ref={hostRef} style={{ width: '100%', height: '100%' }} />
            </div>

            {/* Direct MP4 / WebM / HLS (.m3u8) Synced Movie Player */}
            {hasTrack && isNativeVideo && (
              <video
                ref={videoElRef}
                className="movie-video-el"
                controls
                playsInline
                preload="metadata"
                onPlay={(e) => {
                  setNeedsUnlock(false);
                  setLocalPlaying(true);
                  if (!suppressEmitRef.current && !playbackRef.current?.isPlaying) {
                    onPlayEmit(Number(e.currentTarget.currentTime || 0));
                  }
                }}
                onPause={(e) => {
                  setLocalPlaying(false);
                  if (!suppressEmitRef.current && playbackRef.current?.isPlaying) {
                    onPauseEmit(Number(e.currentTarget.currentTime || 0));
                  }
                }}
                onSeeked={(e) => {
                  if (!suppressEmitRef.current) {
                    onSeekEmit(Number(e.currentTarget.currentTime || 0));
                  }
                }}
                onTimeUpdate={(e) => {
                  const t = Number(e.currentTarget.currentTime || 0);
                  const d = Number(e.currentTarget.duration || 0);
                  if (Number.isFinite(d) && d > 0) setDuration(d);
                  if (!isDragging) {
                    setLocalTime(t);
                    onTimeTick?.(t);
                  }
                }}
                onEnded={() => {
                  if (playback?.videoId) onEndedEmit(playback.videoId);
                }}
              />
            )}

            {/* Google Drive / Vimeo / Embed IFrame Movie Player */}
            {hasTrack && isEmbed && (
              <div className="movie-embed-wrap" ref={embedRef}>
                <iframe
                  src={playback.mediaUrl}
                  title={playback.title || 'Movie player'}
                  allow="autoplay; fullscreen; picture-in-picture; encrypted-media"
                  allowFullScreen
                  referrerPolicy="no-referrer"
                  className="movie-embed-iframe"
                />
                <div className="embed-top-bar">
                  <div className="embed-sync-badge">
                    External embed • press play together
                  </div>
                  <button
                    type="button"
                    className="embed-fs-btn"
                    onClick={handleEmbedFullscreen}
                    title="Fullscreen"
                    aria-label="Fullscreen"
                  >
                    ⛶
                  </button>
                </div>
              </div>
            )}

            {/* Empty Stage */}
            {!hasTrack && (
              <div className="player-empty">
                <div className="couple-orbit">
                  <div className={`avatar-pill ${selfOnline ? 'avatar-pill--primary' : ''}`}>
                    {adminUnlocked ? 'You' : 'Host'}
                  </div>
                  <div className={`heart-bridge ${selfOnline && partnerOnline ? 'heart-bridge--active' : ''}`}>
                    <Heart size={15} fill="currentColor" />
                  </div>
                  <div className={`avatar-pill ${partnerOnline ? 'avatar-pill--secondary' : ''}`}>
                    {adminUnlocked ? 'Me' : 'Guest'}
                  </div>
                </div>

                <h3>Pick a song or video</h3>
                <p>Search YouTube above or choose a track below.</p>

                <div className="starter-chips">
                  {STARTER_VIBES.map((track) => (
                    <button
                      key={track.videoId}
                      type="button"
                      className="starter-chip"
                      onClick={() => onLoadStarter(track)}
                    >
                      <Music2 size={12} color="#fb7185" />
                      {track.label}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Cozy Music Vibe Mode */}
            {vibeMode && hasTrack && (
              <div className="vibe-stage">
                <div className="vibe-backdrop" style={{ backgroundImage: `url("${thumbUrl}")` }} />
                <div className="vibe-scrim" />
                <div className="vibe-content">
                  <div className="vibe-cover-wrap">
                    <img src={thumbUrl} alt={playback.title} />
                  </div>
                  <div className="vibe-info">
                    <div className="vibe-eyebrow">
                      <Headphones size={12} />
                      Together in Vibe Mode
                    </div>
                    <div className="vibe-title">{playback.title}</div>
                    <div className="vibe-artist">{playback.author}</div>
                    <div className={`eq-bars ${playback.isPlaying ? 'eq-bars--playing' : ''}`}>
                      {Array.from({ length: 9 }).map((_, idx) => (
                        <span className="eq-bar" key={idx} />
                      ))}
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* iOS Safari Autoplay Unlock Overlay */}
            {needsUnlock && hasTrack && (
              <div
                className="unlock-overlay"
                onClick={handleUnlockTap}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') handleUnlockTap();
                }}
              >
                <button type="button" className="unlock-btn" onClick={handleUnlockTap}>
                  <Volume2 size={18} />
                  Tap to Join Live Audio Sync
                </button>
                <div className="unlock-sub">Tap once to unlock audio sync on your iPhone.</div>
              </div>
            )}

            {/* Floating Reactions */}
            <div className="reactions-layer" aria-hidden="true">
              {reactions.map((rx) => (
                <div
                  key={rx.id}
                  className="floating-reaction"
                  style={{
                    left: `${rx.x}%`,
                    '--drift': `${rx.drift}px`,
                    '--scale': rx.scale,
                    animationDuration: `${rx.duration}ms`,
                  }}
                >
                  <span className="floating-reaction-emoji">{rx.emoji}</span>
                  {rx.sender && <span className="floating-reaction-sender">{rx.sender}</span>}
                </div>
              ))}
            </div>

            {/* Virtual Hug / Kiss Celebration Rain */}
            {moments.length > 0 && (
              <div className="moments-layer" aria-hidden="true">
                {moments.map((mm) =>
                  (mm.particles || []).map((p) => (
                    <span
                      key={`${mm.id}-${p.id}`}
                      className="moment-particle"
                      style={{
                        left: `${p.x}%`,
                        fontSize: `${p.size}px`,
                        '--drift': `${p.drift}px`,
                        animationDelay: `${p.delay}ms`,
                        animationDuration: `${p.duration}ms`,
                      }}
                    >
                      {p.emoji}
                    </span>
                  ))
                )}
                {latestMoment && (
                  <div className="moment-banner">
                    <span>{latestMoment.type === 'miss' ? '💖' : '🤗'}</span>
                    <span>
                      {latestMoment.type === 'miss'
                        ? `${latestMoment.sender} misses you`
                        : `${latestMoment.sender} sent a warm hug`}
                    </span>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Minimal Sleek Controls Bar */}
          {hasTrack && (
            <div className="player-bar">
              <div className="player-bar-top">
                <div className="now-playing-meta">
                  <div className="now-playing-title">{playback.title}</div>
                  <div className="now-playing-sub">
                    <span>{playback.author}</span>
                    <span>•</span>
                    <span style={{ color: playback.isPlaying ? '#fb7185' : '#94a3b8', fontWeight: 600 }}>
                      {playback.isPlaying ? 'Listening Together' : 'Paused'}
                    </span>
                  </div>
                </div>

                <div className="sync-controls">
                  <button
                    type="button"
                    className={`ctrl-btn ${ambientLight ? 'ctrl-btn--amber' : ''}`}
                    onClick={onToggleAmbient}
                    title={ambientLight ? 'Turn off Ambient Light' : 'Turn on Ambient Light'}
                    aria-label="Toggle Ambient Light"
                  >
                    <Sun size={14} />
                  </button>
                  <button
                    type="button"
                    className={`ctrl-btn ${radioMode ? 'ctrl-btn--active' : ''}`}
                    onClick={onToggleRadio}
                    title={radioMode ? 'Auto-Play Radio ON' : 'Auto-Play Radio OFF'}
                    aria-label="Toggle Auto-Play Radio"
                  >
                    <Radio size={14} />
                  </button>
                  <div className="sleep-wrap" ref={sleepMenuRef}>
                    <button
                      type="button"
                      className={`ctrl-btn ${sleepRemaining > 0 ? 'ctrl-btn--indigo' : ''}`}
                      onClick={() => setSleepMenuOpen((v) => !v)}
                      title="Sleep timer"
                      aria-label="Sleep timer"
                    >
                      <Moon size={14} />
                    </button>
                    {sleepMenuOpen && (
                      <div className="sleep-popover">
                        <div className="sleep-title">
                          Sleep Timer {sleepRemaining > 0 ? `• ${formatTime(sleepRemaining)}` : ''}
                        </div>
                        <div className="sleep-grid">
                          {SLEEP_OPTIONS.map((m) => (
                            <button
                              key={m}
                              type="button"
                              className="sleep-option"
                              onClick={() => {
                                onSetSleepTimer(m);
                                setSleepMenuOpen(false);
                              }}
                            >
                              {m}m
                            </button>
                          ))}
                          {sleepRemaining > 0 && (
                            <button
                              type="button"
                              className="sleep-option sleep-option--off"
                              onClick={() => {
                                onSetSleepTimer(0);
                                setSleepMenuOpen(false);
                              }}
                            >
                              Off
                            </button>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                  <button
                    type="button"
                    className="ctrl-btn"
                    onClick={onResync}
                    title="Resync timestamp"
                    aria-label="Resync timestamp"
                  >
                    <RefreshCw size={13} />
                  </button>
                  <button
                    type="button"
                    className="ctrl-btn ctrl-btn--primary"
                    onClick={handleTogglePlayPause}
                    aria-label={playback.isPlaying ? 'Pause' : 'Play'}
                  >
                    {playback.isPlaying ? (
                      <Pause size={16} fill="currentColor" />
                    ) : (
                      <Play size={16} fill="currentColor" style={{ marginLeft: 1 }} />
                    )}
                  </button>
                  <button
                    type="button"
                    className="ctrl-btn"
                    onClick={onNextEmit}
                    disabled={queueCount === 0 && !radioMode}
                    style={{ opacity: queueCount === 0 && !radioMode ? 0.35 : 1 }}
                    title={queueCount > 0 ? 'Next in queue' : 'Next similar song (Radio)'}
                    aria-label="Next song"
                  >
                    <SkipForward size={14} />
                  </button>
                  <button
                    type="button"
                    className={`ctrl-btn ${vibeMode ? 'ctrl-btn--active' : ''}`}
                    onClick={onToggleVibe}
                    title="Toggle Music Vibe Mode"
                    aria-label="Toggle Music Vibe Mode"
                  >
                    <Disc3 size={14} />
                  </button>
                </div>
              </div>

              {duration > 0 && (
                <div className="seek-row">
                  <span className="seek-time">{formatTime(localTime)}</span>
                  <input
                    type="range"
                    className="seek-slider"
                    min={0}
                    max={Math.floor(duration)}
                    value={Math.min(Math.floor(localTime), Math.floor(duration))}
                    onChange={(e) => {
                      setIsDragging(true);
                      setLocalTime(Number(e.target.value));
                    }}
                    onMouseUp={(e) => handleSeekCommit(e.target.value)}
                    onTouchEnd={(e) => handleSeekCommit(e.target.value)}
                    aria-label="Seek timeline"
                  />
                  <span className="seek-time">{formatTime(duration)}</span>
                </div>
              )}

              {sleepRemaining > 0 && (
                <div className="sleep-active-pill">
                  <Moon size={11} />
                  <span>Sleeping in {formatTime(sleepRemaining)}</span>
                  <button type="button" onClick={() => onSetSleepTimer(0)}>
                    Cancel
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Single Clean Row Below Player: Reactions + Hug/Kiss + Ambient/Tip */}
      <div className="under-player-bar">
        <div className="under-left-group">
          <div className="reaction-pill-row">
            {QUICK_REACTIONS.map((emoji) => (
              <button
                key={emoji}
                type="button"
                className="reaction-btn"
                onClick={() => onReaction(emoji)}
                title={`Send ${emoji}`}
                aria-label={`Send ${emoji} reaction`}
              >
                {emoji}
              </button>
            ))}
          </div>

          {adminUnlocked && (
            <div className="moment-btn-group">
              <button
                type="button"
                className="moment-pill-btn"
                onClick={() => onMoment('hug')}
                title="Send a warm hug"
                aria-label="Send a warm hug"
              >
                <span>🤗</span>
              </button>
              <button
                type="button"
                className="moment-pill-btn moment-pill-btn--kiss"
                onClick={() => onMoment('miss')}
                title="Let them know you miss them"
                aria-label="Miss you"
              >
                <span>💖</span>
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
