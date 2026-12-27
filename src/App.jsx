import React, { useEffect, useMemo, useRef, useState } from 'react';
import Navbar from './components/Navbar.jsx';
import LobbyModal from './components/LobbyModal.jsx';
import PlayerStage from './components/PlayerStage.jsx';
import ChatAndQueue from './components/ChatAndQueue.jsx';
import Footer from './components/Footer.jsx';
import Snowfall from './components/Snowfall.jsx';
import { createSyncSocket } from './lib/socket.js';
import { registerHapticLabel, triggerHaptic } from './lib/haptics.js';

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
  const [ambientLight, setAmbientLight] = useState(true);
  const [messages, setMessages] = useState([]);
  const [reactions, setReactions] = useState([]);
  const [moments, setMoments] = useState([]);
  const [vibeMode, setVibeMode] = useState(false);
  const [lobbyOpen, setLobbyOpen] = useState(true);
  const [toast, setToast] = useState('');
  const toastTimerRef = useRef(null);
  const hapticLabelRef = useRef(null);
  const lastRoomRef = useRef({ roomId: '', name: '' });

  useEffect(() => {
    registerHapticLabel(hapticLabelRef.current);
    return () => registerHapticLabel(null);
  }, []);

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
      showToast('Unlocked');
      return { ok: true, profiles: data.profiles || [] };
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
    showToast('Locked');
  }

  function showToast(text) {
    setToast(text);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(''), 2600);
  }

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
        });
      }
    });

    socket.on('disconnect', () => {
      setConnected(false);
    });

    socket.on('room:joined', ({ room, self: joinedSelf, serverTime }) => {
      if (serverTime) setClockOffset(serverTime - Date.now());
      setRoomId(room.id);
      setSelf(joinedSelf);
      setParticipants(room.participants || []);
      setPlayback({ ...room.playback, _forceSeek: true });
      setPlaybackVersion((v) => v + 1);
      setQueue(room.queue || []);
      setRadioMode(room.radioMode !== false);
      setCrossfadeSec(typeof room.crossfadeSec === 'number' ? room.crossfadeSec : 6);
      setNextPreview(null);
      setSleepEndsAt(room.sleepEndsAt || null);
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
      showToast(`Joined room ${room.id}`);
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
    socket.on('room:error', (err) => showToast(err?.message || 'Room error'));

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
    socketRef.current?.emit('room:create', { name });
  }

  function handleJoinRoom(code, name) {
    socketRef.current?.emit('room:join', { roomId: code, name });
  }

  function handlePlayNow(track) {
    if (!roomId) {
      setLobbyOpen(true);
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
    socketRef.current?.emit('queue:playNext', { roomId });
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

  return (
    <div className="app-shell">
      <Snowfall />
      <Navbar
        roomId={roomId}
        participants={participants}
        selfName={self.name}
        adminState={adminState}
        vibeMode={vibeMode}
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
