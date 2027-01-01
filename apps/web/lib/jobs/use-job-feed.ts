'use client';

import { useEffect, useEffectEvent, useState } from 'react';
import type { z } from 'zod';

/** Snapshot on every connection, so reconnects need no cursor or replay. */
export function useJobFeed<T>(
  path: string | null,
  schema: z.ZodType<T>,
  onSnapshot: (value: T) => void
) {
  const [status, setStatus] = useState<'Connecting' | 'Live' | 'Reconnecting'>(
    'Connecting'
  );
  const receive = useEffectEvent((message: string) => {
    const value = schema.parse(JSON.parse(message));
    onSnapshot(value);
  });

  useEffect(() => {
    if (!path) return;
    const url = new URL(path, window.location.origin);
    url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    let active = true;
    let delay = 1000;
    let socket: WebSocket;
    let timer: number;
    const reconnect = () => {
      if (!active) return;
      window.clearTimeout(timer);
      setStatus('Reconnecting');
      timer = window.setTimeout(connect, delay);
      delay = Math.min(delay * 2, 15000);
    };
    function connect() {
      try {
        socket = new WebSocket(url);
      } catch {
        reconnect();
        return;
      }
      // A dead proxy may not send a close frame.
      const watchdog = () => {
        window.clearTimeout(timer);
        timer = window.setTimeout(() => socket.close(), 8000);
      };
      watchdog();
      socket.onmessage = (event) => {
        if (!active) return;
        try {
          receive(event.data);
          delay = 1000;
          setStatus('Live');
          watchdog();
        } catch {
          socket.close();
        }
      };
      socket.onclose = reconnect;
    }
    connect();
    return () => {
      active = false;
      window.clearTimeout(timer);
      socket?.close();
    };
  }, [path]);
  return status;
}
