/// <reference types="vite/client" />

import type { KohadaAPI } from './kohada';

declare global {
  interface Window {
    kohadaAPI?: KohadaAPI;
    webkitAudioContext?: typeof AudioContext;
  }
}

export {};
