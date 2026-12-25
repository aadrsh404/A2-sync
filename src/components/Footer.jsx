import React from 'react';
import { Heart, Radio, Copy } from 'lucide-react';

export default function Footer({ roomId, connected, brandCredit, onCopyRoom }) {
  return (
    <footer className="app-footer">
      <div className="footer-inner">
        <div className="footer-credit">
          {brandCredit ? (
            <>
              <Heart size={13} className="rose" fill="currentColor" />
              <span>{brandCredit}</span>
              <span style={{ color: '#475569', fontWeight: 500 }}>•</span>
              <span style={{ color: '#94a3b8', fontWeight: 600 }}>A2Sync</span>
            </>
          ) : (
            <>
              <span style={{ color: '#f8fafc', fontWeight: 700 }}>A2Sync</span>
              <span style={{ color: '#475569', fontWeight: 500 }}>•</span>
              <span style={{ color: '#94a3b8', fontWeight: 500 }}>Watch &amp; Listen Together</span>
            </>
          )}
        </div>

        <div className="footer-meta">
          <span
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              color: connected ? '#34d399' : '#fbbf24',
              fontWeight: 600,
            }}
          >
            <Radio size={12} />
            {connected ? 'Realtime Sync Active' : 'Reconnecting...'}
          </span>

          {roomId && (
            <button
              type="button"
              onClick={onCopyRoom}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                color: '#38bdf8',
                fontWeight: 700,
                fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
              }}
              title="Copy room invite link"
            >
              <Copy size={11} />
              {roomId}
            </button>
          )}
        </div>
      </div>
    </footer>
  );
}
