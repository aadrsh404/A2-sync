import React, { useMemo } from 'react';

const STAR_COUNT = 28;

const NAV_SHOOTING = [
  { id: 1, top: '18%', left: '22%', duration: '8.5s', delay: '1.5s', length: '72px', tint: 'sky' },
  { id: 2, top: '52%', left: '62%', duration: '12.5s', delay: '6s', length: '82px', tint: 'rose' },
];

/**
 * Tiny twinkling stars + occasional shooting stars inside the dark navbar sky.
 * Strictly pointer-events: none and clipped inside its own layer so search dropdown never clips.
 */
export default function NavbarStars() {
  const stars = useMemo(
    () =>
      Array.from({ length: STAR_COUNT }).map((_, i) => {
        const left = ((i * 37.7 + 4.3) % 97).toFixed(2);
        const top = ((i * 23.1 + 8.5) % 86).toFixed(2);
        const size = i % 5 === 0 ? 2.8 : i % 3 === 0 ? 2.1 : 1.5;
        const duration = (2.4 + ((i * 0.9) % 3.4)).toFixed(2);
        const delay = ((i * 0.65) % 4).toFixed(2);
        const tint = i % 7 === 0 ? 'rose' : i % 4 === 0 ? 'sky' : 'white';
        return {
          id: i,
          className: `nav-star nav-star--${tint}`,
          style: {
            left: `${left}%`,
            top: `${top}%`,
            width: `${size}px`,
            height: `${size}px`,
            animationDuration: `${duration}s`,
            animationDelay: `${delay}s`,
          },
        };
      }),
    []
  );

  return (
    <div className="navbar-stars-layer" aria-hidden="true">
      {stars.map((s) => (
        <span key={s.id} className={s.className} style={s.style} />
      ))}
      {NAV_SHOOTING.map((st) => (
        <span
          key={`ns-${st.id}`}
          className={`nav-shooting-star nav-shooting-star--${st.tint}`}
          style={{
            top: st.top,
            left: st.left,
            '--nav-tail': st.length,
            animationDuration: st.duration,
            animationDelay: st.delay,
          }}
        />
      ))}
    </div>
  );
}
