import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  MessageSquareHeart,
  ListMusic,
  AlignLeft,
  Send,
  Play,
  Plus,
  Shuffle,
  Trash2,
  Heart,
  CornerUpLeft,
  SmilePlus,
  X,
  Loader2,
  Search,
  Download,
} from 'lucide-react';

const MSG_REACTIONS = ['❤️', '😂', '🥺', '🔥', '✨'];

function formatClock(ts) {
  try {
    return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

export default function ChatAndQueue({
  messages,
  queue,
  selfId,
  playback,
  liveTime,
  liveDuration,
  typingUsers,
  adminProfiles,
  adminUnlocked = false,
  adminAvatars = null,
  hostName = '',
  likedSongs = [],
  onPlayLikedItem,
  onQueueLikedItem,
  onRemoveLike,
  onShuffleLiked,
  onQueueAllLiked,
  onImportSpotify,
  onSendMessage,
  onReactToMessage,
  onTypingChange,
  onReaction,
  onPlayQueueItem,
  onRemoveQueueItem,
  onSeekToTime,
}) {
  const [tab, setTab] = useState('chat');
  const [draft, setDraft] = useState('');
  const [replyTo, setReplyTo] = useState(null);
  const [pickerMsgId, setPickerMsgId] = useState(null);
  const [holdingHeart, setHoldingHeart] = useState(false);
  const [miniHearts, setMiniHearts] = useState([]);
  const [lyricsFocusMode, setLyricsFocusMode] = useState(true);
  const [lyricOffset, setLyricOffset] = useState(0);
  const [smoothTime, setSmoothTime] = useState(0);
  const [likeFilter, setLikeFilter] = useState('');
  const [importOpen, setImportOpen] = useState(false);
  const [spotifyUrl, setSpotifyUrl] = useState('');
  const [importing, setImporting] = useState(false);
  const [importErr, setImportErr] = useState('');
  const [resolvingId, setResolvingId] = useState(null);
  const timeAnchorRef = useRef({ time: 0, perf: performance.now() });
  const fetchedKeyRef = useRef({ videoId: null, dur: 0 });

  const [lyricsState, setLyricsState] = useState({
    videoId: null,
    loading: false,
    found: false,
    synced: false,
    trackName: '',
    artistName: '',
    lines: [],
    plainLyrics: '',
  });

  const endRef = useRef(null);
  const activeLyricRef = useRef(null);
  const inputRef = useRef(null);
  const typingTimerRef = useRef(null);
  const holdIntervalRef = useRef(null);
  const isHoldingRef = useRef(false);

  function spawnMiniHeart() {
    const id = `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const drift = (Math.random() - 0.5) * 38;
    setMiniHearts((prev) => [...prev.slice(-14), { id, drift }]);
    setTimeout(() => {
      setMiniHearts((prev) => prev.filter((h) => h.id !== id));
    }, 950);
  }

  function fireHeart() {
    onReaction?.('❤️');
    spawnMiniHeart();
  }

  function startHoldHeart(e) {
    if (e.button !== undefined && e.button !== 0) return;
    e.preventDefault();
    if (isHoldingRef.current) return;
    isHoldingRef.current = true;
    setHoldingHeart(true);
    fireHeart();
    holdIntervalRef.current = setInterval(() => {
      if (!isHoldingRef.current) return;
      fireHeart();
    }, 190);
  }

  function stopHoldHeart() {
    isHoldingRef.current = false;
    setHoldingHeart(false);
    if (holdIntervalRef.current) {
      clearInterval(holdIntervalRef.current);
      holdIntervalRef.current = null;
    }
  }

  useEffect(() => {
    if (!adminUnlocked && tab === 'liked') {
      setTab('chat');
    }
  }, [adminUnlocked, tab]);

  useEffect(() => {
    return () => {
      if (holdIntervalRef.current) clearInterval(holdIntervalRef.current);
    };
  }, []);

  useEffect(() => {
    if (tab === 'chat') {
      endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
    }
  }, [messages.length, tab]);

  // Anchor smooth lyric clock whenever player reports updated playback second
  useEffect(() => {
    timeAnchorRef.current = { time: Number(liveTime || 0), perf: performance.now() };
    setSmoothTime(Number(liveTime || 0));
  }, [liveTime, playback?.videoId]);

  // High-precision 100ms interpolation for Apple-Music-smooth lyric line changes
  useEffect(() => {
    if (!playback?.isPlaying) return;
    const id = setInterval(() => {
      const elapsed = Math.max(0, (performance.now() - timeAnchorRef.current.perf) / 1000);
      setSmoothTime(timeAnchorRef.current.time + elapsed);
    }, 100);
    return () => clearInterval(id);
  }, [playback?.isPlaying, playback?.videoId]);

  // Load saved per-song manual offset if user ever nudged it
  useEffect(() => {
    if (!playback?.videoId) {
      setLyricOffset(0);
      return;
    }
    try {
      const saved = Number(localStorage.getItem(`a2sync_lrc_off_${playback.videoId}`) || 0);
      setLyricOffset(Number.isFinite(saved) ? saved : 0);
    } catch {
      setLyricOffset(0);
    }
  }, [playback?.videoId]);

  function nudgeOffset(delta) {
    setLyricOffset((prev) => {
      const next = Math.round((prev + delta) * 10) / 10;
      try {
        if (playback?.videoId) {
          localStorage.setItem(`a2sync_lrc_off_${playback.videoId}`, String(next));
        }
      } catch {
        // Ignore
      }
      return next;
    });
  }

  // Fetch synced lyrics matched closely by title, artist, AND exact YouTube video duration
  useEffect(() => {
    const videoId = playback?.videoId;
    if (!videoId || (playback?.sourceType && playback.sourceType !== 'youtube')) {
      fetchedKeyRef.current = { videoId: null, dur: 0 };
      setLyricsState({
        videoId: null,
        loading: false,
        found: false,
        synced: false,
        trackName: '',
        artistName: '',
        lines: [],
        plainLyrics: '',
      });
      return;
    }

    const dur = Math.round(Number(liveDuration || 0));
    const prevKey = fetchedKeyRef.current;
    // Skip duplicate fetch if same video and duration didn't meaningfully change
    if (prevKey.videoId === videoId && (dur === 0 || Math.abs(prevKey.dur - dur) < 4)) {
      return;
    }

    fetchedKeyRef.current = { videoId, dur };
    let cancelled = false;
    setLyricsState((prev) => ({
      ...prev,
      videoId,
      loading: true,
      found: false,
      lines: [],
      plainLyrics: '',
    }));

    const durQuery = dur > 15 ? `&duration=${dur}` : '';
    fetch(
      `/api/lyrics?title=${encodeURIComponent(playback.title || '')}&artist=${encodeURIComponent(
        playback.author || ''
      )}${durQuery}`
    )
      .then((r) => r.json())
      .then((data) => {
        if (cancelled) return;
        setLyricsState({
          videoId,
          loading: false,
          found: Boolean(data.found),
          synced: Boolean(data.synced && data.lines?.length > 0),
          trackName: data.trackName || playback.title,
          artistName: data.artistName || playback.author,
          lines: Array.isArray(data.lines) ? data.lines : [],
          plainLyrics: data.plainLyrics || '',
        });
      })
      .catch(() => {
        if (cancelled) return;
        setLyricsState({
          videoId,
          loading: false,
          found: false,
          synced: false,
          trackName: playback.title,
          artistName: playback.author,
          lines: [],
          plainLyrics: '',
        });
      });

    return () => {
      cancelled = true;
    };
  }, [playback?.videoId, playback?.title, playback?.author, liveDuration]);

  // Determine exact active lyric line with beat-tight lead (+0.08s) + optional manual nudge
  const activeLyricIndex = useMemo(() => {
    if (!lyricsState.synced || lyricsState.lines.length === 0) return -1;
    const adjustedTime = smoothTime + lyricOffset + 0.08;
    let idx = -1;
    for (let i = 0; i < lyricsState.lines.length; i++) {
      if (lyricsState.lines[i].time <= adjustedTime) {
        idx = i;
      } else {
        break;
      }
    }
    return idx;
  }, [lyricsState.synced, lyricsState.lines, smoothTime, lyricOffset]);

  useEffect(() => {
    if (tab === 'lyrics' && activeLyricRef.current) {
      activeLyricRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [activeLyricIndex, tab]);

  function handleDraftChange(e) {
    const val = e.target.value;
    setDraft(val);
    onTypingChange(Boolean(val.trim()));

    if (typingTimerRef.current) clearTimeout(typingTimerRef.current);
    typingTimerRef.current = setTimeout(() => {
      onTypingChange(false);
    }, 1800);
  }

  function handleSubmit(e) {
    e.preventDefault();
    const text = draft.trim();
    if (!text) return;
    onSendMessage(text, replyTo);
    setDraft('');
    setReplyTo(null);
    onTypingChange(false);
    if (typingTimerRef.current) clearTimeout(typingTimerRef.current);
  }

  function startReply(msg) {
    setReplyTo({
      id: msg.id,
      sender: msg.sender,
      text: msg.text.slice(0, 120),
    });
    setPickerMsgId(null);
    inputRef.current?.focus();
  }

  const typingText =
    typingUsers.length === 1
      ? `${typingUsers[0]} is typing...`
      : typingUsers.length > 1
      ? `${typingUsers.join(' & ')} are typing...`
      : '';

  return (
    <aside className="side-panel">
      {/* Clean 3-tab Bar: Chat | Queue | Lyrics */}
      <div className="panel-tabs">
        <button
          type="button"
          className={`tab-btn ${tab === 'chat' ? 'tab-btn--active' : ''}`}
          onClick={() => setTab('chat')}
        >
          <MessageSquareHeart size={14} />
          Chat
        </button>
        <button
          type="button"
          className={`tab-btn ${tab === 'queue' ? 'tab-btn--active' : ''}`}
          onClick={() => setTab('queue')}
        >
          <ListMusic size={14} />
          Queue
          {queue.length > 0 && <span className="tab-badge">{queue.length}</span>}
        </button>
        <button
          type="button"
          className={`tab-btn ${tab === 'lyrics' ? 'tab-btn--active' : ''}`}
          onClick={() => setTab('lyrics')}
        >
          <AlignLeft size={14} />
          Lyrics
          {lyricsState.synced && <span className="lyrics-dot" />}
        </button>
        {adminUnlocked && (
          <button
            type="button"
            className={`tab-btn ${tab === 'liked' ? 'tab-btn--active tab-btn--liked' : ''}`}
            onClick={() => setTab('liked')}
          >
            <Heart size={13} fill={tab === 'liked' ? 'currentColor' : 'none'} />
            Liked
            {likedSongs.length > 0 && <span className="tab-badge tab-badge--liked">{likedSongs.length}</span>}
          </button>
        )}
      </div>

      {tab === 'chat' && (
        <>
          <div className="chat-messages" onClick={() => pickerMsgId && setPickerMsgId(null)}>
            {messages.length <= 1 && (
              <div className="chat-welcome">
                <Heart size={18} color="#fb7185" fill="rgba(251, 113, 133, 0.2)" />
                <span>Start chatting while listening together</span>
              </div>
            )}

            {messages.map((msg) => {
              if (msg.type === 'system') {
                return (
                  <div className="sys-msg" key={msg.id}>
                    {msg.text}
                  </div>
                );
              }
              const isSelf = msg.senderId === selfId;
              const firstProfile = String(adminProfiles?.[0] || '').toLowerCase();
              const secondProfile = String(adminProfiles?.[1] || '').toLowerCase();
              const senderLower = String(msg.sender || '').toLowerCase();
              const isPrimaryProfile = Boolean(firstProfile) && senderLower === firstProfile;
              const isSecondary = Boolean(secondProfile) && senderLower === secondProfile;
              const avatarSlot = isSecondary ? 'secondary' : isPrimaryProfile ? 'primary' : '';
              const avatarUrl = adminUnlocked && avatarSlot ? adminAvatars?.[avatarSlot] || '' : '';
              const showChatAvatar = Boolean(adminUnlocked && avatarSlot);
              const isMsgFromHost =
                Boolean(adminUnlocked && hostName) &&
                senderLower === String(hostName).toLowerCase();
              const reactionEntries = Object.entries(msg.reactions || {}).filter(
                ([, names]) => Array.isArray(names) && names.length > 0
              );

              return (
                <div
                  className={`chat-row ${isSelf ? 'chat-row--self' : ''} ${
                    isSecondary ? 'chat-row--secondary' : 'chat-row--primary'
                  }`}
                  key={msg.id}
                >
                  <span className="chat-sender">{msg.sender}</span>

                  <div className={`chat-bubble-line ${isSelf ? 'chat-bubble-line--self' : ''}`}>
                    {showChatAvatar && (
                      <div className={`chat-avatar-wrap ${isMsgFromHost ? 'chat-avatar-wrap--host' : ''}`}>
                        {isMsgFromHost && (
                          <span
                            className="chat-host-crown"
                            title={`${msg.sender} has playback control`}
                            aria-label="Host"
                          >
                            <svg viewBox="0 0 24 20" width="16" height="13" fill="none" aria-hidden="true">
                              <path
                                d="M2.5 16L1.2 5.5L7.4 10L12 2.4L16.6 10L22.8 5.5L21.5 16C21.3 17.1 20.4 18 19.2 18H4.8C3.6 18 2.7 17.1 2.5 16Z"
                                fill="#facc15"
                                stroke="#090d16"
                                strokeWidth="1.6"
                                strokeLinejoin="round"
                              />
                              <path
                                d="M4.5 15.2H19.5"
                                stroke="#fef08a"
                                strokeWidth="1.2"
                                strokeLinecap="round"
                                opacity="0.85"
                              />
                            </svg>
                          </span>
                        )}
                        <div
                          className={`chat-avatar ${
                            isSecondary ? 'chat-avatar--secondary' : 'chat-avatar--primary'
                          } ${isMsgFromHost ? 'chat-avatar--host' : ''}`}
                          title={msg.sender}
                        >
                          {avatarUrl ? (
                            <img src={avatarUrl} alt={msg.sender} />
                          ) : (
                            <span>{String(msg.sender || '?').charAt(0).toUpperCase()}</span>
                          )}
                        </div>
                      </div>
                    )}

                    <div className="chat-bubble-wrap">
                    <div className="chat-bubble">
                      {msg.replyTo && (
                        <div className="chat-quote">
                          <span className="chat-quote-sender">{msg.replyTo.sender}</span>
                          <span className="chat-quote-text">{msg.replyTo.text}</span>
                        </div>
                      )}
                      <div>{msg.text}</div>
                    </div>

                    <div className="chat-msg-actions">
                      <button
                        type="button"
                        className="msg-action-btn"
                        onClick={(e) => {
                          e.stopPropagation();
                          setPickerMsgId(pickerMsgId === msg.id ? null : msg.id);
                        }}
                        title="React"
                        aria-label="React to message"
                      >
                        <SmilePlus size={13} />
                      </button>
                      <button
                        type="button"
                        className="msg-action-btn"
                        onClick={() => startReply(msg)}
                        title="Reply"
                        aria-label="Reply to message"
                      >
                        <CornerUpLeft size={13} />
                      </button>
                    </div>

                    {pickerMsgId === msg.id && (
                      <div
                        className="msg-reaction-picker"
                        onClick={(e) => e.stopPropagation()}
                      >
                        {MSG_REACTIONS.map((emoji) => (
                          <button
                            key={emoji}
                            type="button"
                            onClick={() => {
                              onReactToMessage(msg.id, emoji);
                              setPickerMsgId(null);
                            }}
                          >
                            {emoji}
                          </button>
                        ))}
                      </div>
                    )}
                    </div>
                  </div>

                  {reactionEntries.length > 0 && (
                    <div className="msg-reactions-row">
                      {reactionEntries.map(([emoji, names]) => (
                        <button
                          key={emoji}
                          type="button"
                          className="msg-reaction-pill"
                          title={names.join(', ')}
                          onClick={() => onReactToMessage(msg.id, emoji)}
                        >
                          <span>{emoji}</span>
                          {names.length > 1 && <span>{names.length}</span>}
                        </button>
                      ))}
                    </div>
                  )}

                  <span className="chat-time">{formatClock(msg.timestamp)}</span>
                </div>
              );
            })}
            <div ref={endRef} />
          </div>

          {typingText && (
            <div className="typing-indicator" aria-live="polite">
              <span className="typing-dots">
                <span />
                <span />
                <span />
              </span>
              <span>{typingText}</span>
            </div>
          )}

          {replyTo && (
            <div className="reply-preview-bar">
              <CornerUpLeft size={13} color="#fb7185" style={{ flexShrink: 0 }} />
              <div className="reply-preview-meta">
                <span className="reply-preview-name">Replying to {replyTo.sender}</span>
                <span className="reply-preview-text">{replyTo.text}</span>
              </div>
              <button
                type="button"
                className="reply-cancel-btn"
                onClick={() => setReplyTo(null)}
                aria-label="Cancel reply"
              >
                <X size={13} />
              </button>
            </div>
          )}

          <form className="chat-composer" onSubmit={handleSubmit}>
            <input
              ref={inputRef}
              type="text"
              className="chat-input"
              value={draft}
              onChange={handleDraftChange}
              placeholder={replyTo ? `Reply to ${replyTo.sender}...` : 'Type a message...'}
              enterKeyHint="send"
              maxLength={500}
              aria-label="Send a chat message"
            />
            <div className="hold-heart-wrap">
              <div className="mini-hearts-layer" aria-hidden="true">
                {miniHearts.map((h) => (
                  <span
                    key={h.id}
                    className="mini-heart"
                    style={{ '--mini-drift': `${h.drift}px` }}
                  >
                    ❤️
                  </span>
                ))}
              </div>
              <button
                type="button"
                className={`hold-heart-btn ${holdingHeart ? 'hold-heart-btn--active' : ''}`}
                onPointerDown={startHoldHeart}
                onPointerUp={stopHoldHeart}
                onPointerLeave={stopHoldHeart}
                onPointerCancel={stopHoldHeart}
                onContextMenu={(e) => e.preventDefault()}
                title="Hold to send a stream of hearts"
                aria-label="Press and hold to send hearts"
              >
                <Heart size={18} fill="currentColor" />
              </button>
            </div>
            <button type="submit" className="chat-send-btn" aria-label="Send message">
              <Send size={16} />
            </button>
          </form>
        </>
      )}

      {tab === 'queue' && (
        <div className="queue-list">
          {queue.length === 0 ? (
            <div className="queue-empty">
              <ListMusic size={26} color="#475569" />
              <div>No songs queued yet</div>
              <div style={{ fontSize: 12, color: '#64748b' }}>
                Radio Mode will auto-play similar songs when this ends
              </div>
            </div>
          ) : (
            queue.map((item, idx) => (
              <div className="queue-item" key={item.queueId}>
                <span className="queue-index">{idx + 1}</span>
                <img src={item.thumbnail} alt={item.title} loading="lazy" />
                <div className="queue-item-meta">
                  <div className="queue-item-title">{item.title}</div>
                  <div className="queue-item-sub">
                    {item.author} • {item.addedBy}
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 4 }}>
                  <button
                    type="button"
                    className="ctrl-btn"
                    style={{ width: 30, height: 30 }}
                    onClick={() => onPlayQueueItem(item.queueId)}
                    title="Play now"
                    aria-label="Play queued item now"
                  >
                    <Play size={12} fill="currentColor" />
                  </button>
                  <button
                    type="button"
                    className="ctrl-btn"
                    style={{ width: 30, height: 30 }}
                    onClick={() => onRemoveQueueItem(item.queueId)}
                    title="Remove from queue"
                    aria-label="Remove from queue"
                  >
                    <Trash2 size={12} color="#fb7185" />
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {tab === 'liked' && adminUnlocked && (
        <div className="liked-panel">
          <div className="liked-toolbar">
            <div className="liked-search-box">
              <Search size={13} color="#94a3b8" style={{ flexShrink: 0 }} />
              <input
                type="search"
                value={likeFilter}
                onChange={(e) => setLikeFilter(e.target.value)}
                placeholder="Filter liked songs..."
                aria-label="Filter liked songs"
              />
            </div>
            <div className="liked-actions-row">
              <button
                type="button"
                className="liked-action-pill liked-action-pill--primary"
                onClick={() => onShuffleLiked?.()}
                disabled={likedSongs.length === 0}
                title="Shuffle play liked songs"
              >
                <Shuffle size={12} /> Shuffle
              </button>
              <button
                type="button"
                className="liked-action-pill"
                onClick={() => onQueueAllLiked?.()}
                disabled={likedSongs.length === 0}
                title="Queue cached liked songs"
              >
                <Plus size={12} /> Queue
              </button>
              <button
                type="button"
                className={`liked-action-pill ${importOpen ? 'liked-action-pill--active' : ''}`}
                onClick={() => {
                  setImportErr('');
                  setImportOpen((v) => !v);
                }}
                title="Import public Spotify playlist"
              >
                <Download size={12} /> Spotify
              </button>
            </div>

            {importOpen && (
              <form
                className="liked-import-form"
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (!spotifyUrl.trim() || importing) return;
                  setImporting(true);
                  setImportErr('');
                  const res = await onImportSpotify?.(spotifyUrl.trim());
                  setImporting(false);
                  if (res?.ok) {
                    setSpotifyUrl('');
                    setImportOpen(false);
                  } else {
                    setImportErr(res?.error || 'Could not import playlist.');
                  }
                }}
              >
                <input
                  type="url"
                  value={spotifyUrl}
                  onChange={(e) => {
                    setSpotifyUrl(e.target.value);
                    if (importErr) setImportErr('');
                  }}
                  placeholder="https://open.spotify.com/playlist/..."
                  required
                />
                <button type="submit" disabled={importing}>
                  {importing ? <Loader2 size={13} className="spin" /> : 'Import'}
                </button>
                {importErr && <div className="liked-import-err">{importErr}</div>}
              </form>
            )}
          </div>

          <div className="liked-list">
            {(() => {
              const q = likeFilter.trim().toLowerCase();
              const filtered = q
                ? likedSongs.filter(
                    (s) =>
                      s.title?.toLowerCase().includes(q) || s.author?.toLowerCase().includes(q)
                  )
                : likedSongs;

              if (filtered.length === 0) {
                return (
                  <div className="queue-empty">
                    <Heart size={26} color="#fb7185" fill="rgba(251, 113, 133, 0.16)" />
                    <div>{likedSongs.length === 0 ? 'No liked songs yet' : 'No matches found'}</div>
                    <div style={{ fontSize: 11.5, color: '#64748b', maxWidth: 230 }}>
                      {likedSongs.length === 0
                        ? 'Tap the heart next to any song or paste a Spotify playlist link above.'
                        : 'Try a different song or artist name.'}
                    </div>
                  </div>
                );
              }

              return filtered.map((item) => {
                const isBusy = resolvingId === item.id;
                const isCurrent = Boolean(item.videoId && playback?.videoId === item.videoId);
                return (
                  <div
                    className={`queue-item liked-item ${isCurrent ? 'liked-item--playing' : ''}`}
                    key={item.id}
                  >
                    {item.thumbnail ? (
                      <img src={item.thumbnail} alt={item.title} loading="lazy" />
                    ) : (
                      <div className="liked-thumb-fallback">
                        <Heart size={14} fill="currentColor" />
                      </div>
                    )}
                    <div className="queue-item-meta">
                      <div className="queue-item-title">{item.title}</div>
                      <div className="queue-item-sub">
                        {item.author}
                        {item.duration ? ` • ${item.duration}` : ''}
                      </div>
                    </div>
                    <div className="liked-item-actions">
                      <button
                        type="button"
                        className="ctrl-btn"
                        style={{ width: 28, height: 28 }}
                        disabled={isBusy}
                        onClick={async () => {
                          setResolvingId(item.id);
                          await onPlayLikedItem?.(item);
                          setResolvingId(null);
                        }}
                        title="Play now"
                        aria-label="Play liked song"
                      >
                        {isBusy ? (
                          <Loader2 size={11} className="spin" />
                        ) : (
                          <Play size={11} fill="currentColor" />
                        )}
                      </button>
                      <button
                        type="button"
                        className="ctrl-btn"
                        style={{ width: 28, height: 28 }}
                        disabled={isBusy}
                        onClick={async () => {
                          setResolvingId(item.id);
                          await onQueueLikedItem?.(item);
                          setResolvingId(null);
                        }}
                        title="Add to queue"
                        aria-label="Queue liked song"
                      >
                        <Plus size={12} />
                      </button>
                      <button
                        type="button"
                        className="ctrl-btn"
                        style={{ width: 28, height: 28 }}
                        onClick={() => onRemoveLike?.(item)}
                        title="Remove from Liked Songs"
                        aria-label="Remove liked song"
                      >
                        <Trash2 size={11} color="#fb7185" />
                      </button>
                    </div>
                  </div>
                );
              });
            })()}
          </div>
        </div>
      )}

      {tab === 'lyrics' && (
        <div className="lyrics-panel">
          {!playback?.videoId ? (
            <div className="queue-empty">
              <AlignLeft size={26} color="#475569" />
              <div>Play a song to see live synced lyrics</div>
            </div>
          ) : lyricsState.loading ? (
            <div className="queue-empty">
              <Loader2 size={22} className="spin" color="#fb7185" />
              <div>Finding synced lyrics...</div>
            </div>
          ) : lyricsState.synced ? (
            <>
              <div className="lyrics-header lyrics-header--row">
                <div className="lyrics-header-meta">
                  <span className="lyrics-track">{lyricsState.trackName}</span>
                  <span className="lyrics-artist">
                    {lyricsFocusMode
                      ? lyricsState.artistName
                      : `${lyricsState.artistName} • Tap a line to jump`}
                  </span>
                </div>
                <div className="lyrics-header-controls">
                  <div className="lyric-nudge-pill" title="Fine-tune lyrics timing">
                    <button type="button" onClick={() => nudgeOffset(-0.5)} aria-label="Delay lyrics 0.5s">
                      −
                    </button>
                    <span>{lyricOffset === 0 ? 'Sync' : `${lyricOffset > 0 ? '+' : ''}${lyricOffset}s`}</span>
                    <button type="button" onClick={() => nudgeOffset(0.5)} aria-label="Advance lyrics 0.5s">
                      +
                    </button>
                  </div>
                  <button
                    type="button"
                    className="lyrics-mode-toggle"
                    onClick={() => setLyricsFocusMode((v) => !v)}
                    title={lyricsFocusMode ? 'Show all lyrics' : 'Show active line only'}
                  >
                    {lyricsFocusMode ? 'All' : 'Focus'}
                  </button>
                </div>
              </div>

              {lyricsFocusMode ? (
                <div className="lyrics-spotlight">
                  {playback?.thumbnail && (
                    <div
                      className="lyrics-spotlight-bg"
                      style={{ backgroundImage: `url("${playback.thumbnail}")` }}
                      aria-hidden="true"
                    />
                  )}
                  <div className="lyrics-spotlight-scrim" aria-hidden="true" />

                  <div className="lyrics-spotlight-inner">
                    {activeLyricIndex >= 0 ? (
                      <div key={activeLyricIndex} className="spotlight-line-card">
                        <span className="spotlight-quote-mark" aria-hidden="true">“</span>
                        <div className="spotlight-line-text">
                          {lyricsState.lines[activeLyricIndex]?.text}
                        </div>
                        <span className="spotlight-accent-line" aria-hidden="true" />
                      </div>
                    ) : (
                      <div className="spotlight-intro">
                        <span className="spotlight-dots" aria-hidden="true">
                          <span />
                          <span />
                          <span />
                        </span>
                        <span>Music playing...</span>
                      </div>
                    )}
                  </div>
                </div>
              ) : (
                <div className="lyrics-scroll">
                  {lyricsState.lines.map((line, idx) => {
                    const isActive = idx === activeLyricIndex;
                    const isPast = idx < activeLyricIndex;
                    return (
                      <button
                        key={`${idx}-${line.time}`}
                        ref={isActive ? activeLyricRef : null}
                        type="button"
                        className={`lyric-line ${isActive ? 'lyric-line--active' : ''} ${
                          isPast ? 'lyric-line--past' : ''
                        }`}
                        onClick={() => onSeekToTime?.(line.time)}
                      >
                        {line.text}
                      </button>
                    );
                  })}
                </div>
              )}
            </>
          ) : lyricsState.found && lyricsState.plainLyrics ? (
            <>
              <div className="lyrics-header">
                <span className="lyrics-track">{lyricsState.trackName}</span>
                <span className="lyrics-artist">{lyricsState.artistName}</span>
              </div>
              <div className="lyrics-plain">{lyricsState.plainLyrics}</div>
            </>
          ) : (
            <div className="queue-empty">
              <AlignLeft size={26} color="#475569" />
              <div>Lyrics aren&apos;t available for this video</div>
              <div style={{ fontSize: 11.5, color: '#64748b' }}>
                Try the official song version for live synced lyrics.
              </div>
            </div>
          )}
        </div>
      )}
    </aside>
  );
}
