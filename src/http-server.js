import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {
  DEFAULT_OVERLAY_THEME,
  OVERLAY_THEMES,
  ROLL_ANIMATIONS,
} from './config.js';

const MAX_BODY_BYTES = 64 * 1024;
const SSE_KEEPALIVE_MS = 25 * 1000;

const STATIC_ROUTES = {
  '/': { file: 'index.html', type: 'text/html; charset=utf-8' },
  '/index.html': { file: 'index.html', type: 'text/html; charset=utf-8' },
  '/overlay': { file: 'overlay.html', type: 'text/html; charset=utf-8' },
  '/overlay.html': { file: 'overlay.html', type: 'text/html; charset=utf-8' },
  '/themes': { file: 'themes.html', type: 'text/html; charset=utf-8' },
  '/themes.html': { file: 'themes.html', type: 'text/html; charset=utf-8' },
  '/panel.css': { file: 'panel.css', type: 'text/css; charset=utf-8' },
  '/panel.js': { file: 'panel.js', type: 'text/javascript; charset=utf-8' },
  '/overlay.css': { file: 'overlay.css', type: 'text/css; charset=utf-8' },
  '/overlay.js': { file: 'overlay.js', type: 'text/javascript; charset=utf-8' },
};

const DEMO_USERS = [
  { displayName: 'CyberFox_RU', color: '#9146ff', login: 'cyberfox_ru' },
  { displayName: 'KotoStreamer', color: '#00e58f', login: 'kotostreamer' },
  { displayName: 'NeonSamurai', color: '#ff6b6b', login: 'neonsamurai' },
  { displayName: 'PixelPanda', color: '#ffd166', login: 'pixelpanda' },
  { displayName: 'LunaWave', color: '#4cc9f0', login: 'lunawave' },
  { displayName: 'VortexGG', color: '#f72585', login: 'vortexgg' },
  { displayName: 'ChaiMaster', color: '#a3e635', login: 'chaimaster' },
  { displayName: 'ArcticWolf', color: '#38bdf8', login: 'arcticwolf' },
  { displayName: 'ShadowCat', color: '#c084fc', login: 'shadowcat' },
  { displayName: 'TurboSnail', color: '#fb923c', login: 'turbosnail' },
  { displayName: 'MashaPlays', color: '#f472b6', login: 'mashaplays' },
  { displayName: 'Dima_Twitch', color: '#22d3ee', login: 'dima_twitch' },
];

function resolveRollAnimation(requested, configAnim) {
  if (ROLL_ANIMATIONS.includes(requested)) return requested;
  if (requested === 'random') {
    return ROLL_ANIMATIONS[crypto.randomInt(0, ROLL_ANIMATIONS.length)];
  }
  if (configAnim === 'random') {
    return ROLL_ANIMATIONS[crypto.randomInt(0, ROLL_ANIMATIONS.length)];
  }
  return ROLL_ANIMATIONS.includes(configAnim) ? configAnim : 'drum';
}

function resolveOverlayTheme(requested, configTheme) {
  if (OVERLAY_THEMES.includes(requested)) return requested;
  if (OVERLAY_THEMES.includes(configTheme)) return configTheme;
  return DEFAULT_OVERLAY_THEME;
}

function buildOverlayTestPayload(config, requestedAnimation, requestedTheme) {
  const winningIndex = 24;
  const winner = DEMO_USERS[crypto.randomInt(0, DEMO_USERS.length)];
  const reelItems = [];
  for (let i = 0; i < 30; i += 1) {
    if (i === winningIndex) {
      reelItems.push(winner);
      continue;
    }
    let pick = DEMO_USERS[crypto.randomInt(0, DEMO_USERS.length)];
    if (i > 0 && pick.login === reelItems[i - 1].login) {
      pick = DEMO_USERS[(DEMO_USERS.indexOf(pick) + 1) % DEMO_USERS.length];
    }
    if (i === winningIndex + 1 && pick.login === winner.login) {
      pick = DEMO_USERS[(DEMO_USERS.indexOf(pick) + 1) % DEMO_USERS.length];
    }
    reelItems.push(pick);
  }

  return {
    testId: Date.now(),
    winner: {
      ...winner,
      userId: 'demo',
      badges: { broadcaster: false, moderator: false, vip: false, subscriber: true },
    },
    reelItems,
    winningIndex,
    rollAnimation: resolveRollAnimation(requestedAnimation, config.rollAnimation),
    overlayTheme: resolveOverlayTheme(requestedTheme, config.overlayTheme),
    idleBannerAlign: config.idleBannerAlign || 'left',
    overlayScale: config.overlayScale ?? 100,
    overlayTextScale: config.overlayTextScale ?? 100,
    rollDurationMs: config.rollDurationMs || 3500,
    responseTimeoutSec: config.responseTimeoutSec || 30,
    sampleReply: 'Я тут, спасибо! 🔥',
    serverNow: Date.now(),
  };
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let total = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(Object.assign(new Error('Слишком большой запрос'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve(JSON.parse(text));
      } catch {
        reject(Object.assign(new Error('Некорректный JSON'), { statusCode: 400 }));
      }
    });
    req.on('error', reject);
  });
}

