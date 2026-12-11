import { useEffect, useRef, useState } from 'react';
import { REGISTRATION_MAX_SIDE, type RevisionTranslation } from '@/lib/affaires/revision-registration';

function registrationImage(source: HTMLCanvasElement) {
  const factor = Math.min(1, REGISTRATION_MAX_SIDE / Math.max(source.width, source.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(source.width * factor));
  canvas.height = Math.max(1, Math.round(source.height * factor));
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Lecture des pixels indisponible.');
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  return ctx.getImageData(0, 0, canvas.width, canvas.height);
}

type Search = { status: 'idle' | 'working' | 'unavailable' | 'confirmed' } | { status: 'proposed'; result: RevisionTranslation };

/** One worker per requested pair. Leaving that page or choosing manual landmarks cancels the computation. */
export function useRevisionRegistration(older: HTMLCanvasElement, newer: HTMLCanvasElement) {
  const [search, setSearch] = useState<Search>({ status: 'idle' });
  const pending = useRef<Worker | null>(null);
  useEffect(() => () => { pending.current?.terminate(); pending.current = null; }, []);
  function reset() {
    pending.current?.terminate(); pending.current = null;
    setSearch({ status: 'idle' });
  }
  function propose(sameFrame: boolean) {
    reset();
    if (!sameFrame || older.width !== newer.width || older.height !== newer.height) {
      setSearch({ status: 'unavailable' });
      return;
    }
    try {
      const worker = new Worker(new URL('../../lib/affaires/revision-registration.worker.ts', import.meta.url), { type: 'module' });
      pending.current = worker;
      const finish = (result: RevisionTranslation | null) => {
        if (pending.current !== worker) return;
        worker.terminate(); pending.current = null;
        setSearch(result ? { status: 'proposed', result } : { status: 'unavailable' });
      };
      worker.onmessage = ({ data }: MessageEvent<RevisionTranslation | null>) => finish(data);
      worker.onerror = () => finish(null);
      setSearch({ status: 'working' });
      const before = registrationImage(older), after = registrationImage(newer);
      worker.postMessage({ older: before, newer: after }, [before.data.buffer, after.data.buffer]);
    } catch { reset(); setSearch({ status: 'unavailable' }); }
  }
  return { search, reset, propose, confirm: () => setSearch({ status: 'confirmed' }) };
}
