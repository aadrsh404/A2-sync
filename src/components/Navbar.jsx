import React, { useEffect, useRef, useState } from 'react';
import {
  Heart,
  Search,
  X,
  Play,
  Plus,
  Disc3,
  Share2,
  Loader2,
  Sparkles,
  ArrowUpLeft,
  Film,
  Instagram,
  RefreshCw,
  Mic,
  MicOff,
  Crown,
  PenTool,
  Loader2 as VoiceSpinner,
} from 'lucide-react';
import { extractYouTubeId } from '../lib/youtube';
import { resolveMovieInput } from '../lib/mediaSource';
import NavbarStars from './NavbarStars.jsx';

const FALLBACK_BOLLYWOOD_PICKS = [
  { videoId: 'Umqb9KENgmk', shortTitle: 'Tum Hi Ho', title: 'Arijit Singh - Tum Hi Ho (Aashiqui 2)', author: 'T-Series', duration: '4:28', thumbnail: 'https://i.ytimg.com/vi/Umqb9KENgmk/hqdefault.jpg' },
  { videoId: 'BddP6PYo2gs', shortTitle: 'Kesariya', title: 'Kesariya - Brahmāstra | Arijit Singh', author: 'Sony Music India', duration: '2:53', thumbnail: 'https://i.ytimg.com/vi/BddP6PYo2gs/hqdefault.jpg' },
  { videoId: 'orYf6VDtj_k', shortTitle: 'Raataan Lambiyan', title: 'Raataan Lambiyan - Shershaah | Jubin Nautiyal', author: 'Sony Music India', duration: '3:54', thumbnail: 'https://i.ytimg.com/vi/orYf6VDtj_k/hqdefault.jpg' },
  { videoId: '9pIXNy-pS10', shortTitle: 'Khairiyat', title: 'Khairiyat - Chhichhore | Arijit Singh', author: 'T-Series', duration: '3:46', thumbnail: 'https://i.ytimg.com/vi/9pIXNy-pS10/hqdefault.jpg' },
  { videoId: 'Nnop2walGmM', shortTitle: 'Tum Se', title: 'Tum Se - Teri Baaton Mein Aisa Uljha Jiya', author: 'T-Series', duration: '4:22', thumbnail: 'https://i.ytimg.com/vi/Nnop2walGmM/hqdefault.jpg' },
  { videoId: 'FJ55SHCzt88', shortTitle: 'Humdard', title: 'Humdard - Ek Villain | Arijit Singh', author: 'T-Series', duration: '4:19', thumbnail: 'https://i.ytimg.com/vi/FJ55SHCzt88/hqdefault.jpg' },
];

function pickRandomSix(pool) {
  const arr = [...pool];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr.slice(0, 6);
}

