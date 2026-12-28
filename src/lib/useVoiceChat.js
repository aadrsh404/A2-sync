import { useCallback, useEffect, useRef, useState } from 'react';

const DEFAULT_ICE_SERVERS = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
];

export function useVoiceChat({ socketRef, connected, roomId, adminUnlocked, onToast }) {
  const [voiceActive, setVoiceActive] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [muted, setMuted] = useState(false);
  const [peers, setPeers] = useState([]); // [{ id, name, muted, speaking }]
  const [localSpeaking, setLocalSpeaking] = useState(false);
  const [voiceError, setVoiceError] = useState('');

  const localStreamRef = useRef(null);
  const pcsRef = useRef(new Map()); // peerId -> RTCPeerConnection
  const audiosRef = useRef(new Map()); // peerId -> HTMLAudioElement
  const iceServersRef = useRef(DEFAULT_ICE_SERVERS);
  const activeRef = useRef(false);
  const roomIdRef = useRef(roomId);
  const audioCtxRef = useRef(null);
  const meterTimerRef = useRef(null);
  const localAnalyserRef = useRef(null);
  const remoteAnalysersRef = useRef(new Map());

  roomIdRef.current = roomId;

  function getAdminToken() {
    try {
      return localStorage.getItem('a2sync_admin_token') || '';
    } catch {
      return '';
    }
  }

  const cleanupPeer = useCallback((peerId) => {
    const pc = pcsRef.current.get(peerId);
    if (pc) {
      try {
        pc.onicecandidate = null;
        pc.ontrack = null;
        pc.onconnectionstatechange = null;
        pc.close();
      } catch {
        // Ignore
      }
      pcsRef.current.delete(peerId);
    }
    const audioEl = audiosRef.current.get(peerId);
    if (audioEl) {
      try {
        audioEl.pause();
        audioEl.srcObject = null;
        audioEl.remove();
      } catch {
        // Ignore
      }
      audiosRef.current.delete(peerId);
    }
    remoteAnalysersRef.current.delete(peerId);
  }, []);

  const stopMetering = useCallback(() => {
    if (meterTimerRef.current) {
      clearInterval(meterTimerRef.current);
      meterTimerRef.current = null;
    }
    localAnalyserRef.current = null;
    remoteAnalysersRef.current.clear();
    if (audioCtxRef.current) {
      try {
        audioCtxRef.current.close();
      } catch {
        // Ignore
      }
      audioCtxRef.current = null;
    }
    setLocalSpeaking(false);
  }, []);

  const teardownAll = useCallback(
    ({ notifyServer = true } = {}) => {
      const wasActive = activeRef.current;
      activeRef.current = false;

      if (notifyServer && wasActive && socketRef.current && roomIdRef.current) {
        socketRef.current.emit('voice:leave', {
          roomId: roomIdRef.current,
          adminToken: getAdminToken(),
        });
      }

      for (const peerId of Array.from(pcsRef.current.keys())) {
        cleanupPeer(peerId);
      }

      if (localStreamRef.current) {
        for (const track of localStreamRef.current.getTracks()) {
          try {
            track.stop();
          } catch {
            // Ignore
          }
        }
        localStreamRef.current = null;
      }

      stopMetering();
      setVoiceActive(false);
      setConnecting(false);
      setMuted(false);
      setPeers([]);
    },
    [cleanupPeer, socketRef, stopMetering]
  );

  function ensureAudioCtx() {
    if (audioCtxRef.current) return audioCtxRef.current;
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return null;
    try {
      audioCtxRef.current = new Ctx();
      if (audioCtxRef.current.state === 'suspended') {
        audioCtxRef.current.resume?.().catch(() => {});
      }
      return audioCtxRef.current;
    } catch {
      return null;
    }
  }

  function startMetering(localStream) {
    stopMetering();
    const ctx = ensureAudioCtx();
    if (!ctx) return;

    try {
      const src = ctx.createMediaStreamSource(localStream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      src.connect(analyser);
      localAnalyserRef.current = analyser;
    } catch {
      // Ignore metering error on restricted devices
    }

    const buf = new Uint8Array(128);
    meterTimerRef.current = setInterval(() => {
      if (!activeRef.current) return;
      if (localAnalyserRef.current && localStreamRef.current) {
        const track = localStreamRef.current.getAudioTracks()[0];
        if (!track || !track.enabled) {
          setLocalSpeaking(false);
        } else {
          localAnalyserRef.current.getByteFrequencyData(buf);
          let sum = 0;
          for (let i = 0; i < buf.length; i++) sum += buf[i];
          setLocalSpeaking(sum / buf.length > 14);
        }
      }

      if (remoteAnalysersRef.current.size > 0) {
        const speakingMap = {};
        for (const [pid, analyser] of remoteAnalysersRef.current.entries()) {
          analyser.getByteFrequencyData(buf);
          let sum = 0;
          for (let i = 0; i < buf.length; i++) sum += buf[i];
          speakingMap[pid] = sum / buf.length > 12;
        }
        setPeers((prev) =>
          prev.map((p) => {
            const nextSp = Boolean(speakingMap[p.id]) && !p.muted;
            return p.speaking === nextSp ? p : { ...p, speaking: nextSp };
          })
        );
      }
    }, 180);
  }

  function attachRemoteAudio(peerId, stream) {
    let audioEl = audiosRef.current.get(peerId);
    if (!audioEl) {
      audioEl = document.createElement('audio');
      audioEl.autoplay = true;
      audioEl.playsInline = true;
      audioEl.setAttribute('playsinline', '');
      audioEl.style.display = 'none';
      document.body.appendChild(audioEl);
      audiosRef.current.set(peerId, audioEl);
    }
    audioEl.srcObject = stream;
    audioEl.play?.().catch(() => {});

    const ctx = ensureAudioCtx();
    if (ctx && !remoteAnalysersRef.current.has(peerId)) {
      try {
        const src = ctx.createMediaStreamSource(stream);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 256;
        src.connect(analyser);
        remoteAnalysersRef.current.set(peerId, analyser);
      } catch {
        // Ignore
      }
    }
  }

  const createPeerConnection = useCallback(
    (peerId, peerName = 'Partner') => {
      cleanupPeer(peerId);
      const pc = new RTCPeerConnection({ iceServers: iceServersRef.current });
      pcsRef.current.set(peerId, pc);

      if (localStreamRef.current) {
        for (const track of localStreamRef.current.getTracks()) {
          pc.addTrack(track, localStreamRef.current);
        }
      }

      pc.onicecandidate = (event) => {
        if (!event.candidate || !socketRef.current || !roomIdRef.current) return;
        socketRef.current.emit('voice:ice', {
          roomId: roomIdRef.current,
          adminToken: getAdminToken(),
          targetId: peerId,
          candidate: event.candidate,
        });
      };

      pc.ontrack = (event) => {
        const [remoteStream] = event.streams || [];
        if (remoteStream) {
          attachRemoteAudio(peerId, remoteStream);
        }
      };

      pc.onconnectionstatechange = () => {
        if (pc.connectionState === 'connected') {
          setPeers((prev) =>
            prev.some((p) => p.id === peerId)
              ? prev.map((p) => (p.id === peerId ? { ...p, connected: true } : p))
              : [...prev, { id: peerId, name: peerName, muted: false, speaking: false, connected: true }]
          );
        } else if (pc.connectionState === 'failed' || pc.connectionState === 'disconnected') {
          if (pc.connectionState === 'failed') {
            onToast?.('Voice connection dropped — try rejoining on Wi-Fi');
          }
        }
      };

      return pc;
    },
    [cleanupPeer, onToast, socketRef]
  );

  // Wire signaling socket events
  useEffect(() => {
    const socket = socketRef.current;
    if (!socket) return;

    const onPeers = async ({ peers: existingPeers = [], iceServers }) => {
      if (!activeRef.current) return;
      if (Array.isArray(iceServers) && iceServers.length > 0) {
        iceServersRef.current = iceServers;
      }
      setPeers(
        existingPeers.map((p) => ({
          id: p.id,
          name: p.name || 'Partner',
          muted: Boolean(p.muted),
          speaking: false,
          connected: false,
        }))
      );

      for (const peer of existingPeers) {
        try {
          const pc = createPeerConnection(peer.id, peer.name);
          const offer = await pc.createOffer({ offerToReceiveAudio: true });
          await pc.setLocalDescription(offer);
          socket.emit('voice:offer', {
            roomId: roomIdRef.current,
            adminToken: getAdminToken(),
            targetId: peer.id,
            sdp: pc.localDescription,
          });
        } catch {
          // Ignore individual peer error
        }
      }
    };

    const onPeerJoined = ({ id, name, muted: pMuted }) => {
      if (!activeRef.current || !id) return;
      setPeers((prev) => {
        if (prev.some((p) => p.id === id)) return prev;
        return [...prev, { id, name: name || 'Partner', muted: Boolean(pMuted), speaking: false, connected: false }];
      });
      onToast?.(`${name || 'Partner'} joined live voice`);
    };

    const onOffer = async ({ fromId, fromName, sdp }) => {
      if (!activeRef.current || !fromId || !sdp) return;
      try {
        const pc = createPeerConnection(fromId, fromName || 'Partner');
        await pc.setRemoteDescription(new RTCSessionDescription(sdp));
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        socket.emit('voice:answer', {
          roomId: roomIdRef.current,
          adminToken: getAdminToken(),
          targetId: fromId,
          sdp: pc.localDescription,
        });
      } catch {
        // Ignore
      }
    };

    const onAnswer = async ({ fromId, sdp }) => {
      if (!activeRef.current || !fromId || !sdp) return;
      const pc = pcsRef.current.get(fromId);
      if (!pc) return;
      try {
        await pc.setRemoteDescription(new RTCSessionDescription(sdp));
      } catch {
        // Ignore
      }
    };

    const onIce = async ({ fromId, candidate }) => {
      if (!activeRef.current || !fromId || !candidate) return;
      const pc = pcsRef.current.get(fromId);
      if (!pc) return;
      try {
        await pc.addIceCandidate(new RTCIceCandidate(candidate));
      } catch {
        // Ignore
      }
    };

    const onPeerMute = ({ id, muted: pMuted }) => {
      setPeers((prev) => prev.map((p) => (p.id === id ? { ...p, muted: Boolean(pMuted) } : p)));
    };

    const onPeerLeft = ({ id }) => {
      cleanupPeer(id);
      setPeers((prev) => prev.filter((p) => p.id !== id));
    };

    socket.on('voice:peers', onPeers);
    socket.on('voice:peer-joined', onPeerJoined);
    socket.on('voice:offer', onOffer);
    socket.on('voice:answer', onAnswer);
    socket.on('voice:ice', onIce);
    socket.on('voice:peer-mute', onPeerMute);
    socket.on('voice:peer-left', onPeerLeft);

    return () => {
      socket.off('voice:peers', onPeers);
      socket.off('voice:peer-joined', onPeerJoined);
      socket.off('voice:offer', onOffer);
      socket.off('voice:answer', onAnswer);
      socket.off('voice:ice', onIce);
      socket.off('voice:peer-mute', onPeerMute);
      socket.off('voice:peer-left', onPeerLeft);
    };
  }, [cleanupPeer, connected, createPeerConnection, onToast, socketRef, voiceActive]);

  // Auto-stop voice if Admin locks or room disconnects
  useEffect(() => {
    if ((!adminUnlocked || !roomId) && activeRef.current) {
      teardownAll({ notifyServer: true });
    }
  }, [adminUnlocked, roomId, teardownAll]);

  useEffect(() => {
    return () => {
      teardownAll({ notifyServer: true });
    };
  }, [teardownAll]);

  const joinVoice = useCallback(async () => {
    if (!adminUnlocked || !roomIdRef.current) {
      onToast?.('Join a room first to start voice');
      return;
    }
    if (activeRef.current || connecting) return;

    if (!navigator.mediaDevices?.getUserMedia || typeof RTCPeerConnection === 'undefined') {
      setVoiceError('Microphone is not supported in this browser.');
      onToast?.('Voice requires HTTPS & mic support');
      return;
    }

    setConnecting(true);
    setVoiceError('');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
        video: false,
      });
      localStreamRef.current = stream;
      activeRef.current = true;
      setVoiceActive(true);
      setMuted(false);
      startMetering(stream);

      socketRef.current?.emit('voice:join', {
        roomId: roomIdRef.current,
        adminToken: getAdminToken(),
      });
      onToast?.('Live voice connected');
    } catch {
      setVoiceError('Allow microphone permission to talk live.');
      onToast?.('Mic permission blocked');
    } finally {
      setConnecting(false);
    }
  }, [adminUnlocked, connecting, onToast, socketRef]);

  const leaveVoice = useCallback(() => {
    teardownAll({ notifyServer: true });
    onToast?.('Left live voice');
  }, [onToast, teardownAll]);

  const toggleMute = useCallback(() => {
    if (!localStreamRef.current) return;
    const nextMuted = !muted;
    for (const track of localStreamRef.current.getAudioTracks()) {
      track.enabled = !nextMuted;
    }
    setMuted(nextMuted);
    if (nextMuted) setLocalSpeaking(false);
    socketRef.current?.emit('voice:mute', {
      roomId: roomIdRef.current,
      adminToken: getAdminToken(),
      muted: nextMuted,
    });
  }, [muted, socketRef]);

  return {
    voiceActive,
    connecting,
    muted,
    peers,
    localSpeaking,
    voiceError,
    joinVoice,
    leaveVoice,
    toggleMute,
  };
}
