import { useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { flushSync } from 'react-dom';
import type { ShowItem } from '../types/kohada';

const rowsOf = (list: HTMLElement) => Array.from(list.querySelectorAll<HTMLElement>('.show-item-card'));
const stopSettling = (row: HTMLElement) => {
  row.getAnimations().filter(a => a.id === 'run-order-settle').forEach(a => a.cancel());
};

// Animate from the current visual positions, including any unfinished neighbour slide.
function settle(rows: HTMLElement[], commit: () => void) {
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const before = rows.map(row => row.getBoundingClientRect().top);
  rows.forEach(stopSettling);
  commit();
  if (reduce) return;
  const offsets = rows.map((row, i) => before[i] - row.getBoundingClientRect().top);
  rows.forEach((row, i) => {
    if (Math.abs(offsets[i]) < 1) return;
    row.animate([{ transform: `translateY(${offsets[i]}px)` }, { transform: 'none' }],
      { id: 'run-order-settle', duration: 145, easing: 'ease-out' });
  });
}

export function useRunOrderSort(items: ShowItem[], reorder?: (from: number, to: number) => void) {
  const listRef = useRef<HTMLDivElement>(null);
  const cancel = useRef<(() => void) | null>(null);
  const didDrag = useRef(false);
  const [announcement, setAnnouncement] = useState('');

  // An undo or a different show can invalidate the measured positions mid-gesture.
  useLayoutEffect(() => () => cancel.current?.(), [items]);

  function onGripKeyDown(e: KeyboardEvent<HTMLButtonElement>, from: number) {
    if (!reorder || cancel.current || !listRef.current) return;
    const to = e.key === 'ArrowUp' ? from - 1 : e.key === 'ArrowDown' ? from + 1 : null;
    if (to === null) return;
    e.preventDefault();
    e.stopPropagation();
    if (to < 0 || to >= items.length) return;
    const grip = e.currentTarget;
    settle(rowsOf(listRef.current), () => {
      flushSync(() => reorder(from, to));
      grip.focus({ preventScroll: true });
      grip.closest('.show-item-card')?.scrollIntoView({ block: 'nearest' });
    });
    setAnnouncement(`${items[from].title} moved to ${to + 1} of ${items.length}`);
  }

  function onPointerDown(e: ReactPointerEvent<HTMLDivElement>, from: number) {
    const list = listRef.current;
    if (e.button !== 0 || !e.isPrimary || cancel.current) return;
    didDrag.current = false;
    if (!list || !reorder || items.length < 2) return;
    if ((e.target as Element).closest('.show-item-actions, input, select, textarea, button:not(.show-item-grip)')) return;

    const row: HTMLDivElement = e.currentTarget;
    const { pointerId, clientY: startY } = e;
    const controller = new AbortController();
    const { signal } = controller;
    const rows = rowsOf(list);
    const bounds = list.getBoundingClientRect();
    let initialScroll = list.scrollTop;
    let rects: DOMRect[];
    let pointerY = startY;
    let to = from;
    let frame = 0;
    let lastTime = 0;

    const position = () => {
      const origin = rects[from];
      const scrolled = list.scrollTop - initialScroll;
      const dy = pointerY - startY + scrolled;
      const min = Math.max(rects[0].top, bounds.top + scrolled);
      const max = Math.min(rects[rects.length - 1].bottom, bounds.bottom + scrolled) - origin.height;
      const top = Math.max(min, Math.min(origin.top + dy, max));
      row.style.transform = `translateY(${top - origin.top}px)`;

      // Compare against the original slots so a neighbour moving underneath the
      // pointer cannot flip the destination back and forth.
      const center = top + origin.height / 2;
      let next = from;
      while (next > 0 && center < rects[next].top) next--;
      while (next < rows.length - 1 && center > rects[next].bottom) next++;
      if (next === to) return;
      to = next;
      const gap = rects[1].top - rects[0].bottom;
      rows.forEach((other, i) => {
        if (i === from) return;
        const shift = i >= to && i < from ? 1 : i <= to && i > from ? -1 : 0;
        other.style.transform = shift ? `translateY(${shift * (origin.height + gap)}px)` : '';
      });
    };

    const scroll = (time: number) => {
      const edge = Math.min(48, bounds.height / 4);
      const speed = Math.min(1, Math.max(0, (pointerY - bounds.bottom + edge) / edge))
        - Math.min(1, Math.max(0, (bounds.top + edge - pointerY) / edge));
      const elapsed = Math.min(32, time - lastTime);
      lastTime = time;
      if (speed) list.scrollTop += speed * elapsed * 0.8;
      position();
      frame = speed ? requestAnimationFrame(scroll) : 0;
    };

    const finish = (drop: boolean) => {
      controller.abort();
      cancel.current = null;
      cancelAnimationFrame(frame);
      if (row.hasPointerCapture(pointerId)) row.releasePointerCapture(pointerId);
      if (!didDrag.current) return;
      settle(rows, () => {
        delete list.dataset.sorting;
        delete row.dataset.dragging;
        rows.forEach(other => { other.style.transform = ''; });
        if (drop && from !== to) flushSync(() => reorder(from, to));
      });
    };

    const abort = () => finish(false);
    cancel.current = abort;
    row.setPointerCapture(pointerId);
    row.addEventListener('pointermove', event => {
      if (event.pointerId !== pointerId) return;
      pointerY = event.clientY;
      if (didDrag.current) {
        if (!frame) frame = requestAnimationFrame(scroll);
        return;
      }
      if (Math.abs(pointerY - startY) < 5) return;
      didDrag.current = true;
      rows.forEach(stopSettling);
      rects = rows.map(other => other.getBoundingClientRect());
      initialScroll = list.scrollTop;
      list.dataset.sorting = '';
      row.dataset.dragging = '';
      list.addEventListener('scroll', position, { signal });
      lastTime = performance.now();
      position();
      frame = requestAnimationFrame(scroll);
    }, { signal });
    row.addEventListener('pointerup', event => {
      if (event.pointerId !== pointerId) return;
      if (didDrag.current) {
        pointerY = event.clientY;
        position();
      }
      finish(true);
    }, { signal });
    row.addEventListener('lostpointercapture', abort, { signal });
    row.addEventListener('pointercancel', abort, { signal });
    window.addEventListener('blur', abort, { signal });
    window.addEventListener('resize', abort, { signal });
    window.addEventListener('keydown', event => {
      if (event.key === 'Escape') {
        event.preventDefault();
        abort();
      }
    }, { signal });
  }

  return { listRef, onPointerDown, onGripKeyDown, didDrag, announcement };
}
