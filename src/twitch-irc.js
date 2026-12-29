import { EventEmitter } from 'node:events';
import { normalizeChannel, normalizeOAuthToken } from './config.js';

const AUTH_ERROR_RE = /Login authentication failed|Improperly formatted auth/i;
const HEARTBEAT_INTERVAL_MS = 4 * 60 * 1000;
const HEARTBEAT_TIMEOUT_MS = 15 * 1000;
const MAX_BACKOFF_MS = 30 * 1000;
const MAX_CHAT_MESSAGE_LEN = 490;

export function unescapeTagValue(str) {
  if (typeof str !== 'string' || !str) return '';
  let out = '';
  for (let i = 0; i < str.length; i += 1) {
    const ch = str[i];
    if (ch === '\\' && i + 1 < str.length) {
      const next = str[i + 1];
      if (next === 's') out += ' ';
      else if (next === ':') out += ';';
      else if (next === '\\') out += '\\';
      else if (next === 'r') out += '\r';
      else if (next === 'n') out += '\n';
      else out += next;
      i += 1;
    } else {
      out += ch;
    }
  }
  return out;
}

export function extractBadges(badgesStr) {
  const badges = {
    broadcaster: false,
    moderator: false,
    vip: false,
    subscriber: false,
  };
  if (typeof badgesStr !== 'string' || !badgesStr) return badges;

  for (const part of badgesStr.split(',')) {
    const name = part.split('/')[0];
    if (name === 'broadcaster') badges.broadcaster = true;
    else if (name === 'moderator') badges.moderator = true;
    else if (name === 'vip') badges.vip = true;
    else if (name === 'subscriber' || name === 'founder') badges.subscriber = true;
  }
  return badges;
}

export function parseIrcLine(rawLine) {
  if (typeof rawLine !== 'string') return null;
  let rest = rawLine.replace(/[\r\n]+$/g, '');
  if (!rest) return null;

  const tags = {};
  if (rest.startsWith('@')) {
    const spaceIdx = rest.indexOf(' ');
    if (spaceIdx === -1) return null;
    const rawTags = rest.slice(1, spaceIdx);
    rest = rest.slice(spaceIdx + 1);
    for (const pair of rawTags.split(';')) {
      if (!pair) continue;
      const eqIdx = pair.indexOf('=');
      if (eqIdx === -1) {
        tags[pair] = '';
      } else {
        const key = pair.slice(0, eqIdx);
        const val = pair.slice(eqIdx + 1);
        tags[key] = unescapeTagValue(val);
      }
    }
  }

  let prefix = '';
  let nick = '';
  if (rest.startsWith(':')) {
    const spaceIdx = rest.indexOf(' ');
    if (spaceIdx === -1) return null;
    prefix = rest.slice(1, spaceIdx);
    rest = rest.slice(spaceIdx + 1);
    const bangIdx = prefix.indexOf('!');
    nick = bangIdx !== -1 ? prefix.slice(0, bangIdx) : prefix;
  }

  rest = rest.trimStart();
  const cmdSpaceIdx = rest.indexOf(' ');
  const command = cmdSpaceIdx === -1 ? rest : rest.slice(0, cmdSpaceIdx);
  let paramsPart = cmdSpaceIdx === -1 ? '' : rest.slice(cmdSpaceIdx + 1);

  const params = [];
  while (paramsPart.length > 0) {
    paramsPart = paramsPart.trimStart();
    if (!paramsPart) break;
    if (paramsPart.startsWith(':')) {
      params.push(paramsPart.slice(1));
      break;
    }
    const nextSpace = paramsPart.indexOf(' ');
    if (nextSpace === -1) {
      params.push(paramsPart);
      break;
    }
    params.push(paramsPart.slice(0, nextSpace));
    paramsPart = paramsPart.slice(nextSpace + 1);
  }

  const parsed = { tags, prefix, nick, command, params };

  if (command === 'PRIVMSG') {
    const login = (nick || '').toLowerCase();
    const displayName = tags['display-name'] || nick || login;
    parsed.chatMessage = {
      userId: tags['user-id'] || '',
      login,
      displayName,
      color: tags.color || '',
      badges: extractBadges(tags.badges || ''),
      text: params[1] || '',
      timestamp: Date.now(),
    };
  }

  return parsed;
}

