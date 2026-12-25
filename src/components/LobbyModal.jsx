import React, { useEffect, useState } from 'react';
import { Heart, Sparkles, Copy, Check, MessageCircle, LogIn, PlusCircle, X } from 'lucide-react';
import Snowfall from './Snowfall.jsx';

export default function LobbyModal({
  isOpen,
  roomId,
  initialRoomCode,
  selfName,
  onClose,
  onCreateRoom,
  onJoinRoom,
  onToast,
}) {
  const [name, setName] = useState(selfName || 'Aadu');
  const [joinCode, setJoinCode] = useState(initialRoomCode || '');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (selfName) setName(selfName);
  }, [selfName]);

  useEffect(() => {
    if (initialRoomCode) setJoinCode(initialRoomCode);
  }, [initialRoomCode]);

  if (!isOpen) return null;

  const inviteUrl = roomId
    ? `${window.location.origin}/?room=${encodeURIComponent(roomId)}`
    : window.location.origin;

  const waText = roomId
    ? `Join our A2Sync room (${roomId}) so we can listen together live 🎧❤️\n${inviteUrl}`
    : `Let's listen together on A2Sync 🎧❤️\n${inviteUrl}`;

  async function handleCopyInvite() {
    try {
      await navigator.clipboard.writeText(inviteUrl);
      setCopied(true);
      onToast?.('Invite link copied!');
      setTimeout(() => setCopied(false), 1800);
    } catch {
      onToast?.(`Share link: ${inviteUrl}`);
    }
  }

  function handleWhatsApp() {
    window.open(`https://wa.me/?text=${encodeURIComponent(waText)}`, '_blank', 'noopener,noreferrer');
  }

  function submitCreate() {
    onCreateRoom((name || 'Aadu').trim() || 'Aadu');
  }

  function submitJoin(e) {
    e.preventDefault();
    const cleaned = joinCode.trim().toUpperCase();
    if (!cleaned) {
      onToast?.('Enter a room code like A2K9P4');
      return;
    }
    onJoinRoom(cleaned, (name || 'Anshi').trim() || 'Anshi');
  }

  const normalized = (name || '').trim().toLowerCase();

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="lobby-title">
      <div className="lobby-bg-image" aria-hidden="true" />
      <div className="lobby-bg-vignette" aria-hidden="true" />
      <Snowfall className="snowfall-layer--lobby" />
      <div className="lobby-modal">
        {roomId && (
          <button
            type="button"
            className="lobby-close"
            onClick={onClose}
            aria-label="Close lobby"
          >
            <X size={16} />
          </button>
        )}

        <div className="logo-badge logo-badge--lg" style={{ margin: '0 auto' }}>
          <img src="/logo.png?v=1111" alt="A2Sync logo" />
        </div>

        <h1 className="lobby-title" id="lobby-title">
          A2Sync
        </h1>

        <div className="lobby-credit">
          <Heart size={10} color="#fb7185" fill="#fb7185" />
          <span>Built by Aadu &amp; Anshi</span>
        </div>

        <p className="lobby-subtitle">
          Watch videos and listen to music together in real time.
        </p>

        {/* Identity picker */}
        <div className="lobby-section">
          <span className="lobby-label">Joining as</span>
          <div className="name-chips">
            <button
              type="button"
              className={`name-chip ${normalized === 'aadu' ? 'name-chip--active' : ''}`}
              onClick={() => setName('Aadu')}
            >
              <Sparkles size={14} color="#38bdf8" />
              Aadu
            </button>
            <button
              type="button"
              className={`name-chip name-chip--anshi ${normalized === 'anshi' ? 'name-chip--active' : ''}`}
              onClick={() => setName('Anshi')}
            >
              <Heart size={14} color="#fb7185" fill={normalized === 'anshi' ? '#fb7185' : 'none'} />
              Anshi
            </button>
          </div>
          <input
            type="text"
            className="lobby-input"
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={24}
            placeholder="Custom name..."
            aria-label="Display name"
          />
        </div>

        <button type="button" className="lobby-btn-primary" onClick={submitCreate}>
          <PlusCircle size={17} />
          Create Room
        </button>

        <div className="lobby-divider">or join</div>

        <form className="join-row" onSubmit={submitJoin}>
          <input
            type="text"
            className="lobby-input"
            value={joinCode}
            onChange={(e) => setJoinCode(e.target.value.toUpperCase())}
            placeholder="A2XXXX"
            maxLength={10}
            aria-label="Room code"
          />
          <button type="submit" className="lobby-btn-join">
            <LogIn size={14} /> Join
          </button>
        </form>

        {roomId && (
          <div className="share-card">
            <div className="share-label">Room Code</div>
            <div className="share-room-code">{roomId}</div>
            <div className="share-btn-row">
              <button type="button" className="btn-whatsapp" onClick={handleWhatsApp}>
                <MessageCircle size={14} />
                Share on WhatsApp
              </button>
              <button type="button" className="btn-copy-link" onClick={handleCopyInvite}>
                {copied ? <Check size={14} color="#34d399" /> : <Copy size={14} />}
                {copied ? 'Copied!' : 'Copy Invite Link'}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