export default function Navbar({
  roomId,
  participants,
  selfId,
  selfName,
  adminState,
  hostState,
  onTransferHost,
  vibeMode,
  voiceActive = false,
  voiceConnecting = false,
  voiceMuted = false,
  drawMode = false,
  onToggleDraw,
  onToggleVoice,
  onToggleVibe,
  onOpenLobby,
  onPlayNow,
  onQueueAdd,
}) {
  const [query, setQuery] = useState('');
  const [suggestions, setSuggestions] = useState([]);
  const [results, setResults] = useState([]);
  const [trendingPool, setTrendingPool] = useState(FALLBACK_BOLLYWOOD_PICKS);
  const [quickPicks, setQuickPicks] = useState(() => pickRandomSix(FALLBACK_BOLLYWOOD_PICKS));
  const [sourceLabel, setSourceLabel] = useState('');
  const [note, setNote] = useState('');
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState(false);
  const [movieOpen, setMovieOpen] = useState(false);
  const [movieUrl, setMovieUrl] = useState('');
  const [movieTitle, setMovieTitle] = useState('');
  const [movieErr, setMovieErr] = useState('');
  const wrapRef = useRef(null);
  const searchDebounceRef = useRef(null);
  const suggestDebounceRef = useRef(null);
  const activeReqRef = useRef(0);

  useEffect(() => {
    function handleOutside(e) {
      if (wrapRef.current && !wrapRef.current.contains(e.target)) {
        setOpen(false);
      }
    }
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('touchstart', handleOutside);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('touchstart', handleOutside);
    };
  }, []);

  // Load fresh live Bollywood trending songs for Quick Picks
  useEffect(() => {
    fetch('/api/trending')
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (Array.isArray(data?.items) && data.items.length >= 4) {
          setTrendingPool(data.items);
          setQuickPicks(pickRandomSix(data.items));
        }
      })
      .catch(() => {});
  }, []);

  function refreshQuickPicks() {
    setQuickPicks(pickRandomSix(trendingPool));
  }

  async function runSuggest(term) {
    const q = term.trim();
    if (!q || extractYouTubeId(q)) {
      setSuggestions([]);
      return;
    }
    try {
      const res = await fetch(`/api/suggest?q=${encodeURIComponent(q)}`);
      if (!res.ok) return;
      const data = await res.json();
      setSuggestions(Array.isArray(data.suggestions) ? data.suggestions : []);
    } catch {
      setSuggestions([]);
    }
  }

  async function runSearch(searchTerm) {
    const q = searchTerm.trim();
    if (!q) {
      setResults([]);
      setNote('');
      setSourceLabel('');
      setLoading(false);
      return;
    }
    const reqId = ++activeReqRef.current;
    setLoading(true);
    setOpen(true);
    setNote('');

    try {
      const res = await fetch(`/api/search?q=${encodeURIComponent(q)}`);
      if (!res.ok) throw new Error('Search request failed');
      const data = await res.json();
      if (reqId !== activeReqRef.current) return;
      setResults(Array.isArray(data.items) ? data.items : []);
      setSourceLabel(
        data.source === 'youtube' || data.source === 'api' || data.source === 'oembed'
          ? 'Live YouTube'
          : 'Suggested'
      );
      setNote(data.note || '');
    } catch {
      if (reqId !== activeReqRef.current) return;
      const id = extractYouTubeId(q);
      if (id) {
        setResults([
          {
            videoId: id,
            title: `YouTube Video (${id})`,
            author: 'Direct Link',
            duration: '',
            thumbnail: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
          },
        ]);
        setSourceLabel('Direct Link');
      } else {
        setResults([]);
        setNote('Could not reach search right now. Paste a YouTube link directly.');
      }
    } finally {
      if (reqId === activeReqRef.current) setLoading(false);
    }
  }

  function handleInputChange(e) {
    const val = e.target.value;
    setQuery(val);
    if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current);
    if (suggestDebounceRef.current) clearTimeout(suggestDebounceRef.current);

    if (!val.trim()) {
      setSuggestions([]);
      setResults([]);
      setNote('');
      setSourceLabel('');
      return;
    }

    setOpen(true);

    if (extractYouTubeId(val)) {
      setSuggestions([]);
      runSearch(val);
      return;
    }

    // Fast real-time YouTube autocomplete
    suggestDebounceRef.current = setTimeout(() => {
      runSuggest(val);
    }, 120);

    // Real-time YouTube video results as you type
    searchDebounceRef.current = setTimeout(() => {
      runSearch(val);
    }, 320);
  }

  function handleSubmit(e) {
    e.preventDefault();
    if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current);
    if (suggestDebounceRef.current) clearTimeout(suggestDebounceRef.current);
    setSuggestions([]);
    runSearch(query);
  }

  function handlePickSuggestion(text) {
    setQuery(text);
    setSuggestions([]);
    runSearch(text);
  }

  function handleSelectPlay(track) {
    onPlayNow(track);
    setOpen(false);
    setQuery('');
    setSuggestions([]);
  }

  function handleSelectQueue(track) {
    onQueueAdd(track);
    setOpen(false);
    setQuery('');
    setSuggestions([]);
  }

  function handleMovieSubmit(e) {
    e.preventDefault();
    const resolved = resolveMovieInput(movieUrl, movieTitle);
    if (!resolved) {
      setMovieErr('Paste a valid http/https movie link (.mp4, .m3u8, Drive, YouTube, or embed).');
      return;
    }
    setMovieErr('');
    onPlayNow(resolved);
    setMovieOpen(false);
    setMovieUrl('');
    setMovieTitle('');
  }

  const uniqueNames = Array.from(new Set(participants.map((p) => p.name).filter(Boolean)));
  const isSyncedWithPartner = participants.length >= 2;
  const partnerLabel = (() => {
    if (!roomId) return 'Not in a room';
    if (!isSyncedWithPartner) return 'Waiting for partner to join...';
    const pairText =
      uniqueNames.length >= 2
        ? `${uniqueNames[0]} & ${uniqueNames[1]}`
        : `${selfName || 'Host'} & Partner`;
    return `Synced Live • ${pairText} Connected`;
  })();

  const brandCredit = adminState?.unlocked ? adminState?.brandCredit || '' : '';

  return (
    <header className="navbar">
      <NavbarStars />
      <div className={`navbar-top ${adminState?.unlocked ? 'navbar-top--admin' : ''}`}>
        {/* Clean Brand Identity */}
        <div className="brand-group">
          <div className="logo-badge logo-badge--sm" title="A2Sync">
            <img src="/logo.png?v=1111" alt="A2Sync logo" />
          </div>
          <div className="brand-meta">
            <span className="brand-name">A2Sync</span>
            <span className="credit-pill credit-pill--subtle">
              {brandCredit ? (
                <>
                  <Heart size={9} className="heart-icon" fill="currentColor" />
                  {brandCredit}
                </>
              ) : (
                'Built by Aadu'
              )}
            </span>
          </div>
        </div>

        {/* Centered subtle Follow Us pill above Search (Desktop) */}
        <a
          href="https://www.instagram.com/aaduuu__._07/"
          target="_blank"
          rel="noopener noreferrer"
          className="ig-follow-pill ig-follow-pill--desktop"
          title="Follow us on Instagram"
          aria-label="Follow us on Instagram"
        >
          <Instagram size={14} className="ig-icon" />
          <span>Follow Us</span>
        </a>

        {/* Clean Status + Compact Actions */}
        <div className="nav-right">
          <div
            className={`partner-pill ${isSyncedWithPartner ? 'partner-pill--synced' : ''}`}
            role="status"
            aria-live="polite"
          >
            <span className={`status-dot ${isSyncedWithPartner ? 'status-dot--live' : ''}`} />
            <span className="partner-pill-text">{partnerLabel}</span>
          </div>

          <div className="nav-action-cluster">
            <a
              href="https://www.instagram.com/aaduuu__._07/"
              target="_blank"
              rel="noopener noreferrer"
              className="ig-follow-pill ig-follow-pill--mobile"
              title="Follow us on Instagram"
              aria-label="Follow us on Instagram"
            >
              <Instagram size={14} className="ig-icon" />
            </a>

            {adminState?.unlocked && (
              <>
                {roomId && hostState?.enabled && hostState?.hostName && (
                  <button
                    type="button"
                    className={`icon-pill-btn icon-pill-btn--crown ${
                      hostState.hostId === selfId ? 'icon-pill-btn--crown-host' : ''
                    }`}
                    onClick={() => {
                      if (hostState.hostId === selfId) onTransferHost?.();
                    }}
                    title={
                      hostState.hostId === selfId
                        ? 'You have playback control • tap to pass crown'
                        : `${hostState.hostName} has playback control`
                    }
                  >
                    <Crown size={13} fill="currentColor" />
                    <span className="hide-xs">{hostState.hostName}</span>
                  </button>
                )}
                <button
                  type="button"
                  className={`icon-pill-btn ${voiceActive ? 'icon-pill-btn--voice-live' : ''}`}
                  onClick={onToggleVoice}
                  disabled={voiceConnecting}
                  title={voiceActive ? 'Leave live voice' : 'Join live voice'}
                  aria-label={voiceActive ? 'Leave live voice' : 'Join live voice'}
                >
                  {voiceConnecting ? (
                    <VoiceSpinner size={14} className="spin" />
                  ) : voiceActive ? (
                    voiceMuted ? <MicOff size={14} /> : <Mic size={14} />
                  ) : (
                    <Mic size={14} />
                  )}
                  <span className="hide-xs">{voiceActive ? (voiceMuted ? 'Muted' : 'Live') : 'Voice'}</span>
                </button>
                <button
                  type="button"
                  className={`icon-pill-btn ${drawMode ? 'icon-pill-btn--draw-active' : ''}`}
                  onClick={onToggleDraw}
                  title={drawMode ? 'Close live screen drawing' : 'Draw live on screen'}
                  aria-label="Toggle live screen drawing"
                >
                  <PenTool size={13} />
                  <span className="hide-xs">{drawMode ? 'Drawing' : 'Draw'}</span>
                </button>
                <button
                  type="button"
                  className={`icon-pill-btn ${movieOpen ? 'icon-pill-btn--active' : ''}`}
                  onClick={() => {
                    setMovieErr('');
                    setMovieOpen((v) => !v);
                  }}
                  title="Watch movie link together"
                >
                  <Film size={14} />
                  <span className="hide-xs">Movie</span>
                </button>
              </>
            )}

            <button
              type="button"
              className={`icon-pill-btn ${vibeMode ? 'icon-pill-btn--active' : ''}`}
              onClick={onToggleVibe}
              title="Toggle cozy Music Vibe Mode"
            >
              <Disc3 size={14} />
              <span className="hide-xs">{vibeMode ? 'Vibe On' : 'Vibe'}</span>
            </button>
          </div>

          <button
            type="button"
            className="icon-pill-btn icon-pill-btn--rose"
            onClick={onOpenLobby}
            title="Room lobby & invite link"
          >
            <Share2 size={14} />
            {roomId ? <span className="room-code-chip">{roomId}</span> : <span>Invite</span>}
          </button>
        </div>
      </div>

      {/* Spacious Dedicated Real-Time YouTube Search Row */}
      <div className="navbar-search-row">
        <div className="search-wrap" ref={wrapRef}>
          <form className="search-box" onSubmit={handleSubmit}>
            <Search size={16} color="#94a3b8" style={{ flexShrink: 0 }} />
            <input
              type="search"
              enterKeyHint="search"
              value={query}
              onChange={handleInputChange}
              onFocus={() => setOpen(true)}
              placeholder="Search YouTube or paste link..."
              aria-label="Search YouTube song or paste URL"
            />
            {loading && <Loader2 size={15} className="spin" color="#38bdf8" style={{ flexShrink: 0 }} />}
            {query && (
              <button
                type="button"
                className="search-clear-btn"
                onClick={() => {
                  setQuery('');
                  setSuggestions([]);
                  setResults([]);
                  setNote('');
                  setSourceLabel('');
                }}
                aria-label="Clear search"
              >
                <X size={14} />
              </button>
            )}
            <button type="submit" className="search-submit-btn">
              Search
            </button>
          </form>

          {open && (
            <div className="search-dropdown" role="listbox">
              {/* Live Trending Bollywood Quick Picks when input is empty */}
              {!query.trim() && (
                <div className="mood-section">
                  <div className="search-dropdown-header">
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                      <Heart size={11} color="#fb7185" fill="#fb7185" />
                      Trending Bollywood
                    </span>
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 10 }}>
                      <button
                        type="button"
                        onClick={refreshQuickPicks}
                        className="dropdown-close-btn"
                        title="Show different songs"
                        style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}
                      >
                        <RefreshCw size={11} /> Shuffle
                      </button>
                      <button
                        type="button"
                        onClick={() => setOpen(false)}
                        className="dropdown-close-btn"
                      >
                        Close
                      </button>
                    </div>
                  </div>
                  <div className="mood-chips">
                    {quickPicks.map((track) => (
                      <button
                        key={track.videoId}
                        type="button"
                        className="mood-chip"
                        onClick={() => handleSelectPlay(track)}
                        title={track.title}
                      >
                        <Sparkles size={11} color="#fb7185" />
                        {track.shortTitle || track.title}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Live YouTube Autocomplete Suggestions */}
              {query.trim() && suggestions.length > 0 && (
                <div className="suggest-list">
                  {suggestions.map((text) => (
                    <button
                      key={text}
                      type="button"
                      className="suggest-item"
                      onClick={() => handlePickSuggestion(text)}
                    >
                      <Search size={13} color="#64748b" />
                      <span>{text}</span>
                      <ArrowUpLeft size={13} color="#475569" style={{ marginLeft: 'auto' }} />
                    </button>
                  ))}
                </div>
              )}

              {/* Real-Time Video Results */}
              {query.trim() && (
                <>
                  <div className="search-dropdown-header" style={{ paddingTop: suggestions.length ? 10 : 6 }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                      <span className={`live-mini-dot ${sourceLabel === 'Live YouTube' ? 'live-mini-dot--on' : ''}`} />
                      {loading
                        ? 'Searching YouTube live...'
                        : `${results.length} ${sourceLabel || 'Results'}`}
                    </span>
                    <button
                      type="button"
                      onClick={() => setOpen(false)}
                      className="dropdown-close-btn"
                    >
                      Close
                    </button>
                  </div>

                  {note && <div className="search-note">{note}</div>}

                  {!loading && results.length === 0 && !note && (
                    <div className="search-empty-text">
                      Type a song name or paste any YouTube URL.
                    </div>
                  )}

                  {results.map((item) => (
                    <div className="search-result-item" key={item.videoId}>
                      <button
                        type="button"
                        className="search-thumb-btn"
                        onClick={() => handleSelectPlay(item)}
                        title="Play now for both"
                      >
                        <img src={item.thumbnail} alt={item.title} loading="lazy" />
                        {item.duration && <span className="search-duration">{item.duration}</span>}
                      </button>
                      <div className="search-meta">
                        <div className="search-title">{item.title}</div>
                        <div className="search-author">{item.author}</div>
                      </div>
                      <div className="search-actions">
                        <button
                          type="button"
                          className="btn-play-now"
                          onClick={() => handleSelectPlay(item)}
                        >
                          <Play size={11} fill="currentColor" /> Play
                        </button>
                        <button
                          type="button"
                          className="btn-queue-add"
                          onClick={() => handleSelectQueue(item)}
                        >
                          <Plus size={11} /> Queue
                        </button>
                      </div>
                    </div>
                  ))}
                </>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Mobile-only compact live partner sync bar */}
      <div
        className={`mobile-partner-strip ${isSyncedWithPartner ? 'mobile-partner-strip--synced' : ''}`}
        role="status"
        aria-live="polite"
      >
        <span className={`status-dot ${isSyncedWithPartner ? 'status-dot--live' : ''}`} />
        <span>{partnerLabel}</span>
      </div>

      {/* Admin-Only Movie Link Modal */}
      {movieOpen && adminState?.unlocked && (
        <div
          className="movie-modal-backdrop"
          onClick={() => setMovieOpen(false)}
          role="dialog"
          aria-modal="true"
          aria-label="Play movie link together"
        >
          <form
            className="movie-modal"
            onClick={(e) => e.stopPropagation()}
            onSubmit={handleMovieSubmit}
          >
            <div className="movie-modal-head">
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                <Film size={16} color="#38bdf8" />
                <strong>Movie Link Player</strong>
              </span>
              <button
                type="button"
                className="search-clear-btn"
                onClick={() => setMovieOpen(false)}
                aria-label="Close movie modal"
              >
                <X size={16} />
              </button>
            </div>
            <p className="movie-modal-sub">
              Paste a direct <strong>.mp4</strong>, <strong>.m3u8</strong> (HLS),{' '}
              <strong>Google Drive</strong>, <strong>YouTube</strong>, or embed URL.
            </p>
            <input
              type="url"
              className="lobby-input"
              value={movieUrl}
              onChange={(e) => {
                setMovieUrl(e.target.value);
                if (movieErr) setMovieErr('');
              }}
              placeholder="https://... movie or video link"
              autoFocus
              required
            />
            <input
              type="text"
              className="lobby-input"
              value={movieTitle}
              onChange={(e) => setMovieTitle(e.target.value)}
              placeholder="Movie title (optional)"
              maxLength={80}
            />
            {movieErr && <div className="lobby-pin-error">{movieErr}</div>}
            <div className="movie-modal-actions">
              <button
                type="button"
                className="lobby-btn-join"
                onClick={() => setMovieOpen(false)}
                style={{ justifyContent: 'center' }}
              >
                Cancel
              </button>
              <button type="submit" className="lobby-btn-primary" style={{ marginTop: 0 }}>
                <Play size={15} fill="currentColor" />
                Watch Together
              </button>
            </div>
          </form>
        </div>
      )}
    </header>
  );
}