export class TwitchIrcClient extends EventEmitter {
  constructor(options = {}) {
    super();
    this.WebSocketImpl = options.WebSocketImpl || globalThis.WebSocket;
    this.url = options.url || 'wss://irc-ws.chat.twitch.tv:443';

    this.channel = '';
    this.botUsername = '';
    this.oauthToken = '';
    this.authenticated = false;

    this.socket = null;
    this.status = 'idle';
    this.lastError = '';
    this.manualDisconnect = false;
    this.reconnectAttempts = 0;

    this.reconnectTimer = null;
    this.heartbeatTimer = null;
    this.heartbeatTimeout = null;
  }

  getStatus() {
    return {
      status: this.status,
      channel: this.channel,
      authenticated: this.authenticated,
      mode: this.authenticated ? 'read_write' : 'read_only',
      lastError: this.lastError,
    };
  }

  configure({ channel = '', botUsername = '', oauthToken = '' } = {}) {
    const nextChannel = normalizeChannel(channel);
    const nextBot = normalizeChannel(botUsername);
    const nextToken = normalizeOAuthToken(oauthToken);
    const nextAuth = Boolean(nextBot && nextToken);

    if (!nextChannel) {
      this.channel = '';
      this.botUsername = nextBot;
      this.oauthToken = nextToken;
      this.authenticated = nextAuth;
      this.disconnect();
      return;
    }

    const unchanged =
      nextChannel === this.channel &&
      nextBot === this.botUsername &&
      nextToken === this.oauthToken;

    if (
      unchanged &&
      this.socket &&
      (this.status === 'connected' || this.status === 'connecting')
    ) {
      return;
    }

    this.channel = nextChannel;
    this.botUsername = nextBot;
    this.oauthToken = nextToken;
    this.authenticated = nextAuth;
    this.manualDisconnect = false;
    this.reconnectAttempts = 0;
    this.lastError = '';

    this.#closeSocket();
    this.#clearTimers();
    this.#connect();
  }

  sendChatMessage(text) {
    if (!this.channel) {
      return { sent: false, reason: 'Канал не задан' };
    }
    if (!this.authenticated) {
      return { sent: false, reason: 'Не указан OAuth-токен или ник бота' };
    }
    if (this.status !== 'connected' || !this.socket) {
      return { sent: false, reason: 'Нет подключения к Twitch IRC' };
    }
    const safeText = String(text ?? '')
      .replace(/[\r\n]+/g, ' ')
      .trim()
      .slice(0, MAX_CHAT_MESSAGE_LEN);
    if (!safeText) {
      return { sent: false, reason: 'Пустое сообщение' };
    }

    this.#sendRaw(`PRIVMSG #${this.channel} :${safeText}`);
    return { sent: true, reason: '' };
  }

  disconnect() {
    this.manualDisconnect = true;
    this.#clearTimers();
    this.#closeSocket();
    this.#setStatus('idle', '');
  }

