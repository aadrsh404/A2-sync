import React, { useMemo } from 'react';

const FLAKE_COUNT = 34;

const SHOOTING_STARS = [
  { id: 1, top: '8%', left: '12%', duration: '9.5s', delay: '1.2s', length: '115px', tint: 'sky' },
  { id: 2, top: '20%', left: '54%', duration: '13s', delay: '5.4s', length: '140px', tint: 'rose' },
  { id: 3, top: '5%', left: '78%', duration: '15.5s', delay: '9.8s', length: '95px', tint: 'white' },
  { id: 4, top: '34%', left: '30%', duration: '18s', delay: '13.5s', length: '125px', tint: 'sky' },
];

/**
 * Lightweight, romantic snowfall + occasional shooting stars overlay.
 * GPU-accelerated CSS animations with pointer-events: none for smooth iPhone performance.
 */
export default function Snowfall({ className = '' }) {
  const flakes = useMemo(
    () =>
      Array.from({ length: FLAKE_COUNT }).map((_, i) => {
        const size = 2.2 + ((i * 1.7) % 3.8);
        const left = ((i * 29.3 + 7) % 100).toFixed(2);
        const duration = (11 + ((i * 3.1) % 13)).toFixed(2);
        const delay = (-((i * 1.9) % 18)).toFixed(2);
        const drift = ((i % 2 === 0 ? 1 : -1) * (16 + ((i * 7) % 34))).toFixed(0);
        const opacity = (0.18 + ((i * 0.13) % 0.42)).toFixed(2);
        const blur = size > 4.6 ? '1px' : '0px';

        return {
          id: i,
          style: {
            left: `${left}%`,
            width: `${size.toFixed(1)}px`,
            height: `${size.toFixed(1)}px`,
            opacity,
            filter: blur !== '0px' ? `blur(${blur})` : undefined,
            '--snow-drift': `${drift}px`,
            animationDuration: `${duration}s`,
            animationDelay: `${delay}s`,
          },
        };
      }),
    []
  );

  return (
    <div className={`snowfall-layer ${className}`.trim()} aria-hidden="true">
      {SHOOTING_STARS.map((star) => (
        <span
          key={`star-${star.id}`}
          className={`shooting-star shooting-star--${star.tint}`}
          style={{
            top: star.top,
            left: star.left,
            '--tail-len': star.length,
            animationDuration: star.duration,
            animationDelay: star.delay,
          }}
        />
      ))}
      {flakes.map((flake) => (
        <span key={flake.id} className="snowflake" style={flake.style} />
      ))}
    </div>
  );
}
