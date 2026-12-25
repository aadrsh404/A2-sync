import React, { useEffect, useRef, useState } from 'react';
import {
  Heart,
  Sparkles,
  Copy,
  Check,
  MessageCircle,
  LogIn,
  PlusCircle,
  Lock,
  Unlock,
  X,
} from 'lucide-react';
import Snowfall from './Snowfall.jsx';

export default function LobbyModal({
  isOpen,
  roomId,
  initialRoomCode,
  selfName,
  adminState,
  onAdminUnlock,
  onAdminLock,
  onClose,
  onCreateRoom,
  onJoinRoom,
  onToast,
}) {
  const [name, setName] = useState(selfName || '');
  const [joinCode, setJoinCode] = useState(initialRoomCode || '');
  const [copied, setCopied] = useState(false);

  const [pinMode, setPinMode] = useState(false);
  const [pin, setPin] = useState('');
  const [pinError, setPinError] = useState('');
  const [pinBusy, setPinBusy] = useState(false);
  const pinInputRef = useRef(null);

  useEffect(() => {
    if (selfName) setName(selfName);
  }, [selfName]);

  useEffect(() => {
    if (initialRoomCode) setJoinCode(initialRoomCode);
  }, [initialRoomCode]);

  useEffect(() => {
    if (pinMode) {
      setTimeout(() => pinInputRef.current?.focus(), 60);
    }
  }, [pinMode]);

  if (!isOpen) return null;

  const isUnlocked = Boolean(adminState?.unlocked);
  const profiles = Array.isArray(adminState?.profiles) ? adminState.profiles : [];
  const brandCredit = isUnlocked ? adminState?.brandCredit || '' : '';

  const inviteUrl = roomId
    ? `${window.location.origin}/?room=${encodeURIComponent(roomId)}`
    : window.location.origin;

  const waText = roomId
    ? `Join my A2Sync room (${roomId}) so we can watch & listen together live 🎧\n${inviteUrl}`
    : `Watch & listen together on A2Sync 🎧\n${inviteUrl}`;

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
    const finalName = (name || profiles[0] || 'Host').trim() || 'Host';
    onCreateRoom(finalName);
  }

  function submitJoin(e) {
    e.preventDefault();
    const cleaned = joinCode.trim().toUpperCase();
    if (!cleaned) {
      onToast?.('Enter a room code like A2K9P4');
      return;
    }
    const finalName = (name || profiles[1] || 'Guest').trim() || 'Guest';
    onJoinRoom(cleaned, finalName);
  }

  async function handleLockClick() {
    if (isUnlocked) {
      onAdminLock?.();
      setPinMode(false);
      setPin('');
      setPinError('');
      return;
    }
    setPinError('');
    setPin('');
    setPinMode((v) => !v);
  }

  async function handlePinSubmit(e) {
    e.preventDefault();
    const cleanPin = pin.trim();
    if (!cleanPin) return;
    setPinBusy(true);
    setPinError('');
    const result = await onAdminUnlock?.(cleanPin);
    setPinBusy(false);
    if (result?.ok) {
      setPinMode(false);
      setPin('');
      setPinError('');
      // Clear default name so the freshly revealed profile picker stands out
      if (!selfName && result.profiles?.[0]) {
        setName(result.profiles[0]);
      }
    } else {
      setPinError(result?.error || 'Incorrect PIN');
      setPin('');
      pinInputRef.current?.focus();
    }
  }

  const normalized = (name || '').trim().toLowerCase();

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="lobby-title">
      <div className="lobby-bg-image" aria-hidden="true" />
      <div className="lobby-bg-vignette" aria-hidden="true" />
      <Snowfall className="snowfall-layer--lobby" />

      <div className="lobby-modal">
        {/* Discreet corner lock/unlock button */}
        <button
          type="button"
          className={`lobby-lock-btn ${isUnlocked ? 'lobby-lock-btn--unlocked' : ''}`}
          onClick={handleLockClick}
          title={isUnlocked ? 'Lock mode' : 'Admin'}
          aria-label={isUnlocked ? 'Lock admin mode' : 'Admin access'}
        >
          {isUnlocked ? <Unlock size={14} /> : <Lock size={14} />}
        </button>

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

        {brandCredit && (
          <div className="lobby-credit">
            <Heart size={10} color="#fb7185" fill="#fb7185" />
            <span>{brandCredit}</span>
          </div>
        )}

        <p className="lobby-subtitle">
          Watch videos and listen to music together in real time.
        </p>

        {pinMode ? (
          <form className="lobby-pin-sheet" onSubmit={handlePinSubmit}>
            <span className="lobby-label" style={{ textAlign: 'center' }}>
              Enter Access PIN
            </span>
            <input
              ref={pinInputRef}
              type="password"
              inputMode="numeric"
              autoComplete="off"
              className={`lobby-input lobby-pin-input ${pinError ? 'lobby-pin-input--error' : ''}`}
              value={pin}
              onChange={(e) => {
                setPin(e.target.value.replace(/[^0-9]/g, '').slice(0, 6));
                if (pinError) setPinError('');
              }}
              placeholder="••••"
              maxLength={6}
              aria-label="Access PIN"
            />
            {pinError && <div className="lobby-pin-error">{pinError}</div>}
            <div className="lobby-pin-actions">
              <button
                type="button"
                className="lobby-btn-join"
                onClick={() => {
                  setPinMode(false);
                  setPin('');
                  setPinError('');
                }}
                style={{ justifyContent: 'center' }}
              >
                Cancel
              </button>
              <button type="submit" className="lobby-btn-primary" style={{ marginTop: 0 }} disabled={pinBusy}>
                {pinBusy ? 'Checking...' : 'Unlock'}
              </button>
            </div>
          </form>
        ) : (
          <>
            {/* Identity picker */}
            <div className="lobby-section">
              <span className="lobby-label">
                {isUnlocked ? "Who's joining?" : 'Your name'}
              </span>

              {isUnlocked && profiles.length >= 2 && (
                <div className="name-chips">
                  {profiles.slice(0, 2).map((profile, idx) => {
                    const active = normalized === profile.toLowerCase();
                    const isSecond = idx === 1;
                    return (
                      <button
                        key={profile}
                        type="button"
                        className={`name-chip ${isSecond ? 'name-chip--secondary' : ''} ${
                          active ? 'name-chip--active' : ''
                        }`}
                        onClick={() => setName(profile)}
                      >
                        {isSecond ? (
                          <Heart
                            size={14}
                            color="#fb7185"
                            fill={active ? '#fb7185' : 'none'}
                          />
                        ) : (
                          <Sparkles size={14} color="#38bdf8" />
                        )}
                        {profile}
                      </button>
                    );
                  })}
                </div>
              )}

              <input
                type="text"
                className="lobby-input"
                value={name}
                onChange={(e) => setName(e.target.value)}
                maxLength={24}
                placeholder={isUnlocked ? 'Custom name...' : 'Enter your name...'}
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
          </>
        )}
      </div>
    </div>
  );
}