  #setStatus(status, lastError = this.lastError) {
    this.status = status;
    this.lastError = lastError;
    this.emit('status', this.getStatus());
  }

  #connect() {
    if (!this.channel || this.manualDisconnect) return;
    if (typeof this.WebSocketImpl !== 'function') {
      this.#setStatus('auth_error', 'WebSocket недоступен в текущей среде Node.js');
      return;
    }

    this.#setStatus(this.reconnectAttempts > 0 ? 'reconnecting' : 'connecting', '');

    let ws;
    try {
      ws = new this.WebSocketImpl(this.url);
    } catch (err) {
      this.lastError = err?.message || 'Не удалось создать WebSocket-соединение';
      this.#scheduleReconnect();
      return;
    }

    this.socket = ws;

    ws.addEventListener('open', () => {
      if (this.socket !== ws) return;
      this.#sendRaw('CAP REQ :twitch.tv/tags twitch.tv/commands');
      if (this.authenticated) {
        this.#sendRaw(`PASS oauth:${this.oauthToken}`);
        this.#sendRaw(`NICK ${this.botUsername}`);
      } else {
        const rand = 10000 + Math.floor(Math.random() * 89999);
        this.#sendRaw(`NICK justinfan${rand}`);
      }
      this.#sendRaw(`JOIN #${this.channel}`);
    });

    ws.addEventListener('message', (event) => {
      if (this.socket !== ws) return;
      const data = typeof event?.data === 'string' ? event.data : String(event?.data ?? '');
      const lines = data.split('\r\n');
      for (const line of lines) {
        if (!line) continue;
        this.#handleLine(line);
      }
    });

    ws.addEventListener('error', () => {
      if (this.socket !== ws) return;
      if (!this.lastError) {
        this.lastError = 'Ошибка соединения с Twitch IRC';
      }
    });

    ws.addEventListener('close', () => {
      if (this.socket !== ws) return;
      this.socket = null;
      this.#clearHeartbeat();
      if (this.manualDisconnect || this.status === 'auth_error') return;
      this.#scheduleReconnect();
    });
  }

  #handleLine(line) {
    const parsed = parseIrcLine(line);
    if (!parsed) return;

    if (parsed.command === 'PING') {
      const target = parsed.params[0] || 'tmi.twitch.tv';
      this.#sendRaw(`PONG :${target}`);
      return;
    }

    if (parsed.command === 'PONG') {
      if (this.heartbeatTimeout) {
        clearTimeout(this.heartbeatTimeout);
        this.heartbeatTimeout = null;
      }
      return;
    }

    if (parsed.command === '001' || parsed.command === 'JOIN') {
      this.reconnectAttempts = 0;
      this.#startHeartbeat();
      if (this.status !== 'connected') {
        this.#setStatus('connected', '');
      }
      return;
    }

    if (parsed.command === 'NOTICE') {
      const noticeText = parsed.params[1] || parsed.params[0] || '';
      if (AUTH_ERROR_RE.test(noticeText)) {
        this.manualDisconnect = true;
        this.#clearTimers();
        this.#setStatus('auth_error', 'Ошибка OAuth-токена или ника бота');
        this.#closeSocket();
      }
      return;
    }

    if (parsed.command === 'PRIVMSG' && parsed.chatMessage) {
      this.emit('message', parsed.chatMessage);
    }
  }

  #sendRaw(line) {
    if (!this.socket || typeof this.socket.send !== 'function') return;
    try {
      this.socket.send(line);
    } catch {
      // Close handler will trigger reconnect if needed.
    }
  }

  #startHeartbeat() {
    this.#clearHeartbeat();
    this.heartbeatTimer = setInterval(() => {
      if (!this.socket || this.status !== 'connected') return;
      this.#sendRaw('PING :tmi.twitch.tv');
      this.heartbeatTimeout = setTimeout(() => {
        if (this.socket) {
          this.#closeSocket();
          if (!this.manualDisconnect && this.status !== 'auth_error') {
            this.#scheduleReconnect();
          }
        }
      }, HEARTBEAT_TIMEOUT_MS);
      this.heartbeatTimeout.unref?.();
    }, HEARTBEAT_INTERVAL_MS);
    this.heartbeatTimer.unref?.();
  }

  #clearHeartbeat() {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.heartbeatTimeout) {
      clearTimeout(this.heartbeatTimeout);
      this.heartbeatTimeout = null;
    }
  }

  #scheduleReconnect() {
    if (this.manualDisconnect || !this.channel || this.status === 'auth_error') return;
    if (this.reconnectTimer) return;

    const delayMs = Math.min(MAX_BACKOFF_MS, 2000 * 2 ** this.reconnectAttempts);
    this.reconnectAttempts += 1;
    this.#setStatus('reconnecting', this.lastError || `Переподключение через ${Math.round(delayMs / 1000)} сек...`);

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.#connect();
    }, delayMs);
    this.reconnectTimer.unref?.();
  }

  #clearTimers() {
    this.#clearHeartbeat();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  #closeSocket() {
    const ws = this.socket;
    this.socket = null;
    if (ws && typeof ws.close === 'function') {
      try {
        ws.close();
      } catch {
        // Ignore close errors on torn-down sockets.
      }
    }
  }
}
