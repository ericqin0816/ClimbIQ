import { useEffect, useRef } from "react";

export const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * A canvas that repaints while it is on screen. `paint` gets the seconds since
 * the last frame and returns false once nothing is moving.
 */
export function useWallCanvas(paint: (ctx: CanvasRenderingContext2D, width: number, height: number, elapsed: number) => boolean) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const latest = useRef(paint);
  const wake = useRef<() => void>(() => undefined);
  useEffect(() => { latest.current = paint; wake.current(); });
  useEffect(() => {
    const element = canvas.current, ctx = element?.getContext("2d");
    if (!element || !ctx) return;
    let frame = 0, before = 0, visible = true, moving = true;
    const tick = (now: number) => {
      frame = 0;
      const width = element.clientWidth, height = element.clientHeight, ratio = Math.min(2, devicePixelRatio || 1);
      if (width && height) {
        if (element.width !== Math.round(width * ratio) || element.height !== Math.round(height * ratio)) { element.width = Math.round(width * ratio); element.height = Math.round(height * ratio); }
        ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
        moving = latest.current(ctx, width, height, before ? Math.min(.1, (now - before) / 1000) : 0);
      }
      before = moving ? now : 0;
      if (moving) ask();
    };
    const ask = () => { if (!frame && visible) frame = requestAnimationFrame(tick); };
    wake.current = ask;
    const resize = new ResizeObserver(ask);
    const onScreen = new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; before = 0; ask(); });
    resize.observe(element); onScreen.observe(element);
    void document.fonts?.ready.then(ask);
    ask();
    return () => { cancelAnimationFrame(frame); resize.disconnect(); onScreen.disconnect(); wake.current = () => undefined; };
  }, []);
  return canvas;
}
