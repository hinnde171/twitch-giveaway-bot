import fs from 'node:fs';
import path from 'node:path';

export const DEFAULT_IGNORED_USERS = [
  'nightbot',
  'streamelements',
  'moobot',
  'fossabot',
  'wizebot',
  'streamlabs',
  'soundalerts',
  'commanderroot',
  'sery_bot',
  'botrixoficial',
  'kofistreambot',
  'pretzelrocks',
  'anotherttvviewer',
  'electricallongboard',
];

export const ROLL_ANIMATIONS = [
  'drum',
  'case_strip',
  'split_flap',
  'spotlight_grid',
  'cyber_decrypt',
  'tactical_lock',
];

export const VALID_ROLL_ANIMATIONS = [...ROLL_ANIMATIONS, 'random'];

export const OVERLAY_THEMES = [
  'obs_glass',
  'twitch_neon',
  'esports_carbon',
  'studio_light',
  'retro_arcade',
  'sakura_pink',
  'dynamic_pill',
  'golden_ticket',
  'broadcast_ribbon',
  'clean_minimal',
];

export const DEFAULT_OVERLAY_THEME = 'obs_glass';

export const DEFAULT_CONFIG = {
  port: 3737,
  channel: '',
  keyword: '!участвую',
  matchMode: 'exact',
  responseTimeoutSec: 30,
  resultDisplaySec: 30,
  autoStartCollecting: true,
  rollDurationMs: 3500,
  rollAnimation: 'drum',
  overlayTheme: DEFAULT_OVERLAY_THEME,
  overlayScale: 100,
  overlayTextScale: 100,
  announceInChat: true,
  announceTemplate:
    '🎉 Победитель розыгрыша: @{winner}! Напиши любое сообщение в чат в течение {seconds} сек., чтобы подтвердить участие!',
  botUsername: '',
  oauthToken: '',
  ignoredUsers: [...DEFAULT_IGNORED_USERS],
  idleBannerEnabled: true,
  idleBannerText: 'РОЗЫГРЫШ\nПИШИ {keyword}\nУЧАСТНИКОВ: {count}',
  idleBannerIntervalSec: 30,
  idleBannerLastDurationSec: 6,
  idleBannerShowLast: true,
  idleBannerAlign: 'left',
};

