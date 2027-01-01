import type { Server } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';

import { getJobSummaryHandler } from '@/app/server/oRPC/procedures/admin/jobProcedures';
import { ensureAdminSession } from '@/app/server/oRPC/procedures/shared/adminGuard';
import { getTournamentProgressHandler } from '@/app/server/oRPC/procedures/tournaments/progressProcedure';
import { auth } from '@/lib/auth/auth';
import { db } from '@/lib/db';
import { CLIENT_IP_HEADERS, resolveClientIp } from '@/lib/rpc/client-ip';
import { checkRateLimit } from '@/lib/rpc/rate-limit';
import { logger } from '@/lib/logger';

const ADMIN_PATH = '/live/jobs';
const TOURNAMENT_PATH = /^\/live\/tournaments\/([1-9]\d{0,9})$/;
const MAX_CHANNELS = 64;
const MAX_CONNECTIONS = 512;

async function adminSession(headers: Headers) {
  const session = await auth.api.getSession({ headers });
  ensureAdminSession(session);
  return session;
}

/** One shared snapshot per subscribed topic per second, regardless of viewer count.
 * Sampling also catches delayed jobs becoming due without a database write. */
export function attachJobFeed(server: Server) {
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 256 });
  type Viewer = {
    headers: Headers;
    session: Awaited<ReturnType<typeof adminSession>>;
    checked: number;
  };
  type Topic = {
    viewers: Map<WebSocket, Viewer>;
    id: number | null;
  };
  const topics = new Map<string, Topic>();

  async function publish(path: string, topic: Topic) {
    const { viewers, id } = topic;
    try {
      if (id === null) {
        await Promise.all(
          Array.from(viewers, async ([socket, viewer]) => {
            if (Date.now() - viewer.checked < 30_000) return;
            try {
              viewer.session = await adminSession(viewer.headers);
              viewer.checked = Date.now();
            } catch {
              viewers.delete(socket);
              socket.close(1008);
            }
          })
        );
      }
      const first = viewers.values().next().value;
      if (!first) {
        if (topics.get(path) === topic) topics.delete(path);
        return;
      }
      // Public progress never receives an admin session or its error details.
      const snapshot =
        id === null
          ? await getJobSummaryHandler({
              context: { db, session: first.session },
            })
          : await getTournamentProgressHandler({
              context: { db },
              input: { id },
            });
      const message = JSON.stringify(snapshot);
      for (const socket of viewers.keys()) {
        if (socket.bufferedAmount > 256 * 1024) socket.terminate();
        else if (socket.readyState === WebSocket.OPEN) socket.send(message);
      }
      if (!Array.isArray(snapshot) && !snapshot.inFlight) {
        if (topics.get(path) === topic) topics.delete(path);
        for (const socket of viewers.keys()) socket.close(1000);
        return;
      }
    } catch (error) {
      logger.error('Job feed could not load', { error });
      if (topics.get(path) === topic) topics.delete(path);
      for (const socket of viewers.keys()) socket.close(1011);
      return;
    }
    setTimeout(() => {
      if (topics.get(path) === topic) void publish(path, topic);
    }, 1000);
  }

  server.on('upgrade', async (request, socket, head) => {
    const path = request.url ?? '';
    if (!path.startsWith('/live/')) return; // Next handles development upgrades.
    const match = TOURNAMENT_PATH.exec(path);
    const id = match ? Number(match[1]) : null;
    const { origin, host, cookie } = request.headers;
    if (
      (path !== ADMIN_PATH && (!id || id > 2147483647)) ||
      !host ||
      !origin ||
      (origin !== 'https://' + host && origin !== 'http://' + host) ||
      sockets.clients.size >= MAX_CONNECTIONS ||
      (id !== null && topics.size >= MAX_CHANNELS && !topics.has(path))
    ) {
      socket.destroy();
      return;
    }
    const headers = new Headers({ cookie: cookie ?? '' });
    for (const name of CLIENT_IP_HEADERS) {
      const value = request.headers[name];
      if (typeof value === 'string') headers.set(name, value);
    }
    const ip = resolveClientIp(headers) ?? request.socket.remoteAddress;
    if (
      !checkRateLimit('general', ip ? 'ip:' + ip : null, {
        caller: 'browser',
        path: '/live',
      }).allowed
    ) {
      socket.destroy();
      return;
    }
    socket.on('error', () => socket.destroy());
    try {
      const session = id === null ? await adminSession(headers) : null;
      if (socket.destroyed) return;
      sockets.handleUpgrade(request, socket, head, (ws) => {
        const previous = topics.get(path);
        const topic: Topic = previous ?? { id, viewers: new Map() };
        topic.viewers.set(ws, { session, headers, checked: Date.now() });
        ws.on('error', () => ws.terminate());
        ws.on('message', () => ws.close(1008));
        ws.on('close', () => {
          topic.viewers.delete(ws);
          if (!topic.viewers.size && topics.get(path) === topic)
            topics.delete(path);
        });
        if (!previous) {
          topics.set(path, topic);
          void publish(path, topic);
        }
      });
    } catch {
      socket.destroy();
    }
  });
}
