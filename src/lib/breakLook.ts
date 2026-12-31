// What a break in the run order sends when it starts. A timed blackout break presses BLACKOUT again
// when it ends (App.jsx).

import type { KohadaMidiEngine } from './kohadaMidi';

export function sendBreakLook(
  engine: Pick<KohadaMidiEngine, 'triggerEvent'>,
  lightingMode: string | null | undefined,
  sendGoAfterTile: boolean
): void {
  if (lightingMode === 'release') {
    engine.triggerEvent({ type: 'release' });
  } else if (lightingMode === 'blackout') {
    engine.triggerEvent({ type: 'accent', accentIndex: 1 });
  } else if (lightingMode === 'ambient') {
    // As in the show bundle (SPEC.md, break lighting): no color, mute or speed of the last song stays on.
    engine.triggerEvent({ type: 'release' });
    engine.triggerEvent({ type: 'master', masterValue: 50 });
    engine.triggerEvent({ type: 'cue', page: 0, slot: 0, label: 'Break Ambient' }, { sendGoAfterTile });
  }
}