export function createHttpServer({ configStore, engine, ircClient, publicDir }) {
  const sseClients = new Set();

  function getSnapshot() {
    return {
      config: configStore.getPublic(),
      irc: ircClient.getStatus(),
      giveaway: engine.getState(),
    };
  }

  function broadcastEvent(eventName, payload) {
    const chunk = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const res of sseClients) {
      try {
        res.write(chunk);
      } catch {
        sseClients.delete(res);
      }
    }
  }

  function broadcastState() {
    if (sseClients.size === 0) return;
    broadcastEvent('state', getSnapshot());
  }

  const keepaliveTimer = setInterval(() => {
    for (const res of sseClients) {
      try {
        res.write(': ping\n\n');
      } catch {
        sseClients.delete(res);
      }
    }
  }, SSE_KEEPALIVE_MS);
  keepaliveTimer.unref?.();

  const server = http.createServer(async (req, res) => {
    const method = req.method || 'GET';
    let pathname = '/';
    try {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      pathname = url.pathname;
    } catch {
      sendJson(res, 400, { ok: false, error: 'Некорректный URL' });
      return;
    }

    // Static assets
    if (method === 'GET' && Object.hasOwn(STATIC_ROUTES, pathname)) {
      const asset = STATIC_ROUTES[pathname];
      const filePath = path.join(publicDir, asset.file);
      try {
        const content = fs.readFileSync(filePath);
        res.writeHead(200, {
          'Content-Type': asset.type,
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        });
        res.end(content);
      } catch {
        sendJson(res, 404, { ok: false, error: 'Файл не найден' });
      }
      return;
    }

    // SSE stream
    if (method === 'GET' && pathname === '/api/events') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-store',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      res.write(`event: state\ndata: ${JSON.stringify(getSnapshot())}\n\n`);
      sseClients.add(res);
      req.on('close', () => {
        sseClients.delete(res);
      });
      return;
    }

    // REST API
    if (method === 'GET' && pathname === '/api/state') {
      sendJson(res, 200, getSnapshot());
      return;
    }

    if (method === 'POST' && pathname === '/api/config') {
      try {
        const body = await readJsonBody(req);
        configStore.update(body);
        const touchesIrc =
          body &&
          typeof body === 'object' &&
          ('channel' in body ||
            'botUsername' in body ||
            'oauthToken' in body ||
            'clearOAuthToken' in body);
        if (touchesIrc) {
          const fullCfg = configStore.get();
          ircClient.configure({
            channel: fullCfg.channel,
            botUsername: fullCfg.botUsername,
            oauthToken: fullCfg.oauthToken,
          });
        }
        broadcastState();
        sendJson(res, 200, { ok: true, state: getSnapshot() });
      } catch (err) {
        sendJson(res, err?.statusCode || 400, {
          ok: false,
          error: err?.message || 'Ошибка сохранения настроек',
        });
      }
      return;
    }

    if (method === 'POST' && pathname === '/api/giveaway/start') {
      engine.startCollecting();
      sendJson(res, 200, { ok: true, state: getSnapshot() });
      return;
    }

    if (method === 'POST' && pathname === '/api/giveaway/stop') {
      engine.stopCollecting();
      sendJson(res, 200, { ok: true, state: getSnapshot() });
      return;
    }

    if (method === 'POST' && pathname === '/api/giveaway/clear') {
      engine.clearParticipants();
      sendJson(res, 200, { ok: true, state: getSnapshot() });
      return;
    }

    if (method === 'DELETE' && pathname.startsWith('/api/giveaway/participants/')) {
      const rawKey = pathname.slice('/api/giveaway/participants/'.length);
      let key = rawKey;
      try {
        key = decodeURIComponent(rawKey);
      } catch {
        // Keep raw key if malformed percent encoding
      }
      const removed = engine.removeParticipant(key);
      sendJson(res, removed ? 200 : 404, {
        ok: removed,
        error: removed ? undefined : 'Участник не найден',
      });
      return;
    }

    if (method === 'POST' && pathname === '/api/giveaway/roll') {
      const result = engine.roll({ excludeCurrentWinner: false });
      sendJson(res, result.ok ? 200 : 400, { ...result, state: getSnapshot() });
      return;
    }

    if (method === 'POST' && pathname === '/api/giveaway/reroll') {
      const result = engine.roll({ excludeCurrentWinner: true });
      sendJson(res, result.ok ? 200 : 400, { ...result, state: getSnapshot() });
      return;
    }

    if (method === 'POST' && pathname === '/api/giveaway/hide') {
      engine.hideOverlay();
      sendJson(res, 200, { ok: true, state: getSnapshot() });
      return;
    }

    if (method === 'POST' && pathname === '/api/overlay/test') {
      const body = await readJsonBody(req).catch(() => ({}));
      const payload = buildOverlayTestPayload(
        configStore.get(),
        body?.animation,
        body?.theme,
      );
      broadcastEvent('overlay_test', payload);
      sendJson(res, 200, { ok: true, test: payload });
      return;
    }

    sendJson(res, 404, { ok: false, error: 'Не найдено' });
  });

  function start(port) {
    return new Promise((resolve, reject) => {
      const onError = (err) => {
        server.off('listening', onListening);
        reject(err);
      };
      const onListening = () => {
        server.off('error', onError);
        resolve(server.address());
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(port, '127.0.0.1');
    });
  }

  function close() {
    clearInterval(keepaliveTimer);
    for (const res of sseClients) {
      try {
        res.end();
      } catch {
        // Ignore already-closed connections.
      }
    }
    sseClients.clear();
    return new Promise((resolve) => {
      if (!server.listening) {
        resolve();
        return;
      }
      server.close(() => resolve());
    });
  }

  return {
    server,
    start,
    close,
    broadcastState,
    broadcastEvent,
  };
}
