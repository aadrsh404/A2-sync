import React from 'react';

/**
 * Cute tiny JCB snowplow that drives back and forth along the top edge
 * of the YouTube search bar, pushing a tiny puff of snow.
 * Pure CSS GPU-accelerated motion with pointer-events: none.
 */
export default function SnowPlow() {
  return (
    <div className="snow-plow-track" aria-hidden="true">
      {/* Fluffy snow layer resting on top of the search bar */}
      <div className="search-snow-layer" />

      {/* Cute Mini JCB Snowplow */}
      <div className="jcb-runner">
        <div className="jcb-body">
          {/* Tiny snow puff pushed in front of the blade */}
          <span className="jcb-snow-puff" />
          <svg
            width="28"
            height="18"
            viewBox="0 0 28 18"
            fill="none"
            xmlns="http://www.w3.org/2000/svg"
            className="jcb-svg"
          >
            {/* Blinking amber roof beacon */}
            <circle cx="9.5" cy="2.2" r="1.4" fill="#fbbf24" className="jcb-beacon" />
            {/* Cab roof */}
            <rect x="4" y="3.4" width="11" height="1.8" rx="0.9" fill="#1e293b" />
            {/* Cab frame (cute golden yellow) */}
            <path
              d="M4.5 5H14L15.4 10.5H4.2V5Z"
              fill="#facc15"
              stroke="#eab308"
              strokeWidth="0.6"
            />
            {/* Cozy tinted glass window */}
            <path d="M6.2 6.1H12.8L13.7 9.4H6.2V6.1Z" fill="#bae6fd" opacity="0.92" />
            <path d="M7 6.5L8.6 9H7.4L6.5 7.4L7 6.5Z" fill="#ffffff" opacity="0.65" />
            {/* Engine hood */}
            <rect x="13.5" y="7.8" width="7" height="4.8" rx="1.2" fill="#facc15" stroke="#ca8a04" strokeWidth="0.5" />
            {/* Tiny exhaust chimney */}
            <rect x="16.8" y="5.1" width="1.3" height="2.8" rx="0.5" fill="#334155" />
            {/* Lower chassis */}
            <rect x="2.8" y="10.4" width="18" height="3.2" rx="1.3" fill="#1e293b" />
            {/* Plow arm */}
            <path d="M20 11.4L23.4 12.2" stroke="#475569" strokeWidth="1.5" strokeLinecap="round" />
            {/* Curved snowplow blade */}
            <path
              d="M23.2 8.8C24.8 9.4 25.6 11.4 25.4 13.8L22.6 13.6C23 11.8 23.1 10.2 23.2 8.8Z"
              fill="#e2e8f0"
              stroke="#94a3b8"
              strokeWidth="0.5"
            />
            {/* Tiny headlights */}
            <circle cx="20.4" cy="9.4" r="0.85" fill="#fef08a" />
            {/* Cute wheels */}
            <circle cx="6.8" cy="14.2" r="2.7" fill="#0f172a" stroke="#334155" strokeWidth="0.8" />
            <circle cx="6.8" cy="14.2" r="1.05" fill="#facc15" />
            <circle cx="16.6" cy="14.6" r="2.2" fill="#0f172a" stroke="#334155" strokeWidth="0.8" />
            <circle cx="16.6" cy="14.6" r="0.85" fill="#facc15" />
          </svg>
        </div>
      </div>
    </div>
  );
}
