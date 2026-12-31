import React from 'react';
import type { KohadaSprite } from '../types/kohada';

export interface CueDiagramProps {
  sprite?: KohadaSprite | null;
  width?: number;
  height?: number;
  colorTint?: string | null;
  masterPct?: number;
  blackout?: boolean;
  whiteHouse?: boolean;
  strobe?: boolean;
  className?: string;
  style?: React.CSSProperties;
}

/**
 * Renders the exact in-game Kohada LX CueDiagramAtlas sprite at any width/height,
 * with optional live stage modifiers (color tint, grand master brightness, blackout, white, strobe).
 */
const CueDiagram = React.memo(function CueDiagram({
  sprite,
  width = 132,
  height = 72,
  colorTint = null,
  masterPct = 100,
  blackout = false,
  whiteHouse = false,
  strobe = false,
  className = '',
  style = {},
}: CueDiagramProps) {
  if (!sprite || !sprite.guid) {
    return (
      <div
        className={`cue-diagram-empty ${className}`}
        style={{
          width,
          height,
          background: '#07090d',
          borderRadius: 4,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          color: '#334155',
          fontSize: 10,
          ...style,
        }}
      >
        NO PREVIEW
      </div>
    );
  }

  const scaleX = width / sprite.width;
  const scaleY = height / sprite.height;
  const bgW = sprite.atlasW * scaleX;
  const bgH = sprite.atlasH * scaleY;
  const posX = -sprite.x * scaleX;
  const posY = -sprite.yTop * scaleY;

  const brightness = blackout ? 0.04 : Math.max(0.05, (masterPct ?? 100) / 100);

  return (
    <div
      className={`cue-diagram-wrap ${strobe ? 'strobe-flash' : ''} ${className}`}
      style={{
        width,
        height,
        position: 'relative',
        overflow: 'hidden',
        borderRadius: 4,
        backgroundColor: '#050609',
        flexShrink: 0,
        ...style,
      }}
    >
      <div
        style={{
          width: '100%',
          height: '100%',
          backgroundImage: `url("kohada-atlas://${sprite.guid}.png?v=${sprite.v || 0}")`,
          backgroundRepeat: 'no-repeat',
          backgroundSize: `${bgW}px ${bgH}px`,
          backgroundPosition: `${posX}px ${posY}px`,
          filter: `brightness(${brightness})`,
          transition: 'filter 0.08s linear',
        }}
      />
      {colorTint && !blackout && (
        <div
          style={{
            position: 'absolute',
            inset: 0,
            backgroundColor: colorTint,
            mixBlendMode: 'color',
            opacity: 0.78,
            pointerEvents: 'none',
          }}
        />
      )}
      {whiteHouse && !blackout && (
        <div
          style={{
            position: 'absolute',
            inset: 0,
            background: 'radial-gradient(circle at 50% 45%, rgba(255,248,230,0.65), rgba(255,240,210,0.2))',
            mixBlendMode: 'screen',
            pointerEvents: 'none',
          }}
        />
      )}
      {blackout && (
        <div
          style={{
            position: 'absolute',
            inset: 0,
            background: 'rgba(0,0,0,0.72)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            color: '#f43f5e',
            fontWeight: 800,
            fontSize: 11,
            letterSpacing: 1.5,
            pointerEvents: 'none',
          }}
        >
          BLACKOUT
        </div>
      )}
    </div>
  );
});

export default CueDiagram;
