import { useEffect, useRef, useState } from 'react';
import { errorText, getTemplatePage, socket } from '../services/whatsapp';

export function useTemplates(enabled) {
  const [catalog, setCatalog] = useState({ items: [], loading: true, error: '' });
  const request = useRef(() => {});
  useEffect(() => {
    if (!enabled) return;
    let controller;
    async function sync() {
      controller?.abort();
      const current = new AbortController();
      controller = current;
      setCatalog(previous => ({ ...previous, loading: true, error: '' }));
      try {
        const items = [];
        const cursors = new Set();
        let after;
        do {
          const page = await getTemplatePage(after, current.signal);
          items.push(...page.templates);
          after = page.next;
          if (after && cursors.has(after)) throw new Error('Repeated template cursor');
          if (after) cursors.add(after);
        } while (after);
        const unique = new Map(items.map(item => [`${item.name}:${item.language}`, item]));
        if (!current.signal.aborted) setCatalog({ items: [...unique.values()], loading: false, error: '', syncedAt: new Date() });
      } catch (error) {
        if (!current.signal.aborted) setCatalog(previous => ({
          ...previous, loading: false, error: errorText(error, 'Unable to sync templates from Meta.')
        }));
      }
    }
    request.current = sync;
    const initial = setTimeout(sync, 0);
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') sync();
    }, 60000);
    socket.on('templates_updated', sync);
    socket.on('connect', sync);
    return () => {
      clearTimeout(initial);
      clearInterval(timer);
      controller?.abort();
      socket.off('templates_updated', sync);
      socket.off('connect', sync);
    };
  }, [enabled]);

  return { ...catalog, sync: () => request.current() };
}
