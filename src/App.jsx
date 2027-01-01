import React, { useEffect, useMemo, useRef, useState } from 'react';
import Navbar from './components/Navbar.jsx';
import LobbyModal from './components/LobbyModal.jsx';
import PlayerStage from './components/PlayerStage.jsx';
import ChatAndQueue from './components/ChatAndQueue.jsx';
import Footer from './components/Footer.jsx';
import Snowfall from './components/Snowfall.jsx';
import {
  Mic,
  MicOff,
  PhoneOff,
} from 'lucide-react';
import { createSyncSocket } from './lib/socket.js';
import { registerHapticLabel, triggerHaptic } from './lib/haptics.js';
import { useVoiceChat } from './lib/useVoiceChat.js';

function getRoomFromUrl() {
  try {
    const params = new URLSearchParams(window.location.search);
    const r = params.get('room');
    if (r) return r.trim().toUpperCase();
  } catch {
    // Ignore
  }
  return '';
}

function updateUrlWithRoom(code) {
  try {
    const url = new URL(window.location.href);
    if (code) {
      url.searchParams.set('room', code);
    } else {
      url.searchParams.delete('room');
    }
    window.history.replaceState({}, '', url.toString());
  } catch {
    // Ignore
  }
}

export default function App() {
  const socketRef = useRef(null);
  const roomIdRef = useRef('');
  const urlRoom = useMemo(() => getRoomFromUrl(), []);

  const [connected, setConnected] = useState(false);
  const [clockOffset, setClockOffset] = useState(0);
  const [roomId, setRoomId] = useState('');
  roomIdRef.current = roomId;
  const [self, setSelf] = useState({ id: '', name: '' });
  const [adminState, setAdminState] = useState({
    unlocked: false,
    brandCredit: '',
    profiles: [],
  });
  const [adminLikes, setAdminLikes] = useState([]);
  const [adminAvatars, setAdminAvatars] = useState({ primary: '', secondary: '' });
  const adminUnlockedRef = useRef(false);
  adminUnlockedRef.current = adminState.unlocked;
  const [participants, setParticipants] = useState([]);
  const [typingMap, setTypingMap] = useState({});
  const [playback, setPlayback] = useState({
    videoId: null,
    title: '',
    author: '',
    thumbnail: '',
    duration: '',
    isPlaying: false,
    currentTime: 0,
    serverTime: Date.now(),
  });
  const [playbackVersion, setPlaybackVersion] = useState(0);
  const [liveTime, setLiveTime] = useState(0);
  const [liveDuration, setLiveDuration] = useState(0);
  const [queue, setQueue] = useState([]);
  const [radioMode, setRadioMode] = useState(true);
  const [crossfadeSec, setCrossfadeSec] = useState(6);
  const [nextPreview, setNextPreview] = useState(null);
  const [sleepEndsAt, setSleepEndsAt] = useState(null);
  const [hostState, setHostState] = useState({
    enabled: false,
    hostId: null,
    hostName: '',
  });
  const [ambientLight, setAmbientLight] = useState(true);
  const [messages, setMessages] = useState([]);
  const [reactions, setReactions] = useState([]);
  const [moments, setMoments] = useState([]);
  const [vibeMode, setVibeMode] = useState(false);
  const [drawMode, setDrawMode] = useState(false);
  const [lobbyOpen, setLobbyOpen] = useState(true);
  const [toast, setToast] = useState('');
  const toastTimerRef = useRef(null);
  const hapticLabelRef = useRef(null);
  const lastRoomRef = useRef({ roomId: '', name: '' });

  useEffect(() => {
    registerHapticLabel(hapticLabelRef.current);
    return () => registerHapticLabel(null);
  }, []);

  function readLocalLikesBackup() {
    try {
      const raw = localStorage.getItem('a2sync_admin_likes');
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  function saveLocalLikesBackup(items) {
    try {
      localStorage.setItem('a2sync_admin_likes', JSON.stringify(items || []));
    } catch {
      // Ignore quota errors
    }
  }

  async function loadAdminLikes(tokenOverride = '') {
    try {
      const token = tokenOverride || localStorage.getItem('a2sync_admin_token') || '';
      if (!token) return;
      const res = await fetch('/api/admin/likes', {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.ok) return;
      const serverItems = Array.isArray(data.items) ? data.items : [];
      const backup = readLocalLikesBackup();
      if (serverItems.length === 0 && backup.length > 0) {
        // Restore browser backup automatically if server disk reset (e.g. Render redeploy)
        const syncRes = await fetch('/api/admin/likes/sync', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ items: backup }),
        });
        const syncData = await syncRes.json().catch(() => ({}));
        if (syncRes.ok && Array.isArray(syncData?.items)) {
          setAdminLikes(syncData.items);
          saveLocalLikesBackup(syncData.items);
          return;
        }
      }
      setAdminLikes(serverItems);
      saveLocalLikesBackup(serverItems);
    } catch {
      const fallback = readLocalLikesBackup();
      if (fallback.length > 0) setAdminLikes(fallback);
    }
  }

  function readLocalAvatarsBackup() {
    try {
      const raw = localStorage.getItem('a2sync_admin_avatars');
      const parsed = raw ? JSON.parse(raw) : null;
      if (parsed && typeof parsed === 'object') {
        return {
          primary: typeof parsed.primary === 'string' ? parsed.primary : '',
          secondary: typeof parsed.secondary === 'string' ? parsed.secondary : '',
        };
      }
    } catch {
      // Ignore
    }
    return { primary: '', secondary: '' };
  }

  function saveLocalAvatarsBackup(avatars) {
    try {
      localStorage.setItem(
        'a2sync_admin_avatars',
        JSON.stringify({
          primary: avatars?.primary || '',
          secondary: avatars?.secondary || '',
        })
      );
    } catch {
      // Ignore
    }
  }

  async function loadAdminAvatars(tokenOverride = '') {
    try {
      const token = tokenOverride || localStorage.getItem('a2sync_admin_token') || '';
      if (!token) return;
      const res = await fetch('/api/admin/avatars', {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.ok || !data.avatars) return;
      const serverAvatars = {
        primary: data.avatars.primary || '',
        secondary: data.avatars.secondary || '',
      };
      const backup = readLocalAvatarsBackup();
      if (
        (!serverAvatars.primary && backup.primary) ||
        (!serverAvatars.secondary && backup.secondary)
      ) {
        const syncRes = await fetch('/api/admin/avatars/sync', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ avatars: backup }),
        });
        const syncData = await syncRes.json().catch(() => ({}));
        if (syncRes.ok && syncData?.avatars) {
          setAdminAvatars(syncData.avatars);
          saveLocalAvatarsBackup(syncData.avatars);
          return;
        }
      }
      setAdminAvatars(serverAvatars);
      saveLocalAvatarsBackup(serverAvatars);
    } catch {
      setAdminAvatars(readLocalAvatarsBackup());
    }
  }

  async function handleSaveAvatar(slot, dataUrl) {
    if (!adminState.unlocked || (slot !== 'primary' && slot !== 'secondary')) {
      return { ok: false, error: 'Unlock admin mode first.' };
    }
    try {
      const token = localStorage.getItem('a2sync_admin_token') || '';
      const res = await fetch('/api/admin/avatars', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ slot, dataUrl: dataUrl || '' }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.ok || !data.avatars) {
        return { ok: false, error: data?.error || 'Could not save photo.' };
      }
      setAdminAvatars(data.avatars);
      saveLocalAvatarsBackup(data.avatars);
      showToast(dataUrl ? 'Profile photo updated' : 'Profile photo removed');
      return { ok: true };
    } catch {
      return { ok: false, error: 'Network error.' };
    }
  }

  // Silently restore unlocked private mode via Authorization Bearer header (never query string)
  useEffect(() => {
    try {
      const savedToken = localStorage.getItem('a2sync_admin_token');
      if (!savedToken) return;
      fetch('/api/admin/verify', {
        headers: { Authorization: `Bearer ${savedToken}` },
      })
        .then((r) => r.json())
        .then((data) => {
          if (data?.ok) {
            setAdminState({
              unlocked: true,
              brandCredit: data.brandCredit || '',
              profiles: Array.isArray(data.profiles) ? data.profiles : [],
            });
            loadAdminLikes(savedToken);
            loadAdminAvatars(savedToken);
          } else {
            localStorage.removeItem('a2sync_admin_token');
          }
        })
        .catch(() => {});
    } catch {
      // Ignore
    }
  }, []);

  async function handleAdminUnlock(pin) {
    try {
      const res = await fetch('/api/admin/unlock', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pin }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.ok) {
        return { ok: false, error: data?.error || 'Incorrect PIN' };
      }
      setAdminState({
        unlocked: true,
        brandCredit: data.brandCredit || '',
        profiles: Array.isArray(data.profiles) ? data.profiles : [],
      });
      try {
        if (data.token) localStorage.setItem('a2sync_admin_token', data.token);
      } catch {
        // Ignore
      }
      loadAdminLikes(data.token || '');
      loadAdminAvatars(data.token || '');

      const autoName = String(data.autoName || '').trim();
      const targetRoomId = String(data.activeRoomId || '').trim();
      if (autoName) {
        setSelf((s) => ({ ...s, name: autoName }));
        try {
          localStorage.setItem('a2sync_name', autoName);
        } catch {
          // Ignore
        }
      }

      // If an active admin room exists and we're not already in a room, enter it directly!
      if (!roomIdRef.current && targetRoomId && autoName) {
        socketRef.current?.emit('room:join', { roomId: targetRoomId, name: autoName });
        showToast(`Welcome ${autoName} • Joining ${targetRoomId}`);
      } else if (data.profileSlot === 'secondary' && autoName && !roomIdRef.current) {
        showToast(`Welcome ${autoName} • Tap Create Room`);
      } else if (autoName) {
        showToast(`Welcome ${autoName}`);
      } else {
        showToast('Unlocked');
      }

      return {
        ok: true,
        profiles: data.profiles || [],
        autoName,
        profileSlot: data.profileSlot || 'primary',
        activeRoomId: targetRoomId || null,
      };
    } catch {
      return { ok: false, error: 'Network error' };
    }
  }

  async function handleFetchAdminStats() {
    try {
      const token = localStorage.getItem('a2sync_admin_token') || '';
      if (!token) return null;
      const res = await fetch('/api/admin/stats', {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) return null;
      return await res.json();
    } catch {
      return null;
    }
  }

  function handleAdminLock() {
    try {
      const token = localStorage.getItem('a2sync_admin_token') || '';
      if (token) {
        fetch('/api/admin/logout', {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}` },
        }).catch(() => {});
      }
      localStorage.removeItem('a2sync_admin_token');
    } catch {
      // Ignore
    }
    setAdminState({ unlocked: false, brandCredit: '', profiles: [] });
    setAdminLikes([]);
    setAdminAvatars({ primary: '', secondary: '' });
    setDrawMode(false);
    showToast('Locked');
  }

  async function handleToggleLike(track) {
    if (!adminState.unlocked || !track?.title) return;
    if (track.sourceType && track.sourceType !== 'youtube') return;
    try {
      const token = localStorage.getItem('a2sync_admin_token') || '';
      const res = await fetch('/api/admin/likes/toggle', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          track: {
            videoId: track.videoId || '',
            title: track.title,
            author: track.author || 'YouTube',
            duration: track.duration || '',
            thumbnail: track.thumbnail || '',
            source: 'youtube',
          },
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data?.ok && Array.isArray(data.items)) {
        setAdminLikes(data.items);
        saveLocalLikesBackup(data.items);
        triggerHaptic(18);
        showToast(data.liked ? 'Saved to Liked Songs' : 'Removed from Liked Songs');
      }
    } catch {
      showToast('Could not update Liked Songs');
    }
  }

  async function handleRemoveLike(item) {
    if (!adminState.unlocked || !item) return;
    try {
      const token = localStorage.getItem('a2sync_admin_token') || '';
      const res = await fetch('/api/admin/likes/remove', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ id: item.id, videoId: item.videoId || '' }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data?.ok && Array.isArray(data.items)) {
        setAdminLikes(data.items);
        saveLocalLikesBackup(data.items);
      }
    } catch {
      // Ignore
    }
  }

  async function resolveLikedTrack(item) {
    if (item?.videoId) {
      return {
        videoId: item.videoId,
        title: item.title,
        author: item.author || 'YouTube',
        duration: item.duration || '',
        thumbnail: item.thumbnail || `https://i.ytimg.com/vi/${item.videoId}/hqdefault.jpg`,
      };
    }
    const query = `${item.title} ${item.author || ''}`.trim();
    const res = await fetch(`/api/search?q=${encodeURIComponent(query)}`);
    if (!res.ok) return null;
    const data = await res.json().catch(() => ({}));
    const first = Array.isArray(data?.items) ? data.items[0] : null;
    if (!first?.videoId) return null;

    // Cache resolved YouTube ID permanently back into Liked Songs
    try {
      const token = localStorage.getItem('a2sync_admin_token') || '';
      const upRes = await fetch('/api/admin/likes/update', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          id: item.id,
          videoId: first.videoId,
          thumbnail: first.thumbnail || '',
          duration: first.duration || item.duration || '',
        }),
      });
      const upData = await upRes.json().catch(() => ({}));
      if (upRes.ok && Array.isArray(upData?.items)) {
        setAdminLikes(upData.items);
        saveLocalLikesBackup(upData.items);
      }
    } catch {
      // Ignore cache error
    }

    return {
      videoId: first.videoId,
      title: item.title || first.title,
      author: item.author || first.author,
      duration: first.duration || item.duration || '',
      thumbnail: first.thumbnail || item.thumbnail || `https://i.ytimg.com/vi/${first.videoId}/hqdefault.jpg`,
    };
  }

  async function handlePlayLikedItem(item) {
    if (!roomId) {
      setLobbyOpen(true);
      return null;
    }
    try {
      const track = await resolveLikedTrack(item);
      if (!track) {
        showToast('Could not match that song on YouTube');
        return null;
      }
      handlePlayNow(track);
      return track;
    } catch {
      showToast('Could not play that song');
      return null;
    }
  }

  async function handleQueueLikedItem(item) {
    if (!roomId) {
      setLobbyOpen(true);
      return null;
    }
    try {
      const track = await resolveLikedTrack(item);
      if (!track) {
        showToast('Could not match that song on YouTube');
        return null;
      }
      handleQueueAdd(track);
      return track;
    } catch {
      showToast('Could not queue that song');
      return null;
    }
  }

  async function handleShuffleLiked() {
    if (!adminLikes.length) return;
    if (!roomId) {
      setLobbyOpen(true);
      return;
    }
    const pool = [...adminLikes];
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    const first = pool[0];
    const resolvedFirst = await resolveLikedTrack(first);
    if (resolvedFirst) {
      handlePlayNow(resolvedFirst);
      showToast(`Shuffling ${Math.min(pool.length, 10)} liked songs`);
    }
    for (const next of pool.slice(1, 10)) {
      if (!next.videoId) continue; // Queue instantly for cached songs without slowing down UX
      socketRef.current?.emit('queue:add', {
        roomId,
        track: {
          videoId: next.videoId,
          title: next.title,
          author: next.author,
          duration: next.duration,
          thumbnail: next.thumbnail,
        },
      });
    }
  }

  async function handleQueueAllLiked() {
    if (!adminLikes.length) return;
    if (!roomId) {
      setLobbyOpen(true);
      return;
    }
    const ready = adminLikes.filter((x) => Boolean(x.videoId)).slice(0, 20);
    if (ready.length === 0) {
      showToast('Tap a song once to load it from YouTube first');
      return;
    }
    for (const next of ready) {
      socketRef.current?.emit('queue:add', {
        roomId,
        track: {
          videoId: next.videoId,
          title: next.title,
          author: next.author,
          duration: next.duration,
          thumbnail: next.thumbnail,
        },
      });
    }
    showToast(`Queued ${ready.length} liked songs`);
  }

  async function handleImportSpotify(url) {
    try {
      const token = localStorage.getItem('a2sync_admin_token') || '';
      const res = await fetch('/api/admin/likes/import-spotify', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ url }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.ok) {
        return { ok: false, error: data?.error || 'Import failed.' };
      }
      if (Array.isArray(data.items)) {
        setAdminLikes(data.items);
        saveLocalLikesBackup(data.items);
      }
      showToast(`Imported ${data.imported} songs from Spotify`);
      return { ok: true, imported: data.imported, playlistName: data.playlistName };
    } catch {
      return { ok: false, error: 'Network error while importing.' };
    }
  }

  function showToast(text) {
    setToast(text);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(''), 2600);
  }

  const voice = useVoiceChat({
    socketRef,
    connected,
    roomId,
    adminUnlocked: adminState.unlocked,
    onToast: showToast,
  });

  useEffect(() => {
    const socket = createSyncSocket();
    socketRef.current = socket;

    function calibrateClock() {
      const samples = [];
      let done = 0;
      const runOne = () => {
        const sent = Date.now();
        socket.emit('time:ping', sent, (res) => {
          if (res?.serverTime) {
            const rtt = Date.now() - sent;
            samples.push({ rtt, offset: res.serverTime + rtt / 2 - Date.now() });
          }
          done++;
          if (done < 3) {
            setTimeout(runOne, 120);
          } else if (samples.length > 0) {
            // Use the lowest-RTT sample for sharpest clock alignment on mobile networks
            samples.sort((a, b) => a.rtt - b.rtt);
            setClockOffset(samples[0].offset);
          }
        });
      };
      runOne();
    }

    socket.on('connect', () => {
      setConnected(true);
      calibrateClock();
      if (lastRoomRef.current.roomId) {
        socket.emit('room:join', {
          roomId: lastRoomRef.current.roomId,
          name: lastRoomRef.current.name,
          rejoin: true,
        });
      }
    });

    socket.on('disconnect', () => {
      setConnected(false);
    });

    socket.on('room:joined', ({ room, self: joinedSelf, serverTime, reconnected }) => {
      if (serverTime) setClockOffset(serverTime - Date.now());
      const isSilentRejoin = Boolean(reconnected) && roomIdRef.current === room.id;
      setRoomId(room.id);
      setSelf(joinedSelf);
      setParticipants(room.participants || []);
      setPlayback((prev) => {
        const sameVideo = prev.videoId && prev.videoId === room.playback?.videoId;
        // On silent reconnect while watching the same movie/song, avoid force-seeking/reloading!
        return {
          ...room.playback,
          _forceSeek: isSilentRejoin && sameVideo ? false : true,
        };
      });
      setPlaybackVersion((v) => v + 1);
      setQueue(room.queue || []);
      setRadioMode(room.radioMode !== false);
      setCrossfadeSec(typeof room.crossfadeSec === 'number' ? room.crossfadeSec : 6);
      if (!isSilentRejoin) setNextPreview(null);
      setSleepEndsAt(room.sleepEndsAt || null);
      setHostState({
        enabled: Boolean(room.hostControlEnabled),
        hostId: room.hostId || null,
        hostName: room.hostName || '',
      });
      setMessages(room.messages || []);
      setTypingMap({});
      setLobbyOpen(false);
      lastRoomRef.current = { roomId: room.id, name: joinedSelf.name };
      updateUrlWithRoom(room.id);
      try {
        localStorage.setItem('a2sync_name', joinedSelf.name);
      } catch {
        // Ignore
      }
      if (!isSilentRejoin) {
        showToast(`Joined room ${room.id}`);
      }
    });

    socket.on('room:participants', (list) => setParticipants(list || []));
    socket.on('room:settings', ({ radioMode: nextRadio, crossfadeSec: nextCrossfade }) => {
      if (typeof nextRadio === 'boolean') setRadioMode(nextRadio);
      if (typeof nextCrossfade === 'number') setCrossfadeSec(nextCrossfade);
    });
    socket.on('player:nextPreview', (data) => {
      if (data?.forVideoId) {
        setNextPreview(data?.track?.videoId ? data : null);
      }
    });
    socket.on('sleep:updated', ({ sleepEndsAt: nextSleep }) => {
      setSleepEndsAt(nextSleep || null);
    });
    socket.on('room:host', ({ hostControlEnabled, hostId, hostName }) => {
      setHostState({
        enabled: Boolean(hostControlEnabled),
        hostId: hostId || null,
        hostName: hostName || '',
      });
    });
    socket.on('player:dedication', ({ videoId, dedication }) => {
      setPlayback((prev) =>
        prev.videoId === videoId ? { ...prev, dedication: dedication || null } : prev
      );
      if (dedication?.text) {
        showToast(`💌 Note from ${dedication.by || 'Partner'}`);
      }
    });
    socket.on('room:error', (err) => showToast(err?.message || 'Room error'));
    socket.on('admin:avatars-changed', () => {
      if (adminUnlockedRef.current) loadAdminAvatars();
    });

    socket.on('player:state', ({ playback: nextPlayback, forceSeek, reason, actorId, crossfade }) => {
      if (!nextPlayback) return;
      if (reason === 'auto-next' || reason === 'radio-next') {
        showToast(
          `${crossfade ? 'Crossfade • ' : ''}${reason === 'radio-next' ? 'Radio' : 'Up next'}: ${String(nextPlayback.title || '').slice(0, 32)}`
        );
      }
      setPlayback((prev) => {
        if (prev.videoId !== nextPlayback.videoId) {
          setLiveDuration(0);
          setLiveTime(0);
          setNextPreview((np) => (np?.forVideoId === nextPlayback.videoId ? np : null));
        }
        return {
          ...nextPlayback,
          _forceSeek: Boolean(forceSeek),
          _reason: reason || '',
          _actorId: actorId || '',
          _crossfade: Boolean(crossfade),
        };
      });
      setPlaybackVersion((v) => v + 1);
    });

    socket.on('queue:updated', (nextQueue) => setQueue(nextQueue || []));

    socket.on('chat:message', (msg) => {
      setMessages((prev) => [...prev.slice(-199), msg]);
    });

    socket.on('chat:reaction', ({ messageId, reactions: nextReactions }) => {
      setMessages((prev) =>
        prev.map((m) => (m.id === messageId ? { ...m, reactions: nextReactions || {} } : m))
      );
    });

    socket.on('chat:typing', ({ id, name, isTyping }) => {
      setTypingMap((prev) => {
        const next = { ...prev };
        if (isTyping) next[id] = name;
        else delete next[id];
        return next;
      });
    });

    socket.on('reaction:burst', (rx) => {
      setReactions((prev) => [...prev.slice(-44), rx]);
      setTimeout(() => {
        setReactions((prev) => prev.filter((item) => item.id !== rx.id));
      }, (rx.duration || 2400) + 150);
    });

    socket.on('moment:burst', (mm) => {
      try {
        navigator.vibrate?.(mm.type === 'miss' ? [45, 40, 80] : [90, 50, 90]);
      } catch {
        // Ignore on unsupported devices
      }
      setMoments((prev) => [...prev.slice(-2), mm]);
      setTimeout(() => {
        setMoments((prev) => prev.filter((item) => item.id !== mm.id));
      }, 3600);
    });

    const pingInterval = setInterval(() => {
      if (socket.connected) calibrateClock();
    }, 15000);

    try {
      const savedName = localStorage.getItem('a2sync_name');
      if (savedName) setSelf((s) => ({ ...s, name: savedName }));
    } catch {
      // Ignore
    }

    return () => {
      clearInterval(pingInterval);
      socket.disconnect();
    };
  }, []);

  function handleCreateRoom(name) {
    let adminToken = '';
    try {
      adminToken = localStorage.getItem('a2sync_admin_token') || '';
    } catch {
      // Ignore
    }
    socketRef.current?.emit('room:create', { name, adminToken });
  }

  function handleTransferHost() {
    if (!roomId || !hostState.enabled) return;
    if (hostState.hostId !== self.id) return;
    const target = participants.find((p) => p.id !== self.id);
    if (!target) {
      showToast('Wait for partner to join first');
      return;
    }
    socketRef.current?.emit('room:transferHost', { roomId, targetId: target.id });
  }

  function handleJoinRoom(code, name) {
    socketRef.current?.emit('room:join', { roomId: code, name });
  }

  function handlePlayNow(track) {
    if (!roomId) {
      setLobbyOpen(true);
      return;
    }
    if (hostState.enabled && hostState.hostId && hostState.hostId !== self.id) {
      handleQueueAdd(track);
      showToast(`Only ${hostState.hostName || 'host'} can play directly — added to queue`);
      return;
    }
    let adminToken = '';
    try {
      adminToken = localStorage.getItem('a2sync_admin_token') || '';
    } catch {
      // Ignore
    }
    socketRef.current?.emit('player:load', { roomId, track, autoplay: true, adminToken });
  }

  function handleQueueAdd(track) {
    if (!roomId) {
      setLobbyOpen(true);
      return;
    }
    socketRef.current?.emit('queue:add', { roomId, track });
    showToast(`Queued "${track.title.slice(0, 26)}${track.title.length > 26 ? '…' : ''}"`);
  }

  function handlePlayEmit(currentTime) {
    const rid = roomIdRef.current;
    if (!rid) return;
    if (hostState.enabled && hostState.hostId && hostState.hostId !== self.id) {
      showToast(`👑 Only ${hostState.hostName || 'the host'} controls play/pause`);
      return;
    }
    setPlayback((prev) => ({
      ...prev,
      isPlaying: true,
      currentTime,
      serverTime: Date.now() + clockOffset,
    }));
    socketRef.current?.emit('player:play', { roomId: rid, currentTime });
  }

  function handlePauseEmit(currentTime) {
    const rid = roomIdRef.current;
    if (!rid) return;
    if (hostState.enabled && hostState.hostId && hostState.hostId !== self.id) {
      showToast(`👑 Only ${hostState.hostName || 'the host'} controls play/pause`);
      return;
    }
    setPlayback((prev) => ({
      ...prev,
      isPlaying: false,
      currentTime,
      serverTime: Date.now() + clockOffset,
    }));
    socketRef.current?.emit('player:pause', { roomId: rid, currentTime });
  }

  function handleSeekEmit(currentTime) {
    const rid = roomIdRef.current;
    if (!rid) return;
    if (hostState.enabled && hostState.hostId && hostState.hostId !== self.id) {
      showToast(`👑 Only ${hostState.hostName || 'the host'} controls play/pause`);
      return;
    }
    socketRef.current?.emit('player:seek', {
      roomId: rid,
      currentTime,
      isPlaying: Boolean(playback.isPlaying),
    });
  }

  function handleEndedEmit(videoId, opts = {}) {
    const rid = roomIdRef.current;
    if (!rid) return;
    socketRef.current?.emit('player:ended', {
      roomId: rid,
      videoId,
      transition: opts?.transition || '',
    });
  }

  function handleSetCrossfade(seconds) {
    const sec = Number(seconds) || 0;
    if (!roomId) {
      setCrossfadeSec(sec);
      return;
    }
    socketRef.current?.emit('room:crossfade', { roomId, seconds: sec });
  }

  function handlePrefetchNext(forVideoId) {
    const rid = roomIdRef.current;
    if (!rid || !forVideoId) return;
    socketRef.current?.emit('queue:prefetchNext', { roomId: rid, forVideoId });
  }

  function handleNextEmit() {
    if (!roomId) return;
    if (hostState.enabled && hostState.hostId && hostState.hostId !== self.id) {
      showToast(`Only ${hostState.hostName || 'host'} controls next song`);
      return;
    }
    socketRef.current?.emit('queue:playNext', { roomId });
  }

  function handleDedicateSong(text) {
    if (!roomId || !playback?.videoId) {
      showToast('Play a song first to add a dedication note');
      return;
    }
    socketRef.current?.emit('player:dedicate', { roomId, text });
  }

  function handleToggleRadio() {
    if (!roomId) {
      setRadioMode((v) => !v);
      return;
    }
    socketRef.current?.emit('room:radio', { roomId, enabled: !radioMode });
  }

  function handleSetSleepTimer(minutes) {
    if (!roomId) {
      showToast('Join a room first to set a sleep timer');
      return;
    }
    socketRef.current?.emit('sleep:set', { roomId, minutes });
  }

  function handlePlayQueueItem(queueId) {
    if (!roomId) return;
    if (hostState.enabled && hostState.hostId && hostState.hostId !== self.id) {
      showToast(`Only ${hostState.hostName || 'host'} controls playback`);
      return;
    }
    socketRef.current?.emit('queue:playNext', { roomId, queueId });
  }

  function handleRemoveQueueItem(queueId) {
    if (!roomId) return;
    socketRef.current?.emit('queue:remove', { roomId, queueId });
  }

  function handleResync() {
    socketRef.current?.emit('sync:request');
    showToast('Resynced with room clock');
  }

  function handleSendMessage(text, replyTo = null) {
    if (!roomId) return;
    socketRef.current?.emit('chat:send', { roomId, text, replyTo });
  }

  function handleReactToMessage(messageId, emoji) {
    if (!roomId) return;
    socketRef.current?.emit('chat:react', { roomId, messageId, emoji });
  }

  function handleTypingChange(isTyping) {
    if (!roomId) return;
    socketRef.current?.emit('chat:typing', { roomId, isTyping });
  }

  function handleReaction(emoji) {
    if (!roomId) {
      showToast('Join a room first to react live');
      return;
    }
    triggerHaptic(20);
    socketRef.current?.emit('reaction:send', { roomId, emoji });
  }

  function handleMoment(type) {
    if (!roomId) {
      showToast('Join a room first to send a moment');
      return;
    }
    triggerHaptic(32);
    socketRef.current?.emit('moment:send', { roomId, type });
  }

  async function handleCopyRoomLink() {
    const link = roomId
      ? `${window.location.origin}/?room=${encodeURIComponent(roomId)}`
      : window.location.origin;
    try {
      await navigator.clipboard.writeText(link);
      showToast(`Copied invite link for ${roomId}`);
    } catch {
      showToast(link);
    }
  }

  const typingUsers = Object.entries(typingMap)
    .filter(([id]) => id !== self.id)
    .map(([, name]) => name);

  const hasPlaybackControl =
    !hostState.enabled || !hostState.hostId || hostState.hostId === self.id;

  return (
    <div className="app-shell">
      <Snowfall />
      <Navbar
        roomId={roomId}
        participants={participants}
        selfId={self.id}
        selfName={self.name}
        adminState={adminState}
        hostState={hostState}
        onTransferHost={handleTransferHost}
        vibeMode={vibeMode}
        voiceActive={voice.voiceActive}
        voiceConnecting={voice.connecting}
        voiceMuted={voice.muted}
        drawMode={drawMode}
        onToggleDraw={() => {
          if (!roomId) {
            showToast('Join a room first to draw live');
            return;
          }
          setDrawMode((v) => !v);
        }}
        onToggleVoice={() => (voice.voiceActive ? voice.leaveVoice() : voice.joinVoice())}
        onToggleVibe={() => setVibeMode((v) => !v)}
        onOpenLobby={() => setLobbyOpen(true)}
        onPlayNow={handlePlayNow}
        onQueueAdd={handleQueueAdd}
      />

      <main className="main-workspace">
        <PlayerStage
          playback={playback}
          playbackVersion={playbackVersion}
          clockOffset={clockOffset}
          selfId={self.id}
          participants={participants}
          adminUnlocked={adminState.unlocked}
          socketRef={socketRef}
          connected={connected}
          roomId={roomId}
          drawMode={drawMode}
          onCloseDraw={() => setDrawMode(false)}
          hasPlaybackControl={hasPlaybackControl}
          hostName={hostState.enabled ? hostState.hostName : ''}
          isCurrentLiked={Boolean(
            playback?.videoId && adminLikes.some((x) => x.videoId && x.videoId === playback.videoId)
          )}
          onToggleLike={handleToggleLike}
          queueCount={queue.length}
          radioMode={radioMode}
          crossfadeSec={crossfadeSec}
          nextPreview={nextPreview}
          sleepEndsAt={sleepEndsAt}
          ambientLight={ambientLight}
          vibeMode={vibeMode}
          reactions={reactions}
          moments={moments}
          onPlayEmit={handlePlayEmit}
          onPauseEmit={handlePauseEmit}
          onSeekEmit={handleSeekEmit}
          onEndedEmit={handleEndedEmit}
          onNextEmit={handleNextEmit}
          onToggleRadio={handleToggleRadio}
          onDedicate={handleDedicateSong}
          onSetCrossfade={handleSetCrossfade}
          onPrefetchNext={handlePrefetchNext}
          onSetSleepTimer={handleSetSleepTimer}
          onToggleAmbient={() => setAmbientLight((v) => !v)}
          onResync={handleResync}
          onLoadStarter={handlePlayNow}
          onReaction={handleReaction}
          onMoment={handleMoment}
          onToggleVibe={() => setVibeMode((v) => !v)}
          onTimeTick={setLiveTime}
          onDurationChange={setLiveDuration}
        />

        <ChatAndQueue
          messages={messages}
          queue={queue}
          selfId={self.id}
          playback={playback}
          liveTime={liveTime}
          liveDuration={liveDuration}
          typingUsers={typingUsers}
          adminProfiles={adminState.profiles}
          adminUnlocked={adminState.unlocked}
          adminAvatars={adminAvatars}
          hostName={hostState.enabled ? hostState.hostName : ''}
          likedSongs={adminLikes}
          onPlayLikedItem={handlePlayLikedItem}
          onQueueLikedItem={handleQueueLikedItem}
          onRemoveLike={handleRemoveLike}
          onShuffleLiked={handleShuffleLiked}
          onQueueAllLiked={handleQueueAllLiked}
          onImportSpotify={handleImportSpotify}
          onSendMessage={handleSendMessage}
          onReactToMessage={handleReactToMessage}
          onTypingChange={handleTypingChange}
          onReaction={handleReaction}
          onPlayQueueItem={handlePlayQueueItem}
          onRemoveQueueItem={handleRemoveQueueItem}
          onSeekToTime={handleSeekEmit}
        />
      </main>

      <Footer
        roomId={roomId}
        connected={connected}
        brandCredit={adminState.unlocked ? adminState.brandCredit : ''}
        onCopyRoom={handleCopyRoomLink}
      />

      <LobbyModal
        isOpen={lobbyOpen}
        roomId={roomId}
        initialRoomCode={urlRoom}
        selfName={self.name}
        adminState={adminState}
        onAdminUnlock={handleAdminUnlock}
        onAdminLock={handleAdminLock}
        onFetchStats={handleFetchAdminStats}
        onClose={() => setLobbyOpen(false)}
        onCreateRoom={handleCreateRoom}
        onJoinRoom={handleJoinRoom}
        onToast={showToast}
      />

      {toast && <div className="toast">{toast}</div>}

      {/* Admin-Only Floating Live Voice Pill (only shown while in a live call) */}
      {adminState.unlocked && voice.voiceActive && (
        <div className="voice-floating-bar" role="status" aria-live="polite">
          <div className={`voice-status-dot ${voice.localSpeaking ? 'voice-status-dot--speaking' : ''}`} />
          <div className="voice-meta">
            <span className="voice-title">
              {voice.peers.length > 0
                ? voice.peers.map((p) => p.name).join(', ')
                : 'Waiting in voice...'}
            </span>
            <span className="voice-sub">
              {voice.peers.some((p) => p.speaking)
                ? 'Speaking...'
                : voice.muted
                ? 'Mic muted'
                : voice.peers.length > 0
                ? 'Live voice connected'
                : 'Tap Voice on partner device'}
            </span>
          </div>
          <button
            type="button"
            className={`voice-ctrl-btn ${voice.muted ? 'voice-ctrl-btn--muted' : ''}`}
            onClick={voice.toggleMute}
            title={voice.muted ? 'Unmute mic' : 'Mute mic'}
            aria-label={voice.muted ? 'Unmute microphone' : 'Mute microphone'}
          >
            {voice.muted ? <MicOff size={15} /> : <Mic size={15} />}
          </button>
          <button
            type="button"
            className="voice-ctrl-btn voice-ctrl-btn--end"
            onClick={voice.leaveVoice}
            title="Leave live voice"
            aria-label="Leave live voice"
          >
            <PhoneOff size={15} />
          </button>
        </div>
      )}

      {/* Hidden native switch input for iOS 17.4+/18+ Taptic Engine click feedback */}
      <label
        ref={hapticLabelRef}
        htmlFor="a2sync-haptic-switch"
        aria-hidden="true"
        style={{
          position: 'fixed',
          top: -9999,
          left: -9999,
          opacity: 0,
          pointerEvents: 'none',
          width: 1,
          height: 1,
          overflow: 'hidden',
        }}
      >
        <input
          id="a2sync-haptic-switch"
          type="checkbox"
          switch=""
          tabIndex={-1}
        />
      </label>
    </div>
  );
}
