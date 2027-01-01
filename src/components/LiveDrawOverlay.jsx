import React, { useEffect, useRef, useState } from 'react';
import { Trash2, X } from 'lucide-react';

const DRAW_COLORS = [
  { id: 'rose', hex: '#fb7185', glow: 'rgba(251, 113, 133, 0.9)' },
  { id: 'sky', hex: '#38bdf8', glow: 'rgba(56, 189, 248, 0.9)' },
  { id: 'gold', hex: '#facc15', glow: 'rgba(250, 204, 21, 0.9)' },
  { id: 'mint', hex: '#34d399', glow: 'rgba(52, 211, 153, 0.9)' },
  { id: 'white', hex: '#f8fafc', glow: 'rgba(248, 250, 252, 0.85)' },
];

const HOLD_MS = 2300;
const FADE_MS = 1400;
const TOTAL_MS = HOLD_MS + FADE_MS;

export default function LiveDrawOverlay({
  socketRef,
  connected,
  roomId,
  adminUnlocked,
  drawMode,
  onCloseDraw,
}) {
  const canvasRef = useRef(null);
  const strokesRef = useRef([]); // [{ points: [{x,y,t}], color, glow, width, isRemote, sender }]
  const activeStrokeMapRef = useRef(new Map()); // strokeId -> stroke object
  const localDrawingRef = useRef(false);
  const localStrokeIdRef = useRef('');
  const lastEmitAtRef = useRef(0);
  const rafRef = useRef(null);
  const remoteCursorRef = useRef(null); // { x, y, color, name, expiresAt }
  const colorRef = useRef(DRAW_COLORS[0]);
  const [selectedColor, setSelectedColor] = useState(DRAW_COLORS[0]);

  colorRef.current = selectedColor;

  function getAdminToken() {
    try {
      return localStorage.getItem('a2sync_admin_token') || '';
    } catch {
      return '';
    }
  }

  function resizeCanvas() {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const targetW = Math.round(rect.width * dpr);
    const targetH = Math.round(rect.height * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
  }

  function startRenderLoop() {
    if (rafRef.current) return;
    const render = () => {
      const canvas = canvasRef.current;
      if (!canvas) {
        rafRef.current = null;
        return;
      }
      resizeCanvas();
      const ctx = canvas.getContext('2d');
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = canvas.width / dpr;
      const h = canvas.height / dpr;
      const now = performance.now();

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      // Prune fully faded points & draw live glowing FaceTime-style strokes
      const nextStrokes = [];
      for (const stroke of strokesRef.current) {
        const alive = stroke.points.filter((pt) => now - pt.t < TOTAL_MS);
        if (alive.length === 0) continue;
        stroke.points = alive;
        nextStrokes.push(stroke);

        ctx.save();
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';

        for (let i = 1; i < alive.length; i++) {
          const p0 = alive[i - 1];
          const p1 = alive[i];
          const age = now - p1.t;
          if (age >= TOTAL_MS) continue;
          const alpha = age <= HOLD_MS ? 1 : Math.max(0, 1 - (age - HOLD_MS) / FADE_MS);

          // Outer neon halo
          ctx.globalAlpha = alpha * 0.92;
          ctx.strokeStyle = stroke.color;
          ctx.shadowColor = stroke.glow || stroke.color;
          ctx.shadowBlur = 12;
          ctx.lineWidth = stroke.width || 4;
          ctx.beginPath();
          ctx.moveTo(p0.x * w, p0.y * h);
          ctx.lineTo(p1.x * w, p1.y * h);
          ctx.stroke();

          // Crisp bright inner core for Apple FaceTime laser feel
          ctx.shadowBlur = 0;
          ctx.globalAlpha = alpha * 0.72;
          ctx.strokeStyle = '#ffffff';
          ctx.lineWidth = Math.max(1.2, (stroke.width || 4) * 0.36);
          ctx.stroke();
        }

        // Handle single dot tap
        if (alive.length === 1) {
          const p = alive[0];
          const age = now - p.t;
          const alpha = age <= HOLD_MS ? 1 : Math.max(0, 1 - (age - HOLD_MS) / FADE_MS);
          ctx.globalAlpha = alpha;
          ctx.fillStyle = stroke.color;
          ctx.shadowColor = stroke.glow || stroke.color;
          ctx.shadowBlur = 12;
          ctx.beginPath();
          ctx.arc(p.x * w, p.y * h, (stroke.width || 4) * 0.65, 0, Math.PI * 2);
          ctx.fill();
        }

        ctx.restore();
      }
      strokesRef.current = nextStrokes;

      // Tiny glowing partner cursor dot while they draw
      const cur = remoteCursorRef.current;
      if (cur && now < cur.expiresAt) {
        const cx = cur.x * w;
        const cy = cur.y * h;
        ctx.save();
        ctx.fillStyle = cur.color;
        ctx.shadowColor = cur.color;
        ctx.shadowBlur = 14;
        ctx.beginPath();
        ctx.arc(cx, cy, 4.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.shadowBlur = 0;
        if (cur.name) {
          ctx.font = '600 10px system-ui, -apple-system, sans-serif';
          const labelW = ctx.measureText(cur.name).width + 10;
          const lx = Math.min(w - labelW - 4, cx + 8);
          const ly = Math.max(14, cy - 8);
          ctx.fillStyle = 'rgba(10, 14, 26, 0.8)';
          ctx.beginPath();
          ctx.roundRect?.(lx, ly - 10, labelW, 15, 7);
          ctx.fill();
          ctx.fillStyle = '#f8fafc';
          ctx.fillText(cur.name, lx + 5, ly + 1);
        }
        ctx.restore();
      } else {
        remoteCursorRef.current = null;
      }

      if (strokesRef.current.length > 0 || remoteCursorRef.current) {
        rafRef.current = requestAnimationFrame(render);
      } else {
        rafRef.current = null;
      }
    };
    rafRef.current = requestAnimationFrame(render);
  }

  // Receive partner live drawing strokes (even when our own drawMode toggle is OFF!)
  useEffect(() => {
    const socket = socketRef.current;
    if (!socket || !adminUnlocked) return;

    const onStroke = (payload = {}) => {
      const { strokeId, x, y, color, width, isStart, isEnd, sender } = payload;
      if (!strokeId || !Number.isFinite(x) || !Number.isFinite(y)) return;
      const now = performance.now();
      const matched = DRAW_COLORS.find((c) => c.hex === color) || DRAW_COLORS[0];

      let stroke = activeStrokeMapRef.current.get(strokeId);
      if (isStart || !stroke) {
        stroke = {
          points: [],
          color: matched.hex,
          glow: matched.glow,
          width: Math.min(8, Math.max(2, Number(width) || 4)),
          isRemote: true,
        };
        activeStrokeMapRef.current.set(strokeId, stroke);
        strokesRef.current.push(stroke);
      }

      stroke.points.push({ x, y, t: now });
      remoteCursorRef.current = {
        x,
        y,
        color: matched.hex,
        name: sender || '',
        expiresAt: now + (isEnd ? 500 : 1200),
      };

      if (isEnd) {
        activeStrokeMapRef.current.delete(strokeId);
      }
      startRenderLoop();
    };

    const onClear = () => {
      strokesRef.current = [];
      activeStrokeMapRef.current.clear();
      remoteCursorRef.current = null;
      startRenderLoop();
    };

    socket.on('draw:stroke', onStroke);
    socket.on('draw:clear', onClear);
    return () => {
      socket.off('draw:stroke', onStroke);
      socket.off('draw:clear', onClear);
    };
  }, [adminUnlocked, connected, socketRef]);

  useEffect(() => {
    return () => {
      if (rafRef.current) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, []);

  if (!adminUnlocked) return null;

  function getNormPoint(e) {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    return {
      x: Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width)),
      y: Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height)),
    };
  }

  function emitStroke(pt, { isStart = false, isEnd = false } = {}) {
    if (!socketRef.current || !roomId || !pt) return;
    socketRef.current.emit('draw:stroke', {
      roomId,
      adminToken: getAdminToken(),
      strokeId: localStrokeIdRef.current,
      x: Number(pt.x.toFixed(4)),
      y: Number(pt.y.toFixed(4)),
      color: colorRef.current.hex,
      width: 4,
      isStart,
      isEnd,
    });
  }

  function handlePointerDown(e) {
    if (!drawMode) return;
    if (e.button !== undefined && e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const pt = getNormPoint(e);
    if (!pt) return;

    try {
      e.currentTarget.setPointerCapture?.(e.pointerId);
    } catch {
      // Ignore
    }

    localDrawingRef.current = true;
    localStrokeIdRef.current = `s_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    const stroke = {
      points: [{ x: pt.x, y: pt.y, t: performance.now() }],
      color: colorRef.current.hex,
      glow: colorRef.current.glow,
      width: 4,
    };
    activeStrokeMapRef.current.set(localStrokeIdRef.current, stroke);
    strokesRef.current.push(stroke);
    startRenderLoop();
    emitStroke(pt, { isStart: true });
    lastEmitAtRef.current = performance.now();
  }

  function handlePointerMove(e) {
    if (!drawMode || !localDrawingRef.current) return;
    e.preventDefault();
    const pt = getNormPoint(e);
    if (!pt) return;
    const stroke = activeStrokeMapRef.current.get(localStrokeIdRef.current);
    const now = performance.now();
    if (stroke) {
      stroke.points.push({ x: pt.x, y: pt.y, t: now });
      startRenderLoop();
    }
    if (now - lastEmitAtRef.current >= 22) {
      lastEmitAtRef.current = now;
      emitStroke(pt);
    }
  }

  function handlePointerUp(e) {
    if (!localDrawingRef.current) return;
    const pt = getNormPoint(e);
    if (pt) emitStroke(pt, { isEnd: true });
    localDrawingRef.current = false;
    activeStrokeMapRef.current.delete(localStrokeIdRef.current);
    localStrokeIdRef.current = '';
  }

  function handleClear() {
    strokesRef.current = [];
    activeStrokeMapRef.current.clear();
    remoteCursorRef.current = null;
    startRenderLoop();
    if (socketRef.current && roomId) {
      socketRef.current.emit('draw:clear', {
        roomId,
        adminToken: getAdminToken(),
      });
    }
  }

  return (
    <div className={`live-draw-layer ${drawMode ? 'live-draw-layer--active' : ''}`}>
      <canvas
        ref={canvasRef}
        className="live-draw-canvas"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
      />

      {drawMode && (
        <div className="live-draw-toolbar" onPointerDown={(e) => e.stopPropagation()}>
          <div className="live-draw-colors">
            {DRAW_COLORS.map((c) => (
              <button
                key={c.id}
                type="button"
                className={`draw-swatch ${selectedColor.id === c.id ? 'draw-swatch--active' : ''}`}
                style={{ backgroundColor: c.hex, boxShadow: `0 0 8px ${c.glow}` }}
                onClick={() => setSelectedColor(c)}
                aria-label={`Select ${c.id} brush`}
              />
            ))}
          </div>
          <button
            type="button"
            className="draw-tool-btn"
            onClick={handleClear}
            title="Clear drawings"
            aria-label="Clear drawings"
          >
            <Trash2 size={13} />
          </button>
          <button
            type="button"
            className="draw-tool-btn draw-tool-btn--done"
            onClick={onCloseDraw}
            title="Done drawing"
            aria-label="Done drawing"
          >
            <X size={13} />
          </button>
        </div>
      )}
    </div>
  );
}
