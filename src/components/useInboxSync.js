import { useCallback, useEffect, useRef, useState } from 'react';
import { errorText, getChatHistory, getConversations, markChatRead, socket } from '../services/whatsapp';

const inboxEvents = ['new_message', 'message_status', 'message_deleted', 'conversation_read', 'conversation_updated', 'contact_updated'];
const messageEvents = ['new_message', 'message_status', 'message_deleted'];
const isVisible = () => document.visibilityState === 'visible';

function useRefresh(run, events, interval) {
  const schedule = useRef(() => {});
  useEffect(() => {
    let running = false;
    let pending = false;
    let timer;
    const controller = new AbortController();

    async function refresh() {
      if (controller.signal.aborted) return;
      if (running) {
        pending = true;
        return;
      }
      running = true;
      try {
        await run(controller.signal);
      } finally {
        running = false;
        if (pending) {
          pending = false;
          request();
        }
      }
    }

    function request() {
      clearTimeout(timer);
      timer = setTimeout(refresh, 100);
    }

    schedule.current = request;
    const onVisible = () => { if (isVisible()) request(); };
    request();
    const tick = setInterval(onVisible, interval);
    for (const event of events) socket.on(event, request);
    socket.on('connect', request);
    window.addEventListener('online', request);
    window.addEventListener('whatsapp_refresh', request);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      controller.abort();
      clearInterval(tick);
      clearTimeout(timer);
      for (const event of events) socket.off(event, request);
      socket.off('connect', request);
      window.removeEventListener('online', request);
      window.removeEventListener('whatsapp_refresh', request);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [run, events, interval]);

  return useCallback(() => schedule.current(), []);
}

export function useInbox() {
  const [state, setState] = useState({ rows: [], loading: true, error: '' });
  const refresh = useRefresh(useCallback(async signal => {
    try {
      const rows = await getConversations(signal);
      if (!signal.aborted) setState({ rows, loading: false, error: '', syncedAt: new Date() });
    } catch (error) {
      if (!signal.aborted) setState(previous => ({ ...previous, loading: false, error: errorText(error, 'Inbox sync failed.') }));
    }
  }, []), inboxEvents, 10000);
  return { ...state, refresh };
}

export function useConversation(phone, onRead) {
  const [state, setState] = useState({ messages: [], hasMore: false, loading: true, error: '' });
  const loadedPages = useRef(1);
  const oldest = useRef(null);
  const lastRead = useRef('');

  const refresh = useRefresh(useCallback(async signal => {
    try {
      const pages = [];
      let cursor;
      let page;
      do {
        page = await getChatHistory(phone, cursor, signal);
        pages.unshift(page.messages);
        cursor = page.messages[0]?._id;
      } while (page.hasMore && cursor && (
        pages.length < loadedPages.current ||
        (oldest.current && (
          page.messages[0].timestamp > oldest.current.timestamp ||
          (page.messages[0].timestamp === oldest.current.timestamp && cursor > oldest.current._id)
        ))
      ));
      if (signal.aborted) return;
      const messages = [...new Map(pages.flat().map(message => [message._id, message])).values()];
      oldest.current = messages[0];
      setState({ messages, hasMore: page.hasMore, loading: false, error: '', syncedAt: Date.now() });
      const unread = messages.filter(message => message.direction === 'incoming' && message.status !== 'read');
      const key = unread.map(message => message._id).join(',');
      if (key && key !== lastRead.current && isVisible()) {
        await markChatRead(phone, messages.at(-1)._id, signal);
        if (signal.aborted) return;
        lastRead.current = key;
        onRead();
      }
    } catch (error) {
      if (!signal.aborted) setState(previous => ({ ...previous, loading: false, error: errorText(error, 'Conversation sync failed.') }));
    }
  }, [phone, onRead]), messageEvents, 10000);

  function loadOlder() {
    if (!state.hasMore || state.loading) return;
    loadedPages.current = Math.ceil(state.messages.length / 45) + 1;
    setState(previous => ({ ...previous, loading: true }));
    refresh();
  }

  return { ...state, refresh, loadOlder };
}
