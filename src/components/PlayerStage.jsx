import React, { useEffect, useRef, useState } from 'react';
import {
  Play,
  Pause,
  SkipForward,
  Disc3,
  Headphones,
  RefreshCw,
  Heart,
  Music2,
  Moon,
  Radio,
  Shuffle,
  Sun,
  Maximize2,
  Minimize2,
  Mail,
  X,
} from 'lucide-react';
import { formatTime, getThumbnailUrl, loadYouTubeAPI } from '../lib/youtube';
import {
  registerMediaSessionHandlers,
  updateMediaSessionMetadata,
  updateMediaSessionPosition,
} from '../lib/mediaSession';
import LiveDrawOverlay from './LiveDrawOverlay.jsx';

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
const DEDICATION_PRESETS = [
  'Our song 🫶',
  'Listen to the lyrics ✨',
  'Reminds me of you ❤️',
];
const SLEEP_OPTIONS = [15, 30, 60];
const CROSSFADE_OPTIONS = [0, 3, 6, 8];
const IS_IOS =
  typeof navigator !== 'undefined' &&
  (/iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));
const CAN_CROSSFADE_AUDIO = !IS_IOS;

export default function PlayerStage({
  playback,
  playbackVersion,
  clockOffset,
  selfId,
  participants,
  adminUnlocked,
  socketRef = null,
  connected = false,
  roomId = '',
  drawMode = false,
  onCloseDraw,
  hasPlaybackControl = true,
  hostName = '',
  isCurrentLiked = false,
  onToggleLike,
  queueCount,
  radioMode,
  crossfadeSec = 6,
  nextPreview = null,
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
  onDedicate,
  onSetCrossfade,
  onPrefetchNext,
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
  const hostRefB = useRef(null);
  const viewportRef = useRef(null);
  const videoElRef = useRef(null);
  const embedRef = useRef(null);
  const hlsRef = useRef(null);
  const playersRef = useRef([null, null]);
  const readyDecksRef = useRef([false, false]);
  const activeDeckRef = useRef(0);
  const playerRef = useRef(null);
  const readyRef = useRef(false);
  const suppressEmitRef = useRef(false);
  const currentVideoIdRef = useRef(null);
  const playbackRef = useRef(playback);
  const clockOffsetRef = useRef(clockOffset);
  const crossfadeSecRef = useRef(crossfadeSec);
  const nextPreviewRef = useRef(nextPreview);
  const queueCountRef = useRef(queueCount);
  const radioModeRef = useRef(radioMode);
  const callbacksRef = useRef({ onPlayEmit, onPauseEmit, onEndedEmit, onPrefetchNext });
  const hasPlaybackControlRef = useRef(hasPlaybackControl);
  hasPlaybackControlRef.current = hasPlaybackControl;
  const unlockTimerRef = useRef(null);
  const autoPlayRetryRef = useRef(null);
  const suppressTimerRef = useRef(null);
  const nudgeTimeoutRef = useRef(null);
  const nudgingRef = useRef(false);
  const unstickCountRef = useRef(0);
  const stallStartedAtRef = useRef(null);
  const lastObservedTimeRef = useRef(-1);
  const crossfadeIntervalRef = useRef(null);
  const crossfadingRef = useRef(false);
  const crossfadeTargetRef = useRef(null);
  const cuedDeckVideoRef = useRef(null);
  const prefetchRequestedForRef = useRef(null);
  const visualDissolveTimerRef = useRef(null);
  const sleepMenuRef = useRef(null);
  const crossfadeMenuRef = useRef(null);
  const dedicateMenuRef = useRef(null);

  callbacksRef.current = { onPlayEmit, onPauseEmit, onEndedEmit, onPrefetchNext };
  crossfadeSecRef.current = crossfadeSec;
  nextPreviewRef.current = nextPreview;
  queueCountRef.current = queueCount;
  radioModeRef.current = radioMode;

  const [playerReady, setPlayerReady] = useState(false);
  const [localTime, setLocalTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [isDragging, setIsDragging] = useState(false);
  const [localPlaying, setLocalPlaying] = useState(false);
  const [sleepMenuOpen, setSleepMenuOpen] = useState(false);
  const [crossfadeMenuOpen, setCrossfadeMenuOpen] = useState(false);
  const [dedicateOpen, setDedicateOpen] = useState(false);
  const [dedicateDraft, setDedicateDraft] = useState('');
  const [dismissedDedicationTs, setDismissedDedicationTs] = useState(0);
  const [sleepRemaining, setSleepRemaining] = useState(0);
  const [activeDeckIdx, setActiveDeckIdx] = useState(0);
  const [deckOpacities, setDeckOpacities] = useState([1, 0]);
  const [isCrossfading, setIsCrossfading] = useState(false);
  const [visualDissolve, setVisualDissolve] = useState(false);
  const [bufferedPct, setBufferedPct] = useState(0);
  const [videoBuffering, setVideoBuffering] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isPseudoFs, setIsPseudoFs] = useState(false);
  const videoStallTimerRef = useRef(null);

  useEffect(() => {
    const onFsChange = () => {
      const active = Boolean(document.fullscreenElement || document.webkitFullscreenElement);
      setIsFullscreen(active);
      if (!active) {
        try {
          window.screen?.orientation?.unlock?.();
        } catch {
          // Ignore on browsers that don't support unlock
        }
      }
    };
    const onKeyDown = (e) => {
      if (e.key === 'Escape') setIsPseudoFs(false);
    };
    document.addEventListener('fullscreenchange', onFsChange);
    document.addEventListener('webkitfullscreenchange', onFsChange);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('fullscreenchange', onFsChange);
      document.removeEventListener('webkitfullscreenchange', onFsChange);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  useEffect(() => {
    if (isPseudoFs) {
      document.body.style.overflow = 'hidden';
      return () => {
        document.body.style.overflow = '';
      };
    }
    return undefined;
  }, [isPseudoFs]);

  playbackRef.current = playback;
  clockOffsetRef.current = clockOffset;

  function suppressEventsFor(ms = 550) {
    suppressEmitRef.current = true;
    if (suppressTimerRef.current) clearTimeout(suppressTimerRef.current);
    suppressTimerRef.current = setTimeout(() => {
      suppressEmitRef.current = false;
      nudgingRef.current = false;
      suppressTimerRef.current = null;
    }, ms);
  }

  function clearAutoPlayRetries() {
    if (unlockTimerRef.current) {
      clearTimeout(unlockTimerRef.current);
      unlockTimerRef.current = null;
    }
    if (autoPlayRetryRef.current) {
      clearInterval(autoPlayRetryRef.current);
      autoPlayRetryRef.current = null;
    }
    if (nudgeTimeoutRef.current) {
      clearTimeout(nudgeTimeoutRef.current);
      nudgeTimeoutRef.current = null;
    }
    stallStartedAtRef.current = null;
  }

  /**
   * Mirrors the manual Pause -> Play toggle that unsticks iOS Safari/Brave's YouTube iframe
   * when it freezes on the spinning buffering loader at 0:00, without emitting to the partner.
   */
  function triggerSilentPausePlayNudge(videoId) {
    const player = playerRef.current;
    if (!player || !readyRef.current || !playbackRef.current?.isPlaying) return;
    if (currentVideoIdRef.current !== videoId) return;
    if (playbackRef.current.sourceType && playbackRef.current.sourceType !== 'youtube') return;
    if (nudgingRef.current) return;

    nudgingRef.current = true;
    unstickCountRef.current += 1;
    suppressEventsFor(950);

    try {
      player.pauseVideo?.();
    } catch {
      // Ignore transient iframe errors
    }

    if (nudgeTimeoutRef.current) clearTimeout(nudgeTimeoutRef.current);
    nudgeTimeoutRef.current = setTimeout(() => {
      nudgeTimeoutRef.current = null;
      const p = playerRef.current;
      if (
        !p ||
        !readyRef.current ||
        !playbackRef.current?.isPlaying ||
        currentVideoIdRef.current !== videoId
      ) {
        nudgingRef.current = false;
        return;
      }
      try {
        p.playVideo?.();
      } catch {
        // Ignore transient iframe errors
      }
    }, 180);
  }

  /**
   * Keeps watching YouTube after loadVideoById / Play on iOS Safari & Brave.
   * Unlike checking only state === 1 || 3, we stay active while stuck in BUFFERING (3)
   * or at 0:00 with no time progress, kicking CUED/UNSTARTED and auto-nudging stalls.
   */
  function ensureYouTubePlaying({ resetBudget = false, allowPendingPlay = false } = {}) {
    clearAutoPlayRetries();
    const targetVideoId = playbackRef.current?.videoId || currentVideoIdRef.current;
    if (!targetVideoId) return;

    if (resetBudget) {
      unstickCountRef.current = 0;
    }
    lastObservedTimeRef.current = -1;
    stallStartedAtRef.current = Date.now();
    const startedAt = Date.now();

    const checkAndKick = () => {
      const player = playerRef.current;
      const pb = playbackRef.current;
      if (!player || !readyRef.current) return true;
      if (!pb?.isPlaying) {
        // When kicked optimistically on manual Play tap, wait briefly for socket echo
        if (allowPendingPlay && Date.now() - startedAt < 2000) return false;
        return true;
      }
      if (pb.sourceType && pb.sourceType !== 'youtube') return true;
      if (currentVideoIdRef.current && currentVideoIdRef.current !== targetVideoId) return true;

      try {
        const state = player.getPlayerState?.();
        const curTime = Number(player.getCurrentTime?.() || 0);
        const now = Date.now();

        const advanced =
          lastObservedTimeRef.current >= 0 && curTime > lastObservedTimeRef.current + 0.05;
        if (Number.isFinite(curTime)) {
          lastObservedTimeRef.current = curTime;
        }

        // Only consider playback healthy once PLAYING and actually advancing past 0:00
        if (state === 1 && curTime > 0.15 && (advanced || curTime > 0.5)) {
          clearAutoPlayRetries();
          return true;
        }

        if (advanced) {
          stallStartedAtRef.current = now;
          return false;
        }

        if (state === 5 || state === -1) {
          // CUED or UNSTARTED — kick playback directly
          player.playVideo?.();
        }

        if (!stallStartedAtRef.current) {
          stallStartedAtRef.current = now;
        }

        const stuckFor = now - stallStartedAtRef.current;
        const nudgeWait = unstickCountRef.current === 0 ? 1900 : 2600;
        const isStalledState =
          state === 3 || state === 5 || state === -1 || (state === 1 && curTime <= 0.15);

        if (isStalledState && stuckFor >= nudgeWait && unstickCountRef.current < 3 && !nudgingRef.current) {
          triggerSilentPausePlayNudge(targetVideoId);
          stallStartedAtRef.current = now;
        }

        // Stop watching after max nudges + cooldown so slow networks aren't thrashed forever
        if (unstickCountRef.current >= 3 && now - startedAt > 14000) {
          return true;
        }
      } catch {
        // Ignore transient iframe busy errors
      }
      return false;
    };

    checkAndKick();
    autoPlayRetryRef.current = setInterval(() => {
      if (checkAndKick() || Date.now() - startedAt > 16000) {
        clearAutoPlayRetries();
      }
    }, 350);
  }

  function triggerVisualDissolve(durationMs = 950) {
    if (visualDissolveTimerRef.current) {
      clearTimeout(visualDissolveTimerRef.current);
    }
    setVisualDissolve(true);
    visualDissolveTimerRef.current = setTimeout(() => {
      setVisualDissolve(false);
      visualDissolveTimerRef.current = null;
    }, durationMs);
  }

  function finishCrossfadeEarly() {
    if (crossfadeIntervalRef.current) {
      clearInterval(crossfadeIntervalRef.current);
      crossfadeIntervalRef.current = null;
    }
    const activeIdx = activeDeckRef.current;
    const standbyIdx = activeIdx === 0 ? 1 : 0;
    const activePlayer = playersRef.current[activeIdx];
    const standbyPlayer = playersRef.current[standbyIdx];

    if (crossfadingRef.current || standbyPlayer) {
      try {
        activePlayer?.setVolume?.(100);
      } catch {
        // Ignore
      }
      if (standbyPlayer && crossfadingRef.current) {
        try {
          standbyPlayer.pauseVideo?.();
          standbyPlayer.setVolume?.(100);
        } catch {
          // Ignore
        }
      }
    }
    crossfadingRef.current = false;
    crossfadeTargetRef.current = null;
    setIsCrossfading(false);
    setDeckOpacities(activeIdx === 0 ? [1, 0] : [0, 1]);
  }

  function startDesktopCrossfade(nextTrack, currentVideoId) {
    if (!CAN_CROSSFADE_AUDIO || !nextTrack?.videoId || crossfadingRef.current) return false;
    const outIdx = activeDeckRef.current;
    const inIdx = outIdx === 0 ? 1 : 0;
    const outPlayer = playersRef.current[outIdx];
    const inPlayer = playersRef.current[inIdx];

    if (!outPlayer || !inPlayer || !readyDecksRef.current[inIdx]) {
      return false;
    }

    crossfadingRef.current = true;
    crossfadeTargetRef.current = nextTrack.videoId;
    setIsCrossfading(true);
    suppressEventsFor(1000);
    clearAutoPlayRetries();

    try {
      inPlayer.setVolume?.(0);
      inPlayer.unMute?.();
      if (cuedDeckVideoRef.current === nextTrack.videoId) {
        inPlayer.seekTo?.(0, true);
        inPlayer.playVideo?.();
      } else {
        inPlayer.loadVideoById({ videoId: nextTrack.videoId, startSeconds: 0 });
      }
    } catch {
      crossfadingRef.current = false;
      crossfadeTargetRef.current = null;
      setIsCrossfading(false);
      return false;
    }

    cuedDeckVideoRef.current = null;
    activeDeckRef.current = inIdx;
    setActiveDeckIdx(inIdx);
    playerRef.current = inPlayer;
    readyRef.current = Boolean(readyDecksRef.current[inIdx]);
    currentVideoIdRef.current = nextTrack.videoId;
    setLocalTime(0);
    onTimeTick?.(0);

    // Emit early transition so partner/server advances in sync with our crossfade start
    callbacksRef.current.onEndedEmit?.(currentVideoId, { transition: 'crossfade' });

    const fadeDurationMs = Math.max(2500, Number(crossfadeSecRef.current || 6) * 1000);
    const createdAt = Date.now();
    let fadeStartedAt = null;

    if (crossfadeIntervalRef.current) clearInterval(crossfadeIntervalRef.current);
    crossfadeIntervalRef.current = setInterval(() => {
      if (!crossfadingRef.current) {
        clearInterval(crossfadeIntervalRef.current);
        crossfadeIntervalRef.current = null;
        return;
      }

      const now = Date.now();
      let inState = -1;
      try {
        inState = inPlayer.getPlayerState?.();
      } catch {
        inState = -1;
      }

      // Wait briefly (up to 1.4s) for incoming deck to actually start PLAYING before dimming outgoing deck
      if (fadeStartedAt === null) {
        if (inState === 1 || now - createdAt >= 1400) {
          fadeStartedAt = now;
        } else {
          if (inState === 5 || inState === -1) {
            try {
              inPlayer.playVideo?.();
            } catch {
              // Ignore
            }
          }
          return;
        }
      }

      const p = Math.min(1, (now - fadeStartedAt) / fadeDurationMs);
      // Equal-power cosine/sine crossfade curve (sounds smoother & fuller than linear)
      const outVol = Math.round(Math.cos(p * (Math.PI / 2)) * 100);
      const inVol = Math.round(Math.sin(p * (Math.PI / 2)) * 100);

      try {
        outPlayer.setVolume?.(outVol);
        inPlayer.setVolume?.(inVol);
      } catch {
        // Ignore
      }
      setDeckOpacities(
        inIdx === 0 ? [inVol / 100, outVol / 100] : [outVol / 100, inVol / 100]
      );

      if (p >= 1) {
        finishCrossfadeEarly();
      }
    }, 50);

    return true;
  }

  useEffect(() => {
    function handleOutside(e) {
      if (sleepMenuRef.current && !sleepMenuRef.current.contains(e.target)) {
        setSleepMenuOpen(false);
      }
      if (crossfadeMenuRef.current && !crossfadeMenuRef.current.contains(e.target)) {
        setCrossfadeMenuOpen(false);
      }
      if (dedicateMenuRef.current && !dedicateMenuRef.current.contains(e.target)) {
        setDedicateOpen(false);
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

    // If Desktop is ALREADY actively crossfading into this exact incoming song, keep rolling smoothly!
    if (
      crossfadingRef.current &&
      crossfadeTargetRef.current &&
      crossfadeTargetRef.current === pb.videoId &&
      pb.isPlaying
    ) {
      return;
    }

    // Cancel any active crossfade if user pauses, skips, or switches to a different track
    if (crossfadingRef.current && (!pb.isPlaying || crossfadeTargetRef.current !== pb.videoId)) {
      finishCrossfadeEarly();
    }

    // Show subtle visual cross-dissolve when a room transition switches tracks
    if (!sameVideo && pb._crossfade && !CAN_CROSSFADE_AUDIO) {
      triggerVisualDissolve(950);
    }

    suppressEventsFor(450);

    const isFreshStart =
      pb._reason === 'load' ||
      pb._reason === 'auto-next' ||
      pb._reason === 'radio-next' ||
      pb._reason === 'next';
    // Integer 0 on fresh starts avoids iOS WebKit YouTube iframe buffering deadlocks at 0:00
    const safeStart =
      (isFreshStart && targetTime < 2.5) || targetTime < 1.2 ? 0 : Math.floor(targetTime);

    if (!sameVideo) {
      currentVideoIdRef.current = pb.videoId;
      prefetchRequestedForRef.current = null;
      if (cuedDeckVideoRef.current === pb.videoId) {
        cuedDeckVideoRef.current = null;
      }
      try {
        player.setVolume?.(100);
        if (pb.isPlaying) {
          player.loadVideoById({ videoId: pb.videoId, startSeconds: safeStart });
        } else {
          player.cueVideoById({ videoId: pb.videoId, startSeconds: safeStart });
        }
      } catch {
        // Ignore transient iframe busy errors
      }
      setLocalTime(safeStart);
      onTimeTick?.(safeStart);
    } else if (forceSeek) {
      try {
        player.seekTo(safeStart, true);
      } catch {
        // Ignore
      }
      setLocalTime(safeStart);
      onTimeTick?.(safeStart);
    } else {
      try {
        const current = Number(player.getCurrentTime?.() || 0);
        if (Math.abs(current - targetTime) > 0.9) {
          player.seekTo(Math.floor(targetTime), true);
        }
      } catch {
        // Ignore
      }
    }

    if (pb.isPlaying) {
      ensureYouTubePlaying({ resetBudget: !sameVideo || pb._reason === 'load' || pb._reason === 'resync' });
    } else {
      clearAutoPlayRetries();
      try {
        player.pauseVideo();
      } catch {
        // Ignore
      }
    }
  }

  useEffect(() => {
    let mounted = true;

    function createDeck(YT, deckIdx, el) {
      if (!el) return null;
      return new YT.Player(el, {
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
            readyDecksRef.current[deckIdx] = true;
            if (deckIdx === activeDeckRef.current) {
              readyRef.current = true;
              playerRef.current = playersRef.current[deckIdx];
              setPlayerReady(true);
              if (playbackRef.current?.videoId) {
                applyRemoteState(playbackRef.current, { forceSeek: true });
              }
            }
          },
          onStateChange: (event) => {
            // Only listen to events from the currently active deck (ignore standby/outgoing deck!)
            if (deckIdx !== activeDeckRef.current) return;

            const YTState = window.YT?.PlayerState || {
              UNSTARTED: -1,
              ENDED: 0,
              PLAYING: 1,
              PAUSED: 2,
              BUFFERING: 3,
              CUED: 5,
            };
            if (event.data === YTState.PLAYING) {
              setLocalPlaying(true);
              const curTime = Number(event.target.getCurrentTime?.() || 0);
              // Only clear stall retries once playback has genuinely moved past 0:00
              if (curTime > 0.15) {
                clearAutoPlayRetries();
              }
              if (!hasPlaybackControlRef.current) {
                // Keep guest strictly locked to Host's paused state
                if (!playbackRef.current?.isPlaying && !suppressEmitRef.current) {
                  try {
                    event.target.pauseVideo?.();
                  } catch {
                    // Ignore
                  }
                }
              } else if (!suppressEmitRef.current && !playbackRef.current?.isPlaying) {
                callbacksRef.current.onPlayEmit?.(curTime);
              }
            } else if (event.data === YTState.CUED || event.data === YTState.UNSTARTED) {
              // On iPhone Safari/Brave, next song often stalls in CUED (5) unless explicitly kicked!
              if (
                playbackRef.current?.isPlaying &&
                (!playbackRef.current.sourceType || playbackRef.current.sourceType === 'youtube')
              ) {
                try {
                  event.target.playVideo?.();
                } catch {
                  // Ignore
                }
              }
            } else if (event.data === YTState.PAUSED) {
              // Ignore the transient PAUSED event emitted by our silent pause->play unstick nudge
              if (nudgingRef.current) return;
              setLocalPlaying(false);
              if (!hasPlaybackControlRef.current) {
                // Non-host device: if Host is playing and page is visible, keep playing without allowing local pause!
                if (
                  playbackRef.current?.isPlaying &&
                  !suppressEmitRef.current &&
                  document.visibilityState === 'visible'
                ) {
                  setTimeout(() => {
                    if (
                      playbackRef.current?.isPlaying &&
                      !hasPlaybackControlRef.current &&
                      document.visibilityState === 'visible'
                    ) {
                      try {
                        event.target.playVideo?.();
                      } catch {
                        // Ignore
                      }
                    }
                  }, 250);
                }
              } else if (!suppressEmitRef.current && playbackRef.current?.isPlaying) {
                clearAutoPlayRetries();
                callbacksRef.current.onPauseEmit?.(Number(event.target.getCurrentTime?.() || 0));
              }
            } else if (event.data === YTState.ENDED) {
              setLocalPlaying(false);
              clearAutoPlayRetries();
              const endedId = currentVideoIdRef.current || playbackRef.current?.videoId;
              if (endedId) callbacksRef.current.onEndedEmit?.(endedId);
            }
          },
          onError: () => {
            if (deckIdx === activeDeckRef.current) {
              clearAutoPlayRetries();
            }
          },
        },
      });
    }

    loadYouTubeAPI()
      .then((YT) => {
        if (!mounted || !hostRef.current) return;
        playersRef.current[0] = createDeck(YT, 0, hostRef.current);
        playerRef.current = playersRef.current[0];
        if (CAN_CROSSFADE_AUDIO && hostRefB.current) {
          playersRef.current[1] = createDeck(YT, 1, hostRefB.current);
        }
      })
      .catch(() => {});

    return () => {
      mounted = false;
      clearAutoPlayRetries();
      if (crossfadeIntervalRef.current) {
        clearInterval(crossfadeIntervalRef.current);
        crossfadeIntervalRef.current = null;
      }
      if (visualDissolveTimerRef.current) {
        clearTimeout(visualDissolveTimerRef.current);
        visualDissolveTimerRef.current = null;
      }
      if (suppressTimerRef.current) {
        clearTimeout(suppressTimerRef.current);
        suppressTimerRef.current = null;
      }
      for (const p of playersRef.current) {
        try {
          p?.destroy?.();
        } catch {
          // Ignore
        }
      }
      playersRef.current = [null, null];
      readyDecksRef.current = [false, false];
      readyRef.current = false;
    };
  }, []);

  const sourceType = playback?.sourceType || 'youtube';
  const isYouTube = sourceType === 'youtube';
  const isNativeVideo = sourceType === 'video' || sourceType === 'hls';
  const isEmbed = sourceType === 'embed';

  // Pause both YouTube decks cleanly whenever switching to a Movie link (video/hls/embed)
  useEffect(() => {
    if (!isYouTube && readyRef.current) {
      finishCrossfadeEarly();
      suppressEmitRef.current = true;
      for (const p of playersRef.current) {
        try {
          p?.pauseVideo?.();
        } catch {
          // Ignore
        }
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
            const hls = new window.Hls({
              enableWorker: true,
              lowLatencyMode: false,
              startFragPrefetch: true,
              maxBufferLength: 60,        // Keep 60s buffered ahead at all times
              maxMaxBufferLength: 180,    // Allow up to 3 minutes ahead when bandwidth is fast
              maxBufferSize: 120 * 1000 * 1000,
              backBufferLength: 30,
            });
            hls.on(window.Hls.Events.ERROR, (_evt, data) => {
              if (!data?.fatal) return;
              if (data.type === window.Hls.ErrorTypes.NETWORK_ERROR) {
                try {
                  hls.startLoad();
                } catch {
                  // Ignore
                }
              } else if (data.type === window.Hls.ErrorTypes.MEDIA_ERROR) {
                try {
                  hls.recoverMediaError();
                } catch {
                  // Ignore
                }
              }
            });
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
        setBufferedPct(0);
        setVideoBuffering(false);
        video.src = playback.mediaUrl;
        video.load();
      }
    };

    setupSource();

    return () => {
      cancelled = true;
      if (videoStallTimerRef.current) {
        clearTimeout(videoStallTimerRef.current);
        videoStallTimerRef.current = null;
      }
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
        video.play()?.catch(() => {});
      } else {
        video.pause();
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

            // Zero-gap prefetch + Smart Song Transitions (Crossfade on PC, Zero-Gap on iPhone)
            const pb = playbackRef.current;
            const cfSec = Number(crossfadeSecRef.current || 0);
            const hasNextSource = queueCountRef.current > 0 || radioModeRef.current;
            if (pb?.isPlaying && hasNextSource && d > 25 && !crossfadingRef.current) {
              const rem = d - t;
              const np = nextPreviewRef.current;
              const npReady = np && np.forVideoId === pb.videoId && np.track?.videoId;

              // Step 1: Pre-fetch upcoming Radio/Queue track ~22s before current song ends
              if (rem <= 22 && rem > 1 && prefetchRequestedForRef.current !== pb.videoId) {
                prefetchRequestedForRef.current = pb.videoId;
                callbacksRef.current.onPrefetchNext?.(pb.videoId);
              }

              // Step 2: On Desktop, silently cue upcoming track into standby deck ~18s before end
              if (
                CAN_CROSSFADE_AUDIO &&
                cfSec > 0 &&
                npReady &&
                rem <= 18 &&
                rem > cfSec + 1 &&
                cuedDeckVideoRef.current !== np.track.videoId
              ) {
                const standbyIdx = activeDeckRef.current === 0 ? 1 : 0;
                const standbyPlayer = playersRef.current[standbyIdx];
                if (standbyPlayer && readyDecksRef.current[standbyIdx]) {
                  try {
                    standbyPlayer.setVolume?.(0);
                    standbyPlayer.cueVideoById({ videoId: np.track.videoId, startSeconds: 0 });
                    cuedDeckVideoRef.current = np.track.videoId;
                  } catch {
                    // Ignore transient standby cue errors
                  }
                }
              }

              // Step 3: Trigger transition!
              if (cfSec > 0 && npReady) {
                if (CAN_CROSSFADE_AUDIO && rem <= cfSec && rem > 0.6) {
                  startDesktopCrossfade(np.track, pb.videoId);
                } else if (!CAN_CROSSFADE_AUDIO && rem <= Math.min(cfSec, 2.5) && rem > 0.4) {
                  // On iPhone, skip dead Bollywood video outro & dissolve smoothly with zero API wait
                  crossfadingRef.current = true;
                  triggerVisualDissolve(950);
                  callbacksRef.current.onEndedEmit?.(pb.videoId, { transition: 'crossfade' });
                  setTimeout(() => {
                    crossfadingRef.current = false;
                  }, 1500);
                }
              }
            }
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
        if (!hasPlaybackControlRef.current) return;
        const t = Number(playerRef.current?.getCurrentTime?.() || localTime || 0);
        playerRef.current?.playVideo?.();
        onPlayEmit(t);
      },
      onPause: () => {
        if (!hasPlaybackControlRef.current) return;
        const t = Number(playerRef.current?.getCurrentTime?.() || localTime || 0);
        playerRef.current?.pauseVideo?.();
        onPauseEmit(t);
      },
      onSeekTo: (seekTime) => {
        if (!hasPlaybackControlRef.current) return;
        playerRef.current?.seekTo?.(seekTime, true);
        setLocalTime(seekTime);
        onSeekEmit(seekTime);
      },
      onNextTrack: hasPlaybackControlRef.current && (queueCount > 0 || radioMode) ? onNextEmit : null,
    });
  }, [localTime, queueCount, radioMode, hasPlaybackControl]);

  function handleTogglePlayPause() {
    if (!playback?.videoId || isEmbed) return;
    if (!hasPlaybackControl) {
      // Let server respond gently with host toast & keep synced
      onPlayEmit(localTime);
      return;
    }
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
      finishCrossfadeEarly();
      clearAutoPlayRetries();
      nudgingRef.current = false;
      suppressEventsFor(500);
      player?.pauseVideo?.();
      onPauseEmit(current);
    } else {
      suppressEventsFor(500);
      player?.unMute?.();
      player?.playVideo?.();
      ensureYouTubePlaying({ resetBudget: true, allowPendingPlay: true });
      onPlayEmit(current);
    }
  }

  function handleSeekCommit(value) {
    const t = Number(value);
    finishCrossfadeEarly();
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

  function handleViewportFullscreen() {
    // On iOS, native HTML5 video uses webkitEnterFullscreen
    if (isNativeVideo && videoElRef.current?.webkitEnterFullscreen && IS_IOS) {
      try {
        videoElRef.current.webkitEnterFullscreen();
        return;
      } catch {
        // Fall through to CSS pseudo-fullscreen
      }
    }
    if (document.fullscreenElement || document.webkitFullscreenElement) {
      try {
        (document.exitFullscreen || document.webkitExitFullscreen)?.call(document);
      } catch {
        // Ignore
      }
      return;
    }
    if (isPseudoFs) {
      setIsPseudoFs(false);
      return;
    }
    const el = viewportRef.current;
    // iOS Safari/Brave never support requestFullscreen() on a div — use smooth edge-to-edge CSS fullscreen!
    if (IS_IOS || !el || (!el.requestFullscreen && !el.webkitRequestFullscreen)) {
      setIsPseudoFs(true);
      return;
    }
    try {
      const p = el.requestFullscreen ? el.requestFullscreen() : el.webkitRequestFullscreen();
      if (p && typeof p.then === 'function') {
        p.then(() => {
          try {
            window.screen?.orientation?.lock?.('landscape')?.catch?.(() => {});
          } catch {
            // Ignore if orientation lock unavailable
          }
        }).catch(() => setIsPseudoFs(true));
      }
    } catch {
      setIsPseudoFs(true);
    }
  }

  function handleEmbedFullscreen() {
    if (document.fullscreenElement || document.webkitFullscreenElement) {
      try {
        (document.exitFullscreen || document.webkitExitFullscreen)?.call(document);
      } catch {
        // Ignore
      }
      return;
    }
    if (isPseudoFs) {
      setIsPseudoFs(false);
      return;
    }
    const el = embedRef.current;
    if (IS_IOS || !el || (!el.requestFullscreen && !el.webkitRequestFullscreen)) {
      setIsPseudoFs(true);
      return;
    }
    try {
      const p = el.requestFullscreen ? el.requestFullscreen() : el.webkitRequestFullscreen();
      if (p && typeof p.then === 'function') {
        p.then(() => {
          try {
            window.screen?.orientation?.lock?.('landscape')?.catch?.(() => {});
          } catch {
            // Ignore if orientation lock unavailable
          }
        }).catch(() => setIsPseudoFs(true));
      }
    } catch {
      setIsPseudoFs(true);
    }
  }

  const activeDedication =
    playback?.dedication?.text && playback.dedication.timestamp !== dismissedDedicationTs
      ? playback.dedication
      : null;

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

        <div className={`player-card ${isPseudoFs ? 'player-card--pseudo-fs' : ''}`}>
          <div
            ref={viewportRef}
            className={`player-viewport ${
              vibeMode && hasTrack && isYouTube ? 'player-viewport--vibe' : ''
            } ${hasTrack && isEmbed ? 'player-viewport--embed' : ''} ${
              isPseudoFs ? 'player-viewport--pseudo-fs' : ''
            }`}
          >
            {/* YouTube Dual-Deck Stage (Deck B only mounted on Desktop for true audio crossfade) */}
            <div className="yt-host" style={{ display: isYouTube ? 'block' : 'none' }}>
              <div
                className={`yt-deck ${activeDeckIdx === 0 ? 'yt-deck--active' : 'yt-deck--standby'}`}
                style={{ opacity: deckOpacities[0] }}
              >
                <div ref={hostRef} style={{ width: '100%', height: '100%' }} />
              </div>
              {CAN_CROSSFADE_AUDIO && (
                <div
                  className={`yt-deck ${activeDeckIdx === 1 ? 'yt-deck--active' : 'yt-deck--standby'}`}
                  style={{ opacity: deckOpacities[1] }}
                >
                  <div ref={hostRefB} style={{ width: '100%', height: '100%' }} />
                </div>
              )}
              {visualDissolve && <div className="crossfade-dissolve" aria-hidden="true" />}
              {isCrossfading && (
                <div className="crossfade-badge" aria-hidden="true">
                  <Shuffle size={11} />
                  <span>Crossfading…</span>
                </div>
              )}
            </div>

            {/* Direct MP4 / WebM / HLS (.m3u8) Synced Movie Player */}
            {hasTrack && isNativeVideo && (
              <>
                <video
                  ref={videoElRef}
                  className="movie-video-el"
                  controls={hasPlaybackControl}
                  playsInline
                  preload="auto"
                  onLoadedMetadata={(e) => {
                    const d = Number(e.currentTarget.duration || 0);
                    if (Number.isFinite(d) && d > 0) setDuration(d);
                  }}
                  onProgress={(e) => {
                    const v = e.currentTarget;
                    const d = Number(v.duration || 0);
                    if (!Number.isFinite(d) || d <= 0 || !v.buffered?.length) return;
                    const cur = Number(v.currentTime || 0);
                    let end = 0;
                    for (let i = 0; i < v.buffered.length; i++) {
                      const s = v.buffered.start(i);
                      const en = v.buffered.end(i);
                      if (s <= cur + 2 && en > end) end = en;
                    }
                    if (!end) end = v.buffered.end(v.buffered.length - 1);
                    setBufferedPct(Math.min(100, Math.max(0, (end / d) * 100)));
                  }}
                  onWaiting={() => {
                    setVideoBuffering(true);
                    if (videoStallTimerRef.current) clearTimeout(videoStallTimerRef.current);
                    videoStallTimerRef.current = setTimeout(() => {
                      const v = videoElRef.current;
                      if (v && playbackRef.current?.isPlaying && v.readyState < 3) {
                        v.play?.().catch(() => {});
                      }
                    }, 3500);
                  }}
                  onStalled={() => {
                    setVideoBuffering(true);
                    if (videoStallTimerRef.current) clearTimeout(videoStallTimerRef.current);
                    videoStallTimerRef.current = setTimeout(() => {
                      const v = videoElRef.current;
                      if (v && playbackRef.current?.isPlaying) {
                        v.play?.().catch(() => {});
                      }
                    }, 3500);
                  }}
                  onCanPlay={() => {
                    setVideoBuffering(false);
                    if (videoStallTimerRef.current) {
                      clearTimeout(videoStallTimerRef.current);
                      videoStallTimerRef.current = null;
                    }
                  }}
                  onPlaying={() => {
                    setVideoBuffering(false);
                    if (videoStallTimerRef.current) {
                      clearTimeout(videoStallTimerRef.current);
                      videoStallTimerRef.current = null;
                    }
                  }}
                  onPlay={(e) => {
                    setLocalPlaying(true);
                    if (!suppressEmitRef.current && !playbackRef.current?.isPlaying) {
                      onPlayEmit(Number(e.currentTarget.currentTime || 0));
                    }
                  }}
                  onPause={(e) => {
                    setLocalPlaying(false);
                    if (!hasPlaybackControlRef.current) {
                      if (
                        playbackRef.current?.isPlaying &&
                        !suppressEmitRef.current &&
                        document.visibilityState === 'visible'
                      ) {
                        const v = e.currentTarget;
                        setTimeout(() => {
                          if (playbackRef.current?.isPlaying && !hasPlaybackControlRef.current) {
                            v.play?.().catch(() => {});
                          }
                        }, 250);
                      }
                    } else if (!suppressEmitRef.current && playbackRef.current?.isPlaying) {
                      onPauseEmit(Number(e.currentTarget.currentTime || 0));
                    }
                  }}
                  onSeeked={(e) => {
                    if (!suppressEmitRef.current) {
                      onSeekEmit(Number(e.currentTarget.currentTime || 0));
                    }
                  }}
                  onTimeUpdate={(e) => {
                    const v = e.currentTarget;
                    const t = Number(v.currentTime || 0);
                    const d = Number(v.duration || 0);
                    if (Number.isFinite(d) && d > 0) {
                      setDuration(d);
                      if (v.buffered?.length) {
                        let end = 0;
                        for (let i = 0; i < v.buffered.length; i++) {
                          if (v.buffered.start(i) <= t + 2 && v.buffered.end(i) > end) {
                            end = v.buffered.end(i);
                          }
                        }
                        if (end) setBufferedPct(Math.min(100, Math.max(0, (end / d) * 100)));
                      }
                    }
                    if (!isDragging) {
                      setLocalTime(t);
                      onTimeTick?.(t);
                    }
                  }}
                  onEnded={() => {
                    if (playback?.videoId) onEndedEmit(playback.videoId);
                  }}
                />
                {videoBuffering && playback.isPlaying && (
                  <div className="crossfade-badge" aria-live="polite">
                    <span>Buffering…</span>
                  </div>
                )}
              </>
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

            {/* Guest Lock Shield: prevents tapping YouTube/movie directly to pause locally */}
            {hasTrack && !hasPlaybackControl && (isYouTube || isNativeVideo) && (
              <>
                <div
                  className="guest-playback-shield"
                  onClick={(e) => e.stopPropagation()}
                  aria-hidden="true"
                />
                <button
                  type="button"
                  className="guest-fs-btn"
                  onClick={handleViewportFullscreen}
                  title={isFullscreen || isPseudoFs ? 'Exit fullscreen' : 'Fullscreen'}
                  aria-label={isFullscreen || isPseudoFs ? 'Exit fullscreen' : 'Fullscreen'}
                >
                  {isFullscreen || isPseudoFs ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
                </button>
              </>
            )}

            {/* Admin-Only FaceTime-Style Live Glowing Screen Drawing Overlay */}
            {adminUnlocked && socketRef && (
              <LiveDrawOverlay
                socketRef={socketRef}
                connected={connected}
                roomId={roomId}
                adminUnlocked={adminUnlocked}
                drawMode={drawMode}
                onCloseDraw={onCloseDraw}
              />
            )}

            {/* Song Dedication Floating Card (top-left inside player) */}
            {hasTrack && activeDedication && (
              <div className="dedication-card" role="status" aria-live="polite">
                <Mail size={12} className="dedication-card-icon" />
                <div className="dedication-card-body">
                  <span className="dedication-card-text">“{activeDedication.text}”</span>
                  {activeDedication.by && (
                    <span className="dedication-card-by">— {activeDedication.by}</span>
                  )}
                </div>
                <button
                  type="button"
                  className="dedication-card-close"
                  onClick={() => setDismissedDedicationTs(activeDedication.timestamp)}
                  title="Hide note"
                  aria-label="Hide dedication note"
                >
                  <X size={11} />
                </button>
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
                  <div className="now-playing-title-row">
                    <div className="now-playing-title">{playback.title}</div>
                    {adminUnlocked && isYouTube && (
                      <button
                        type="button"
                        className={`like-track-btn ${isCurrentLiked ? 'like-track-btn--active' : ''}`}
                        onClick={() => onToggleLike?.(playback)}
                        title={isCurrentLiked ? 'Remove from Liked Songs' : 'Save to Liked Songs'}
                        aria-label={isCurrentLiked ? 'Remove from Liked Songs' : 'Save to Liked Songs'}
                      >
                        <Heart size={15} fill={isCurrentLiked ? 'currentColor' : 'none'} />
                      </button>
                    )}
                  </div>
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
                  <div className="sleep-wrap" ref={crossfadeMenuRef}>
                    <button
                      type="button"
                      className={`ctrl-btn ${crossfadeSec > 0 ? 'ctrl-btn--crossfade' : ''}`}
                      onClick={() => setCrossfadeMenuOpen((v) => !v)}
                      title={
                        crossfadeSec > 0
                          ? `Song Transitions: ${crossfadeSec}s`
                          : 'Song Transitions: Off'
                      }
                      aria-label="Song Transitions"
                    >
                      <Shuffle size={13} />
                    </button>
                    {crossfadeMenuOpen && (
                      <div className="sleep-popover crossfade-popover">
                        <div className="sleep-title">
                          Transitions {crossfadeSec > 0 ? `• ${crossfadeSec}s` : '• Off'}
                        </div>
                        <div className="crossfade-grid">
                          {CROSSFADE_OPTIONS.map((sec) => (
                            <button
                              key={sec}
                              type="button"
                              className={`sleep-option ${crossfadeSec === sec ? 'crossfade-option--active' : ''}`}
                              onClick={() => {
                                onSetCrossfade?.(sec);
                                setCrossfadeMenuOpen(false);
                              }}
                            >
                              {sec === 0 ? 'Off' : `${sec}s`}
                            </button>
                          ))}
                        </div>
                        <div className="crossfade-note">
                          {CAN_CROSSFADE_AUDIO
                            ? 'Smooth dual-deck audio fade'
                            : 'Zero-gap transition • iOS locks audio fade'}
                        </div>
                      </div>
                    )}
                  </div>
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
                  {hasPlaybackControl ? (
                    <>
                      <button
                        type="button"
                        className="ctrl-btn ctrl-btn--primary"
                        onClick={handleTogglePlayPause}
                        title={playback.isPlaying ? 'Pause' : 'Play'}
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
                    </>
                  ) : (
                    <span className="guest-locked-pill" title={`Only ${hostName || 'Host'} controls play, pause & next`}>
                      🔒 Host
                    </span>
                  )}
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
                    disabled={!hasPlaybackControl}
                    value={Math.min(Math.floor(localTime), Math.floor(duration))}
                    style={
                      isNativeVideo && duration > 0
                        ? {
                            background: (() => {
                              const played = Math.min(100, Math.max(0, (localTime / duration) * 100));
                              const buf = Math.max(played, bufferedPct);
                              return `linear-gradient(to right, var(--rose) 0%, var(--rose) ${played}%, rgba(56, 189, 248, 0.45) ${played}%, rgba(56, 189, 248, 0.45) ${buf}%, rgba(255, 255, 255, 0.14) ${buf}%, rgba(255, 255, 255, 0.14) 100%)`;
                            })(),
                          }
                        : undefined
                    }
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

          {hasTrack && (
            <div className="sleep-wrap" ref={dedicateMenuRef}>
              <button
                type="button"
                className={`moment-pill-btn dedicate-trigger-btn ${
                  playback?.dedication?.text ? 'dedicate-trigger-btn--active' : ''
                }`}
                onClick={() => {
                  setDedicateDraft(playback?.dedication?.text || '');
                  setDedicateOpen((v) => !v);
                }}
                title="Dedicate this song with a note"
                aria-label="Dedicate this song"
              >
                <Mail size={14} />
              </button>
              {dedicateOpen && (
                <form
                  className="sleep-popover dedicate-popover"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const clean = dedicateDraft.trim();
                    onDedicate?.(clean);
                    setDedicateOpen(false);
                  }}
                >
                  <div className="sleep-title">Song Note</div>
                  <div className="dedicate-presets">
                    {DEDICATION_PRESETS.map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        className="dedicate-preset-chip"
                        onClick={() => {
                          onDedicate?.(preset);
                          setDedicateOpen(false);
                        }}
                      >
                        {preset}
                      </button>
                    ))}
                  </div>
                  <input
                    type="text"
                    className="dedicate-input"
                    value={dedicateDraft}
                    onChange={(e) => setDedicateDraft(e.target.value)}
                    placeholder="Write a 1-line note..."
                    maxLength={120}
                    autoFocus
                  />
                  <div className="dedicate-actions">
                    {playback?.dedication?.text && (
                      <button
                        type="button"
                        className="sleep-option sleep-option--off"
                        style={{ gridColumn: 'auto', flex: 1 }}
                        onClick={() => {
                          onDedicate?.('');
                          setDedicateDraft('');
                          setDedicateOpen(false);
                        }}
                      >
                        Clear
                      </button>
                    )}
                    <button type="submit" className="dedicate-send-btn">
                      Send Note
                    </button>
                  </div>
                </form>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