export function normalizeChannel(raw) {
  if (typeof raw !== 'string') return '';
  let value = raw.trim().toLowerCase();
  if (!value) return '';
  value = value.replace(/^https?:\/\/(www\.|m\.)?twitch\.tv\//i, '');
  value = value.replace(/^[#@]+/, '');
  value = value.split(/[?#]/)[0];
  value = value.replace(/\/+$/g, '');
  value = value.split('/')[0] || '';
  return value.replace(/[^a-z0-9_]/g, '');
}

export function normalizeOAuthToken(raw) {
  if (typeof raw !== 'string') return '';
  return raw.trim().replace(/^oauth:/i, '').trim();
}

export function normalizeIgnoredUsers(input) {
  const parts = Array.isArray(input)
    ? input
    : typeof input === 'string'
      ? input.split(/[\s,;]+/)
      : [];

  const seen = new Set();
  const result = [];
  for (const part of parts) {
    if (typeof part !== 'string') continue;
    const login = part.trim().replace(/^@+/, '').toLowerCase();
    if (!login || seen.has(login)) continue;
    seen.add(login);
    result.push(login);
  }
  return result;
}

function clampInt(value, fallback, min, max) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, Math.round(num)));
}

function sanitizeConfig(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  return {
    port: clampInt(src.port, DEFAULT_CONFIG.port, 1024, 65535),
    channel: normalizeChannel(src.channel ?? DEFAULT_CONFIG.channel),
    keyword:
      typeof src.keyword === 'string' ? src.keyword.trim() : DEFAULT_CONFIG.keyword,
    matchMode: src.matchMode === 'contains' ? 'contains' : 'exact',
    responseTimeoutSec: clampInt(
      src.responseTimeoutSec,
      DEFAULT_CONFIG.responseTimeoutSec,
      5,
      300,
    ),
    resultDisplaySec: clampInt(
      src.resultDisplaySec,
      DEFAULT_CONFIG.resultDisplaySec,
      5,
      300,
    ),
    autoStartCollecting:
      typeof src.autoStartCollecting === 'boolean'
        ? src.autoStartCollecting
        : DEFAULT_CONFIG.autoStartCollecting,
    rollDurationMs: clampInt(
      src.rollDurationMs,
      DEFAULT_CONFIG.rollDurationMs,
      1000,
      120000,
    ),
    rollAnimation: VALID_ROLL_ANIMATIONS.includes(src.rollAnimation)
      ? src.rollAnimation
      : DEFAULT_CONFIG.rollAnimation,
    overlayTheme: OVERLAY_THEMES.includes(src.overlayTheme)
      ? src.overlayTheme
      : DEFAULT_CONFIG.overlayTheme,
    overlayScale: clampInt(
      src.overlayScale,
      DEFAULT_CONFIG.overlayScale,
      40,
      250,
    ),
    overlayTextScale: clampInt(
      src.overlayTextScale,
      DEFAULT_CONFIG.overlayTextScale,
      50,
      200,
    ),
    announceInChat:
      typeof src.announceInChat === 'boolean'
        ? src.announceInChat
        : DEFAULT_CONFIG.announceInChat,
    announceTemplate:
      typeof src.announceTemplate === 'string' && src.announceTemplate.trim()
        ? src.announceTemplate.trim()
        : DEFAULT_CONFIG.announceTemplate,
    botUsername: normalizeChannel(src.botUsername ?? DEFAULT_CONFIG.botUsername),
    oauthToken: normalizeOAuthToken(src.oauthToken ?? DEFAULT_CONFIG.oauthToken),
    ignoredUsers: Array.isArray(src.ignoredUsers) || typeof src.ignoredUsers === 'string'
      ? normalizeIgnoredUsers(src.ignoredUsers)
      : [...DEFAULT_IGNORED_USERS],
    idleBannerEnabled:
      typeof src.idleBannerEnabled === 'boolean'
        ? src.idleBannerEnabled
        : DEFAULT_CONFIG.idleBannerEnabled,
    idleBannerText:
      typeof src.idleBannerText === 'string'
        ? src.idleBannerText.replace(/\r\n/g, '\n').slice(0, 2000)
        : DEFAULT_CONFIG.idleBannerText,
    idleBannerIntervalSec: clampInt(
      src.idleBannerIntervalSec,
      DEFAULT_CONFIG.idleBannerIntervalSec,
      3,
      300,
    ),
    idleBannerLastDurationSec: clampInt(
      src.idleBannerLastDurationSec,
      DEFAULT_CONFIG.idleBannerLastDurationSec,
      2,
      60,
    ),
    idleBannerShowLast:
      typeof src.idleBannerShowLast === 'boolean'
        ? src.idleBannerShowLast
        : DEFAULT_CONFIG.idleBannerShowLast,
    idleBannerAlign: ['left', 'center', 'right'].includes(src.idleBannerAlign)
      ? src.idleBannerAlign
      : DEFAULT_CONFIG.idleBannerAlign,
  };
}

export class ConfigStore {
  constructor(filePath) {
    this.filePath = path.resolve(filePath);
    this.config = sanitizeConfig(DEFAULT_CONFIG);
  }

  load() {
    try {
      if (fs.existsSync(this.filePath)) {
        const text = fs.readFileSync(this.filePath, 'utf8');
        const parsed = JSON.parse(text);
        this.config = sanitizeConfig({ ...DEFAULT_CONFIG, ...parsed });
      } else {
        this.config = sanitizeConfig(DEFAULT_CONFIG);
        this.#saveAtomic();
      }
    } catch {
      this.config = sanitizeConfig(DEFAULT_CONFIG);
    }
    return this.get();
  }

  get() {
    return {
      ...this.config,
      ignoredUsers: [...this.config.ignoredUsers],
    };
  }

  getPublic() {
    const { oauthToken, ...rest } = this.config;
    return {
      ...rest,
      ignoredUsers: [...rest.ignoredUsers],
      hasOAuthToken: Boolean(oauthToken),
    };
  }

  update(patch = {}) {
    if (!patch || typeof patch !== 'object') return this.getPublic();

    const next = {
      ...this.config,
      ignoredUsers: [...this.config.ignoredUsers],
    };

    if ('port' in patch) next.port = patch.port;
    if ('channel' in patch) next.channel = patch.channel;
    if ('keyword' in patch) next.keyword = patch.keyword;
    if ('matchMode' in patch) next.matchMode = patch.matchMode;
    if ('responseTimeoutSec' in patch) {
      next.responseTimeoutSec = patch.responseTimeoutSec;
    }
    if ('resultDisplaySec' in patch) {
      next.resultDisplaySec = patch.resultDisplaySec;
    }
    if ('autoStartCollecting' in patch) {
      next.autoStartCollecting = patch.autoStartCollecting;
    }
    if ('rollDurationMs' in patch) next.rollDurationMs = patch.rollDurationMs;
    if ('rollAnimation' in patch) next.rollAnimation = patch.rollAnimation;
    if ('overlayTheme' in patch) next.overlayTheme = patch.overlayTheme;
    if ('overlayScale' in patch) next.overlayScale = patch.overlayScale;
    if ('overlayTextScale' in patch) {
      next.overlayTextScale = patch.overlayTextScale;
    }
    if ('announceInChat' in patch) next.announceInChat = patch.announceInChat;
    if ('announceTemplate' in patch) {
      next.announceTemplate = patch.announceTemplate;
    }
    if ('botUsername' in patch) next.botUsername = patch.botUsername;
    if ('ignoredUsers' in patch) next.ignoredUsers = patch.ignoredUsers;
    if ('idleBannerEnabled' in patch) {
      next.idleBannerEnabled = patch.idleBannerEnabled;
    }
    if ('idleBannerText' in patch) next.idleBannerText = patch.idleBannerText;
    if ('idleBannerIntervalSec' in patch) {
      next.idleBannerIntervalSec = patch.idleBannerIntervalSec;
    }
    if ('idleBannerLastDurationSec' in patch) {
      next.idleBannerLastDurationSec = patch.idleBannerLastDurationSec;
    }
    if ('idleBannerShowLast' in patch) {
      next.idleBannerShowLast = patch.idleBannerShowLast;
    }
    if ('idleBannerAlign' in patch) {
      next.idleBannerAlign = patch.idleBannerAlign;
    }

    if (patch.clearOAuthToken === true) {
      next.oauthToken = '';
    } else if (
      typeof patch.oauthToken === 'string' &&
      normalizeOAuthToken(patch.oauthToken)
    ) {
      next.oauthToken = patch.oauthToken;
    }

    this.config = sanitizeConfig(next);
    this.#saveAtomic();
    return this.getPublic();
  }

  #saveAtomic() {
    const dir = path.dirname(this.filePath);
    fs.mkdirSync(dir, { recursive: true });
    const tmpPath = `${this.filePath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(this.config, null, 2), 'utf8');
    fs.renameSync(tmpPath, this.filePath);
  }
}
