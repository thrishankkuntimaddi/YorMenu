import { useEffect, useRef, useState } from 'react';
import { api } from './api';

/*
 * Food photos. Each one is fetched the first time it is about to be seen and then kept on the
 * device, so opening the menu again costs nothing and works on a slow connection. `v` changes
 * when the owner changes the photo.
 */
const memory = new Map<string, Promise<string | null>>();
const CACHE = 'yormenu-photos';

async function load(rid: number, id: number, v: number): Promise<string | null> {
  const url = `/_photo/${rid}/${id}`;
  const store = typeof caches === 'undefined' ? null : await caches.open(CACHE).catch(() => null);
  const kept = await store?.match(url).then((r) => r?.json()).catch(() => null);
  if (kept?.v === v) return kept.data;
  const img = await api.get<{ v: number; data: string }>(`/public/images/${rid}/${id}`);
  // `v` here is the one asked for: if the photo was changed a moment ago, the next load fetches it again.
  await store?.put(url, new Response(JSON.stringify({ v: img.v, data: img.data }))).catch(() => {});
  return img.data;
}

export function photo(rid: number, id: number, v: number): Promise<string | null> {
  const key = `${rid}/${id}/${v}`;
  if (!memory.has(key)) memory.set(key, load(rid, id, v).catch(() => { memory.delete(key); return null; }));
  return memory.get(key)!;
}

/** The photo of an item once its box is near the screen. Put `ref` on the box. */
export function usePhoto(rid: number | undefined, id: number | undefined, v: number | null | undefined) {
  const ref = useRef<HTMLDivElement>(null);
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    setSrc(null);
    if (!rid || !id || !v || !ref.current) return;
    let alive = true;
    const go = () => { void photo(rid, id, v).then((s) => { if (alive) setSrc(s); }); };
    if (typeof IntersectionObserver === 'undefined') { go(); return () => { alive = false; }; }
    const io = new IntersectionObserver((e) => { if (e.some((x) => x.isIntersecting)) { io.disconnect(); go(); } }, { rootMargin: '300px' });
    io.observe(ref.current);
    return () => { alive = false; io.disconnect(); };
  }, [rid, id, v]);
  return { ref, src };
}

/** A photo from the camera or gallery, cut to the shape of the menu buttons and made small (about 30–60 KB). */
export async function shrinkPhoto(file: File): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => { const i = new Image(); i.onload = () => resolve(i); i.onerror = () => reject(new Error('Could not read that photo. Choose a JPG or PNG.')); i.src = url; });
    const ratio = 4 / 3;
    const w = Math.min(img.width, img.height * ratio), h = w / ratio;
    for (const [width, quality] of [[560, 0.78], [480, 0.7], [400, 0.6], [320, 0.5]] as const) {
      const c = document.createElement('canvas');
      c.width = width; c.height = Math.round(width / ratio);
      const g = c.getContext('2d')!;
      g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
      g.drawImage(img, (img.width - w) / 2, (img.height - h) / 2, w, h, 0, 0, c.width, c.height);
      const data = c.toDataURL('image/jpeg', quality);
      if (data.length < 110_000) return data;
    }
    throw new Error('That photo is too detailed to store. Try another one.');
  } finally { URL.revokeObjectURL(url); }
}
