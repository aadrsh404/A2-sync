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
  Activity,
  RefreshCw,
  ArrowLeft,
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
  onFetchStats,
  onClose,
  onCreateRoom,
  onJoinRoom,
  onToast,
}) {
  const [name, setName] = useState(selfName || '');
  const [joinCode, setJoinCode] = useState(initialRoomCode || '');
  const [copied, setCopied] = useState(false);

  const [pinMode, setPinMode] = useState(false);
  const [statsMode, setStatsMode] = useState(false);
  const [stats, setStats] = useState(null);
  const [statsLoading, setStatsLoading] = useState(false);
  const [pin, setPin] = useState('');
  const [pinError, setPinError] = useState('');
  const [pinBusy, setPinBusy] = useState(false);
  const pinInputRef = useRef(null);

  async function loadStats() {
    if (!onFetchStats) return;
    setStatsLoading(true);
    const data = await onFetchStats();
    setStats(data);
    setStatsLoading(false);
  }

  useEffect(() => {
    if (statsMode) loadStats();
  }, [statsMode]);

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
      setStatsMode(false);
      setStats(null);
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
      // Auto-select the profile tied to the entered PIN
      if (result.autoName) {
        setName(result.autoName);
      } else if (!selfName && result.profiles?.[0]) {
        setName(result.profiles[0]);
      }
      if (result.activeRoomId) {
        setJoinCode(result.activeRoomId);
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
        {/* Discreet corner lock/unlock button + Activity toggle when unlocked */}
        <div className="lobby-top-left-actions">
          <button
            type="button"
            className={`lobby-lock-btn ${isUnlocked ? 'lobby-lock-btn--unlocked' : ''}`}
            onClick={handleLockClick}
            title={isUnlocked ? 'Lock mode' : 'Admin'}
            aria-label={isUnlocked ? 'Lock admin mode' : 'Admin access'}
          >
            {isUnlocked ? <Unlock size={14} /> : <Lock size={14} />}
          </button>

          {isUnlocked && (
            <button
              type="button"
              className={`lobby-lock-btn ${statsMode ? 'lobby-lock-btn--active' : ''}`}
              onClick={() => setStatsMode((v) => !v)}
              title="Usage activity"
              aria-label="Usage activity"
            >
              <Activity size={14} />
            </button>
          )}
        </div>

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
          {brandCredit ? (
            <>
              <Heart size={10} color="#fb7185" fill="#fb7185" />
              <span>{brandCredit}</span>
            </>
          ) : (
            <span>Built by Aadu</span>
          )}
        </div>

        <p className="lobby-subtitle">
          Watch videos and listen to music together in real time.
        </p>

        {statsMode && isUnlocked ? (
          <div className="admin-stats-panel">
            <div className="admin-stats-head">
              <button
                type="button"
                className="admin-mini-btn"
                onClick={() => setStatsMode(false)}
              >
                <ArrowLeft size={13} /> Back
              </button>
              <span className="admin-stats-title">Live Activity</span>
              <button
                type="button"
                className="admin-mini-btn"
                onClick={loadStats}
                title="Refresh"
              >
                <RefreshCw size={12} className={statsLoading ? 'spin' : ''} />
              </button>
            </div>

            <div className="admin-kpi-grid">
              <div className="admin-kpi">
                <strong>{stats?.onlineNow ?? 0}</strong>
                <span>Online</span>
              </div>
              <div className="admin-kpi">
                <strong>{stats?.activeRoomsCount ?? 0}</strong>
                <span>Rooms</span>
              </div>
              <div className="admin-kpi">
                <strong>{stats?.totalJoins ?? 0}</strong>
                <span>Joins</span>
              </div>
            </div>

            {stats && stats.envPasscodeConfigured === false && (
              <div
                style={{
                  fontSize: 10.5,
                  color: '#fde68a',
                  background: 'rgba(251,191,36,0.1)',
                  border: '1px solid rgba(251,191,36,0.28)',
                  borderRadius: 10,
                  padding: '6px 9px',
                }}
              >
                Tip: Set <code>ADMIN_PASSCODE</code> on Render for stronger protection.
              </div>
            )}

            {stats?.securityEventsCount > 0 && (
              <div className="admin-section">
                <div className="admin-section-label">
                  Security Alerts ({stats.securityEventsCount})
                </div>
                <div className="admin-log-list" style={{ maxHeight: 90 }}>
                  {(stats.securityLogs || [])
                    .filter((l) => l.severity !== 'info')
                    .slice(0, 6)
                    .map((l) => (
                      <div className="admin-log-row" key={l.id}>
                        <div className="admin-log-main">
                          <strong style={{ color: '#fda4af' }}>{l.event}</strong>
                          <span className="admin-log-room">{l.ip}</span>
                        </div>
                        <div className="admin-log-sub">
                          <span>{l.detail}</span>
                          <span>
                            {new Date(l.timestamp).toLocaleTimeString([], {
                              hour: '2-digit',
                              minute: '2-digit',
                            })}
                          </span>
                        </div>
                      </div>
                    ))}
                </div>
              </div>
            )}

            {stats?.activeRooms?.length > 0 && (
              <div className="admin-section">
                <div className="admin-section-label">Active Rooms</div>
                {stats.activeRooms.map((r) => (
                  <div className="admin-room-row" key={r.id}>
                    <div>
                      <span className="admin-room-code">{r.id}</span>
                      <span className="admin-room-users"> • {r.users.join(', ')}</span>
                    </div>
                    {r.currentTrack && (
                      <div className="admin-room-track">♪ {r.currentTrack}</div>
                    )}
                  </div>
                ))}
              </div>
            )}

            <div className="admin-section">
              <div className="admin-section-label">Recent Log (Since Restart)</div>
              <div className="admin-log-list">
                {!stats?.recentActivity?.length ? (
                  <div className="admin-empty">No activity yet.</div>
                ) : (
                  stats.recentActivity.map((act) => (
                    <div className="admin-log-row" key={act.id}>
                      <div className="admin-log-main">
                        <strong>{act.name}</strong>
                        <span className="admin-log-device">{act.device}</span>
                        <span className="admin-log-room">{act.roomId}</span>
                      </div>
                      <div className="admin-log-sub">
                        <span>{act.detail || act.type}</span>
                        <span>
                          {new Date(act.timestamp).toLocaleTimeString([], {
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </span>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        ) : pinMode ? (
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
