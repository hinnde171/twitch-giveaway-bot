const SLOT_HEIGHT = 54;
const ROLL_ANIMATIONS = [
  'drum',
  'case_strip',
  'split_flap',
  'spotlight_grid',
  'cyber_decrypt',
  'tactical_lock',
];
const OVERLAY_THEMES = [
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
const DEFAULT_OVERLAY_THEME = 'obs_glass';
const CIPHER_GLYPHS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789#$%&@*█▓';
const $ = (id) => document.getElementById(id);

const PREVIEW_DEMO_USERS = [
  { displayName: 'AlexStream', color: '#9146ff', login: 'alexstream' },
  { displayName: 'LunaWave', color: '#38bdf8', login: 'lunawave' },
  { displayName: 'PixelPanda', color: '#fbbf24', login: 'pixelpanda' },
  { displayName: 'KotoGamer', color: '#22c55e', login: 'kotogamer' },
  { displayName: 'NeonNova', color: '#f472b6', login: 'neonnova' },
  { displayName: 'ArcticWolf', color: '#60a5fa', login: 'arcticwolf' },
  { displayName: 'VortexGG', color: '#fb923c', login: 'vortexgg' },
  { displayName: 'MashaPlays', color: '#a78bfa', login: 'mashaplays' },
  { displayName: 'TurboFox', color: '#2dd4bf', login: 'turbofox' },
  { displayName: 'ChaiMaster', color: '#facc15', login: 'chaimaster' },
];

function getUrlParams() {
  if (typeof URLSearchParams !== 'function') {
    return { get: () => null };
  }
  try {
    const search = typeof window !== 'undefined' ? window.location?.search || '' : '';
    return new URLSearchParams(search);
  } catch {
    return { get: () => null };
  }
}

const urlParams = getUrlParams();
const forcedThemeParam = urlParams.get('theme');
const forcedOverlayTheme = OVERLAY_THEMES.includes(forcedThemeParam)
  ? forcedThemeParam
  : null;
const isPreviewMode = urlParams.get('preview') === '1';

function resolveOverlayTheme(theme) {
  return OVERLAY_THEMES.includes(theme) ? theme : DEFAULT_OVERLAY_THEME;
}

function applyOverlayTheme(theme) {
  const resolved = resolveOverlayTheme(theme);
  const stage = $('stage');
  if (stage?.setAttribute) {
    stage.setAttribute('data-theme', resolved);
  }
  return resolved;
}

let lastRollId = 0;
let lastPhase = 'idle';
let countdownTimer = null;
let testTimers = [];
let testActive = false;
let serverOffsetMs = 0;
let activeProgressDeadline = null;
let reelRafId = null;
let tickTimeout = null;
let latestSnapshot = null;
let idleActive = false;
let idleSlide = 'promo';
let idleRotateTimer = null;
let idleIntervalSec = null;
let idleLastDurationSec = null;
let idleExitTimer = null;
let hudExitTimer = null;
let activeOverlayScale = 1;
let activeTextScale = 1;
let resizeRefitRaf = null;

function resolveOverlayScale(raw) {
  const num = Number(raw);
  if (!Number.isFinite(num)) return 100;
  return Math.min(250, Math.max(40, Math.round(num)));
}

function resolveOverlayTextScale(raw) {
  const num = Number(raw);
  if (!Number.isFinite(num)) return 100;
  return Math.min(200, Math.max(50, Math.round(num)));
}

function applyOverlayScale(scalePct, textScalePct) {
  const normOverlay = resolveOverlayScale(scalePct);
  const normText = resolveOverlayTextScale(textScalePct);
  const overlayRatio = normOverlay / 100;
  const textRatio = normText / 100;
  const hudTextRatio = Math.min(1.35, Math.max(0.7, textRatio));
  const changed =
    overlayRatio !== activeOverlayScale || textRatio !== activeTextScale;

  activeOverlayScale = overlayRatio;
  activeTextScale = textRatio;

  const stage = $('stage');
  if (stage?.style?.setProperty) {
    stage.style.setProperty('--overlay-scale', String(overlayRatio));
    stage.style.setProperty('--text-scale', String(textRatio));
    stage.style.setProperty('--hud-text-scale', String(hudTextRatio));
  }

  return {
    overlayScale: normOverlay,
    overlayTextScale: normText,
    changed,
  };
}

function scaledFontBounds(baseMax, baseMin, hardMaxPx = Infinity) {
  const maxPx = Math.min(hardMaxPx, Math.max(8, Math.round(baseMax * activeTextScale)));
  const minPx = Math.min(maxPx, Math.max(8, Math.round(baseMin * Math.min(1, activeTextScale))));
  return [maxPx, minPx];
}

function getIdleMaxWidthPx(baseWidth) {
  const vw = (typeof window !== 'undefined' && window.innerWidth) || 640;
  const vpMaxUnscaled = Math.max(
    240,
    Math.floor((vw - 24) / Math.max(0.4, activeOverlayScale)) - 20,
  );
  return Math.min(vpMaxUnscaled, Math.round(baseWidth * Math.max(1, activeTextScale)));
}

function buildExtendedDrumReel(items, winningIndex, spinMs) {
  const safeItems = Array.isArray(items) && items.length > 0
    ? items
    : [{ displayName: '???', login: 'unknown' }];
  const safeWinningIndex = Math.max(0, Math.min(safeItems.length - 1, winningIndex || 0));
  const targetWinIdx = Math.max(safeWinningIndex, Math.min(260, Math.round((Number(spinMs) || 0) / 150)));
  if (targetWinIdx <= safeWinningIndex) {
    return { reelItems: safeItems, winningIndex: safeWinningIndex };
  }

  const winner = safeItems[safeWinningIndex];
  const winnerKey = winner.login || winner.displayName;
  const pool = getUniqueParticipants(safeItems, winner);
  const totalLen = targetWinIdx + 6;
  const extended = [];
  for (let i = 0; i < totalLen; i += 1) {
    if (i === targetWinIdx) {
      extended.push(winner);
      continue;
    }
    let pick = pool[(i * 7 + Math.floor(i / 3) * 5) % pool.length];
    if (pool.length > 1 && i > 0) {
      const prevKey = extended[i - 1].login || extended[i - 1].displayName;
      let guard = 0;
      while ((pick.login || pick.displayName) === prevKey && guard < pool.length) {
        pick = pool[(pool.indexOf(pick) + 1) % pool.length];
        guard += 1;
      }
    }
    if (pool.length > 1 && i === targetWinIdx + 1 && (pick.login || pick.displayName) === winnerKey) {
      pick = pool.find((p) => (p.login || p.displayName) !== winnerKey) || pick;
    }
    extended.push(pick);
  }
  return { reelItems: extended, winningIndex: targetWinIdx };
}

function resolveAnimationName(name) {
  return ROLL_ANIMATIONS.includes(name) ? name : 'drum';
}

function getItemName(item) {
  return item?.displayName || item?.login || '???';
}

function getUniqueParticipants(items, winner) {
  const seen = new Set();
  const list = [];
  for (const item of items || []) {
    if (!item) continue;
    const key = (item.login || item.displayName || '').toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    list.push(item);
  }
  if (winner) {
    const wk = (winner.login || winner.displayName || '').toLowerCase();
    if (wk && !seen.has(wk)) {
      list.push(winner);
    }
  }
  if (list.length === 0) {
    list.push({ displayName: '???', login: 'unknown' });
  }
  return list;
}

function createBadgeElements(badges) {
  const frag = document.createDocumentFragment();
  if (!badges) return frag;
  const defs = [
    ['broadcaster', 'STRM', 'role-strm'],
    ['moderator', 'MOD', 'role-mod'],
    ['vip', 'VIP', 'role-vip'],
    ['subscriber', 'SUB', 'role-sub'],
  ];
  for (const [key, label, cls] of defs) {
    if (!badges[key]) continue;
    const span = document.createElement('span');
    span.className = `role-badge ${cls}`;
    span.textContent = label;
    frag.appendChild(span);
  }
  return frag;
}

function fitTextToWidth(el, maxPx, minPx, maxWidthPx) {
  if (!el) return;
  const avail = maxWidthPx || el.parentElement?.clientWidth || 540;
  el.style.fontSize = `${maxPx}px`;
  if (avail <= 0) return;

  const prevWidth = el.style.width;
  const prevOverflow = el.style.overflow;
  const prevTextOverflow = el.style.textOverflow;
  el.style.width = 'max-content';
  el.style.overflow = 'visible';
  el.style.textOverflow = 'clip';

  let width = el.scrollWidth;
  if (width > avail && width > 0) {
    let scaled = Math.max(minPx, Math.floor((maxPx * avail) / width));
    el.style.fontSize = `${scaled}px`;
    width = el.scrollWidth;
    if (width > avail && scaled > minPx) {
      scaled = Math.max(minPx, Math.floor((scaled * avail) / width));
      el.style.fontSize = `${scaled}px`;
    }
  }

  el.style.width = prevWidth;
  el.style.overflow = prevOverflow;
  el.style.textOverflow = prevTextOverflow;
}

function clearCountdown() {
  if (countdownTimer) {
    clearInterval(countdownTimer);
    countdownTimer = null;
  }
}

function clearTickClasses() {
  $('reelPointerLeft')?.classList.remove('is-tick');
  $('reelPointerRight')?.classList.remove('is-tick');
  $('reelHighlight')?.classList.remove('is-tick');
}

function triggerTick() {
  const left = $('reelPointerLeft');
  const right = $('reelPointerRight');
  const hl = $('reelHighlight');
  if (!left || !right || !hl) return;

  left.classList.add('is-tick');
  right.classList.add('is-tick');
  hl.classList.add('is-tick');

  if (tickTimeout) clearTimeout(tickTimeout);
  tickTimeout = setTimeout(() => {
    tickTimeout = null;
    clearTickClasses();
  }, 70);
}

function stopReelAnimation() {
  if (reelRafId !== null) {
    cancelAnimationFrame(reelRafId);
    reelRafId = null;
  }
  if (tickTimeout) {
    clearTimeout(tickTimeout);
    tickTimeout = null;
  }
  clearTickClasses();
  const track = $('reelTrack');
  if (track) {
    track.style.filter = 'none';
  }
  const animStage = $('animStage');
  if (animStage) {
    animStage.textContent = '';
    animStage.classList.add('hidden');
  }
  const viewport = document.querySelector?.('.reel-viewport');
  if (viewport) {
    viewport.classList.remove('hidden');
  }
  $('card')?.classList.remove('state-locked');
}

function clearTestTimers() {
  for (const t of testTimers) clearTimeout(t);
  testTimers = [];
  testActive = false;
  $('testBadge')?.classList.add('hidden');
}

function clearIdleRotation() {
  if (idleRotateTimer) {
    clearTimeout(idleRotateTimer);
    idleRotateTimer = null;
  }
}

function clearTransitionTimers() {
  if (idleExitTimer) {
    clearTimeout(idleExitTimer);
    idleExitTimer = null;
  }
  if (hudExitTimer) {
    clearTimeout(hudExitTimer);
    hudExitTimer = null;
  }
}

function restartEnterAnimation(el, extraClass = '') {
  if (!el) return;
  el.classList.remove('is-exiting', 'is-entering', 'from-idle', 'from-hud', 'hidden');
  void el.offsetWidth;
  el.classList.add('is-entering');
  if (extraClass) {
    el.classList.add(extraClass);
  }
}

const BANNER_NAMED_COLORS = {
  white: '#ffffff',
  green: '#22c55e',
  red: '#ee222b',
  yellow: '#facc15',
  gold: '#fbbf24',
  orange: '#fb923c',
  cyan: '#38bdf8',
  blue: '#3b82f6',
  purple: '#a855f7',
  pink: '#f472b6',
};

function normalizeBannerColor(raw) {
  if (typeof raw !== 'string') return null;
  const value = raw.trim().toLowerCase();
  if (!value) return null;
  if (Object.hasOwn(BANNER_NAMED_COLORS, value)) {
    return BANNER_NAMED_COLORS[value];
  }
  if (/^#[0-9a-f]{3}$/.test(value)) {
    const [, r, g, b] = value;
    return `#${r}${r}${g}${g}${b}${b}`;
  }
  if (/^#[0-9a-f]{6}$/.test(value)) {
    return value;
  }
  const rgbMatch = value.match(
    /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*,\s*(?:0|1|0?\.\d+))?\s*\)$/,
  );
  if (rgbMatch) {
    const r = Number(rgbMatch[1]);
    const g = Number(rgbMatch[2]);
    const b = Number(rgbMatch[3]);
    if (r <= 255 && g <= 255 && b <= 255) {
      return (
        '#' +
        r.toString(16).padStart(2, '0') +
        g.toString(16).padStart(2, '0') +
        b.toString(16).padStart(2, '0')
      );
    }
  }
  return null;
}

function appendBannerSegment(line, text, color) {
  if (!text) return;
  const last = line[line.length - 1];
  if (last && last.color === color) {
    last.text += text;
  } else {
    line.push({ text, color });
  }
}

function parseBannerMarkup(raw) {
  const input = typeof raw === 'string' ? raw.replace(/\r\n?/g, '\n') : '';
  const lines = [[]];
  const colorStack = [];
  const tokenRe = /\[(\/?color|\/|#[0-9a-fA-F]{3}|#[0-9a-fA-F]{6}|color=[^\]]+|[a-zA-Z]+)\]/gi;

  const pushPlainText = (chunk) => {
    if (!chunk) return;
    const currentColor = colorStack.length > 0 ? colorStack[colorStack.length - 1] : null;
    const parts = chunk.split('\n');
    for (let i = 0; i < parts.length; i += 1) {
      if (i > 0) lines.push([]);
      appendBannerSegment(lines[lines.length - 1], parts[i], currentColor);
    }
  };

  let lastIndex = 0;
  let match;
  while ((match = tokenRe.exec(input)) !== null) {
    if (match.index > lastIndex) {
      pushPlainText(input.slice(lastIndex, match.index));
    }
    const fullMatch = match[0];
    const tag = match[1];
    const lowerTag = tag.toLowerCase();

    if (lowerTag === '/' || lowerTag === '/color') {
      if (colorStack.length > 0) {
        colorStack.pop();
      } else {
        pushPlainText(fullMatch);
      }
    } else if (tag.startsWith('#') || lowerTag.startsWith('color=')) {
      const colorRaw = tag.startsWith('#') ? tag : tag.slice(6);
      const normalized = normalizeBannerColor(colorRaw);
      if (normalized) {
        colorStack.push(normalized === '#ffffff' ? null : normalized);
      } else {
        pushPlainText(fullMatch);
      }
    } else if (Object.hasOwn(BANNER_NAMED_COLORS, lowerTag)) {
      const normalized = BANNER_NAMED_COLORS[lowerTag];
      colorStack.push(normalized === '#ffffff' ? null : normalized);
    } else {
      pushPlainText(fullMatch);
    }

    lastIndex = tokenRe.lastIndex;
  }

  if (lastIndex < input.length) {
    pushPlainText(input.slice(lastIndex));
  }

  return lines;
}

function parseBannerOverlayLines(raw, vars = {}) {
  const keyword = typeof vars.keyword === 'string' ? vars.keyword : '';
  const count = vars.count === undefined || vars.count === null ? '' : String(vars.count);
  const parsed = parseBannerMarkup(raw);
  const result = [];

  for (const line of parsed) {
    const substituted = [];
    for (const seg of line) {
      const text = seg.text
        .replaceAll('{keyword}', keyword)
        .replaceAll('{count}', count);
      appendBannerSegment(substituted, text, seg.color);
    }

    while (substituted.length > 0) {
      const trimmed = substituted[0].text.replace(/^\s+/, '');
      if (trimmed.length === 0) {
        substituted.shift();
      } else {
        substituted[0].text = trimmed;
        break;
      }
    }

    while (substituted.length > 0) {
      const lastIdx = substituted.length - 1;
      const trimmed = substituted[lastIdx].text.replace(/\s+$/, '');
      if (trimmed.length === 0) {
        substituted.pop();
      } else {
        substituted[lastIdx].text = trimmed;
        break;
      }
    }

    if (substituted.length > 0) {
      result.push(substituted);
      if (result.length >= 5) break;
    }
  }

  return result;
}

function formatBannerLines(config, giveaway) {
  const raw = typeof config?.idleBannerText === 'string' ? config.idleBannerText : '';
  const count = giveaway?.eligibleCount ?? giveaway?.participantCount ?? 0;
  return parseBannerOverlayLines(raw, {
    keyword: config?.keyword || '',
    count: String(count),
  });
}

function triggerIdleSwapAnim(el) {
  if (!el) return;
  el.classList.remove('is-animating');
  void el.offsetWidth;
  el.classList.add('is-animating');
}

function getPromoSizeBounds(lineCount) {
  if (lineCount <= 1) return [110, 32];
  if (lineCount === 2) return [82, 28];
  if (lineCount === 3) return [68, 24];
  if (lineCount === 4) return [50, 20];
  return [40, 16];
}

function resolveBannerAlign(align) {
  return ['left', 'center', 'right'].includes(align) ? align : 'left';
}

function applyOverlayAlign(align) {
  const resolved = resolveBannerAlign(align);
  const cls = `align-${resolved}`;
  for (const el of [$('stage'), $('idleSection')]) {
    if (!el) continue;
    el.classList.remove('align-left', 'align-center', 'align-right');
    el.classList.add(cls);
  }
  return resolved;
}

function renderIdleSlide(snapshot, animate = false) {
  const config = snapshot?.config || {};
  const giveaway = snapshot?.giveaway || {};
  const count = giveaway.eligibleCount ?? giveaway.participantCount ?? 0;
  applyOverlayAlign(config.idleBannerAlign);
  const promoView = $('idlePromoView');
  const lastView = $('idleLastView');

  if (idleSlide === 'last' && giveaway.lastParticipant) {
    const last = giveaway.lastParticipant;
    const nameEl = $('idleLastName');
    nameEl.textContent = last.displayName || last.login || '';
    const badgesEl = $('idleLastBadges');
    badgesEl.textContent = '';
    badgesEl.appendChild(createBadgeElements(last.badges));
    const metaEl = $('idleLastMeta');
    metaEl.textContent = config.keyword
      ? `УЧАСТНИКОВ: ${count}  •  ПИШИ «${config.keyword}»`
      : `УЧАСТНИКОВ: ${count}`;

    promoView.classList.add('hidden');
    lastView.classList.remove('hidden');
    const [lastNameMax, lastNameMin] = scaledFontBounds(70, 26);
    const [lastMetaMax, lastMetaMin] = scaledFontBounds(26, 15);
    fitTextToWidth(nameEl, lastNameMax, lastNameMin, getIdleMaxWidthPx(540));
    fitTextToWidth(metaEl, lastMetaMax, lastMetaMin, getIdleMaxWidthPx(580));
    if (animate) triggerIdleSwapAnim(lastView);
    return;
  }

  const lines = formatBannerLines(config, giveaway);
  const linesEl = $('idlePromoLines');
  linesEl.textContent = '';

  const [baseMaxPx, baseMinPx] = getPromoSizeBounds(lines.length);
  const [maxPx, minPx] = scaledFontBounds(baseMaxPx, baseMinPx);
  const promoMaxWidth = getIdleMaxWidthPx(596);
  const lineNodes = [];
  const frag = document.createDocumentFragment();
  for (const segments of lines) {
    const div = document.createElement('div');
    div.className = 'idle-promo-line';
    for (const seg of segments) {
      if (seg.color) {
        const span = document.createElement('span');
        span.className = 'idle-promo-seg';
        span.style.color = seg.color;
        span.textContent = seg.text;
        div.appendChild(span);
      } else {
        div.appendChild(document.createTextNode(seg.text));
      }
    }
    lineNodes.push(div);
    frag.appendChild(div);
  }
  linesEl.appendChild(frag);

  lastView.classList.add('hidden');
  promoView.classList.remove('hidden');
  for (const node of lineNodes) {
    fitTextToWidth(node, maxPx, minPx, promoMaxWidth);
  }
  if (animate) triggerIdleSwapAnim(promoView);
}

function scheduleIdleSwap() {
  clearIdleRotation();
  const delaySec = idleSlide === 'promo' ? idleIntervalSec : idleLastDurationSec;
  const delayMs = Math.max(1, Number(delaySec) || 30) * 1000;
  idleRotateTimer = setTimeout(() => {
    idleRotateTimer = null;
    if (
      !idleActive ||
      testActive ||
      !latestSnapshot ||
      latestSnapshot.giveaway?.phase !== 'idle'
    ) {
      return;
    }
    const cfg = latestSnapshot.config || {};
    const gv = latestSnapshot.giveaway || {};
    const canShowPromo = formatBannerLines(cfg, gv).length > 0;
    const canShowLast = Boolean(cfg.idleBannerShowLast !== false && gv.lastParticipant);

    if (canShowPromo && canShowLast) {
      idleSlide = idleSlide === 'promo' ? 'last' : 'promo';
      renderIdleSlide(latestSnapshot, true);
      scheduleIdleSwap();
    } else if (canShowPromo) {
      if (idleSlide !== 'promo') {
        idleSlide = 'promo';
        renderIdleSlide(latestSnapshot, true);
      }
    } else if (canShowLast) {
      if (idleSlide !== 'last') {
        idleSlide = 'last';
        renderIdleSlide(latestSnapshot, true);
      }
    }
  }, delayMs);
}

function showIdleBanner(snapshot) {
  const config = snapshot?.config || {};
  const giveaway = snapshot?.giveaway || {};
  const promoLines = formatBannerLines(config, giveaway);
  const canShowPromo = promoLines.length > 0;
  const canShowLast = Boolean(
    config.idleBannerShowLast !== false && giveaway.lastParticipant,
  );

  if (!config.idleBannerEnabled || (!canShowPromo && !canShowLast)) {
    idleActive = false;
    clearIdleRotation();
    hideStage();
    return;
  }

  clearCountdown();
  stopReelAnimation();
  activeProgressDeadline = null;

  if (idleExitTimer) {
    clearTimeout(idleExitTimer);
    idleExitTimer = null;
  }

  const idleEl = $('idleSection');
  const hudEl = $('hudWrap');
  const hudWasVisible =
    !hudEl.classList.contains('hidden') && !hudEl.classList.contains('is-exiting');
  const idleAlreadyActive =
    !idleEl.classList.contains('hidden') && !idleEl.classList.contains('is-exiting');

  $('stage').classList.remove('is-hidden');

  if (hudWasVisible) {
    if (hudExitTimer) {
      clearTimeout(hudExitTimer);
      hudExitTimer = null;
    }
    hudEl.classList.remove('is-entering', 'from-idle');
    hudEl.classList.add('is-exiting');
    hudExitTimer = setTimeout(() => {
      hudExitTimer = null;
      hudEl.classList.add('hidden');
      hudEl.classList.remove('is-exiting');
      $('reelSection').classList.add('hidden');
      $('winnerSection').classList.add('hidden');
    }, 470);
  } else if (!hudExitTimer) {
    hudEl.classList.add('hidden');
    hudEl.classList.remove('is-entering', 'is-exiting', 'from-idle');
    $('reelSection').classList.add('hidden');
    $('winnerSection').classList.add('hidden');
  }

  if (!idleAlreadyActive) {
    restartEnterAnimation(idleEl, hudWasVisible ? 'from-hud' : '');
  }

  const intervalSec = Math.max(3, Number(config.idleBannerIntervalSec) || 30);
  const lastDurationSec = Math.max(2, Number(config.idleBannerLastDurationSec) || 6);
  const enteringIdle = !idleActive;
  const timingChanged =
    intervalSec !== idleIntervalSec || lastDurationSec !== idleLastDurationSec;

  idleActive = true;
  idleIntervalSec = intervalSec;
  idleLastDurationSec = lastDurationSec;

  let forcedFlip = false;
  if (!canShowPromo) {
    if (idleSlide !== 'last') {
      idleSlide = 'last';
      forcedFlip = true;
    }
    clearIdleRotation();
  } else if (!canShowLast) {
    if (idleSlide !== 'promo') {
      idleSlide = 'promo';
      forcedFlip = true;
    }
    clearIdleRotation();
  } else {
    if (enteringIdle) {
      idleSlide = 'promo';
    }
    if (enteringIdle || timingChanged || !idleRotateTimer) {
      scheduleIdleSwap();
    }
  }

  renderIdleSlide(snapshot, !enteringIdle && forcedFlip);
}

function showHud() {
  idleActive = false;
  clearIdleRotation();

  if (hudExitTimer) {
    clearTimeout(hudExitTimer);
    hudExitTimer = null;
  }

  const idleEl = $('idleSection');
  const hudEl = $('hudWrap');
  const idleWasVisible =
    !idleEl.classList.contains('hidden') && !idleEl.classList.contains('is-exiting');
  const hudAlreadyActive =
    !hudEl.classList.contains('hidden') && !hudEl.classList.contains('is-exiting');

  $('stage').classList.remove('is-hidden');

  if (idleWasVisible) {
    if (idleExitTimer) {
      clearTimeout(idleExitTimer);
      idleExitTimer = null;
    }
    idleEl.classList.remove('is-entering', 'from-hud');
    idleEl.classList.add('is-exiting');
    idleExitTimer = setTimeout(() => {
      idleExitTimer = null;
      idleEl.classList.add('hidden');
      idleEl.classList.remove('is-exiting');
    }, 440);
  }

  if (!hudAlreadyActive) {
    restartEnterAnimation(hudEl, idleWasVisible ? 'from-idle' : '');
  }
}

function hideStage() {
  clearCountdown();
  stopReelAnimation();
  clearTransitionTimers();
  idleActive = false;
  clearIdleRotation();
  activeProgressDeadline = null;
  $('stage').classList.add('is-hidden');
  $('card').className = 'card';
  $('idleSection').classList.add('hidden');
  $('idleSection').classList.remove('is-entering', 'is-exiting', 'from-idle', 'from-hud');
  $('hudWrap').classList.add('hidden');
  $('hudWrap').classList.remove('is-entering', 'is-exiting', 'from-idle', 'from-hud');
  $('reelSection').classList.add('hidden');
  $('winnerSection').classList.add('hidden');
  $('reelTrack').style.transform = 'translate3d(0, 0, 0)';
  $('reelTrack').textContent = '';
  $('progressBar').style.transition = 'none';
  $('progressBar').style.transform = 'scaleX(1)';
}

/* =====================================================================
 * Animation 1: 3D Cylindrical Mechanical Drum (`drum`)
 * ===================================================================== */
function easeDrum(t) {
  if (t <= 0) return 0;
  if (t >= 1) return 1;

  const base = 1 - Math.pow(1 - t, 3.8);
  if (t <= 0.84) return base;
  const u = (t - 0.84) / 0.16;
  const overshoot = Math.sin(u * Math.PI) * Math.pow(u, 0.6) * 0.006;
  return base + overshoot;
}

function applyDrumCurve(itemNodes, centerFloat, activeHighlightIndex = -1) {
  const len = itemNodes.length;
  const minIdx = Math.max(0, Math.floor(centerFloat) - 3);
  const maxIdx = Math.min(len - 1, Math.ceil(centerFloat) + 3);

  for (let i = minIdx; i <= maxIdx; i += 1) {
    const el = itemNodes[i];
    const dist = i - centerFloat;
    const absDist = Math.abs(dist);
    const scale = Math.max(0.74, 1.02 - absDist * 0.14);
    const rotateX = Math.max(-52, Math.min(52, -dist * 26));
    const isCenter = activeHighlightIndex >= 0 ? i === activeHighlightIndex : absDist < 0.42;
    const opacity = isCenter ? 1 : Math.max(0.34, 1 - absDist * 0.32);

    el.style.transform = `perspective(520px) rotateX(${rotateX.toFixed(1)}deg) scale(${scale.toFixed(3)})`;
    el.style.opacity = opacity.toFixed(3);

    el.classList.toggle('is-center', isCenter);
  }
}

function runDrumAnimation(items, winningIndex, spinMs) {
  const card = $('card');
  const viewport = document.querySelector('.reel-viewport');
  const animStage = $('animStage');
  const track = $('reelTrack');

  animStage.classList.add('hidden');
  viewport.classList.remove('hidden');

  track.style.transform = 'translate3d(0, 0, 0)';
  track.style.filter = 'none';
  track.textContent = '';

  const { reelItems: drumItems, winningIndex: drumWinIdx } = buildExtendedDrumReel(
    items,
    winningIndex,
    spinMs,
  );
  const [drumMaxPx, drumMinPx] = scaledFontBounds(48, 22, 52);

  const itemNodes = [];
  const itemNames = [];
  const frag = document.createDocumentFragment();
  for (const item of drumItems) {
    const div = document.createElement('div');
    div.className = 'reel-item';
    const label = getItemName(item);
    div.textContent = label;
    itemNodes.push(div);
    itemNames.push(label);
    frag.appendChild(div);
  }
  track.appendChild(frag);
  const sizeCache = new Map();
  for (let i = 0; i < itemNodes.length; i += 1) {
    const node = itemNodes[i];
    const label = itemNames[i];
    if (sizeCache.has(label)) {
      node.style.fontSize = sizeCache.get(label);
    } else {
      fitTextToWidth(node, drumMaxPx, drumMinPx, 480);
      sizeCache.set(label, node.style.fontSize);
    }
  }

  const safeWinningIndex = Math.max(0, Math.min(itemNodes.length - 1, drumWinIdx));
  const targetOffsetPx = safeWinningIndex * SLOT_HEIGHT;

  let startTime = null;
  let lastOffset = 0;
  let lastTickSlot = 0;
  let locked = false;

  applyDrumCurve(itemNodes, 0);

  const step = (now) => {
    if (startTime === null) startTime = now;
    const t = Math.min(1, (now - startTime) / spinMs);

    if (t >= 1) {
      if (!locked) {
        locked = true;
        track.style.transform = `translate3d(0, -${targetOffsetPx}px, 0)`;
        track.style.filter = 'none';
        applyDrumCurve(itemNodes, safeWinningIndex, safeWinningIndex);
        clearTickClasses();
        card.classList.add('state-locked');
        triggerTick();
      }
      reelRafId = null;
      return;
    }

    const eased = easeDrum(t);
    const currentOffset = eased * targetOffsetPx;
    const velocity = Math.abs(currentOffset - lastOffset);
    lastOffset = currentOffset;

    track.style.transform = `translate3d(0, -${currentOffset.toFixed(2)}px, 0)`;
    if (velocity > 12) {
      const blurPx = Math.min(1.3, (velocity - 12) / 26);
      track.style.filter = `blur(${blurPx.toFixed(2)}px)`;
    } else {
      track.style.filter = 'none';
    }

    const centerFloat = currentOffset / SLOT_HEIGHT;
    applyDrumCurve(itemNodes, centerFloat);

    const currentSlot = Math.round(centerFloat);
    if (currentSlot !== lastTickSlot) {
      lastTickSlot = currentSlot;
      triggerTick();
    }

    reelRafId = requestAnimationFrame(step);
  };

  reelRafId = requestAnimationFrame(step);
}

/* =====================================================================
 * Animation 2: Horizontal CS-Style Case Strip (`case_strip`)
 * ===================================================================== */
function runCaseStripAnimation(items, winningIndex, spinMs) {
  const card = $('card');
  const stage = $('animStage');
  const winner = items[winningIndex] || items[0] || { displayName: '???', login: 'unknown' };
  const pool = getUniqueParticipants(items, winner);

  const TARGET_IDX = Math.max(46, Math.min(240, Math.round(spinMs / 120)));
  const TOTAL_TILES = TARGET_IDX + 10;
  const TILE_W = 152;
  const TILE_GAP = 8;
  const PITCH = TILE_W + TILE_GAP;

  const viewport = document.createElement('div');
  viewport.className = 'case-viewport';
  const track = document.createElement('div');
  track.className = 'case-track';

  const needle = document.createElement('div');
  needle.className = 'case-needle';
  const arrowTop = document.createElement('div');
  arrowTop.className = 'case-arrow case-arrow-top';
  const arrowBottom = document.createElement('div');
  arrowBottom.className = 'case-arrow case-arrow-bottom';

  const tileNodes = [];
  const chosenLogins = [];
  const frag = document.createDocumentFragment();
  for (let i = 0; i < TOTAL_TILES; i += 1) {
    let pick;
    if (i === TARGET_IDX) {
      pick = winner;
    } else {
      pick = pool[(i * 7 + Math.floor(i / 3) * 5) % pool.length];
      if (pool.length > 1) {
        const prev = chosenLogins[i - 1];
        let guard = 0;
        while ((pick.login || pick.displayName) === prev && guard < pool.length) {
          pick = pool[(pool.indexOf(pick) + 1) % pool.length];
          guard += 1;
        }
        if (i === TARGET_IDX + 1 && (pick.login || pick.displayName) === (winner.login || winner.displayName)) {
          pick = pool.find((p) => (p.login || p.displayName) !== (winner.login || winner.displayName)) || pick;
        }
      }
    }
    chosenLogins.push(pick.login || pick.displayName);

    const tile = document.createElement('div');
    tile.className = i % 5 === 0 || i === TARGET_IDX ? 'case-tile is-accent' : 'case-tile';
    const idx = document.createElement('span');
    idx.className = 'case-tile-idx';
    idx.textContent = `#${String(i + 1).padStart(2, '0')}`;
    const name = document.createElement('span');
    name.className = 'case-tile-name';
    name.textContent = getItemName(pick);
    tile.appendChild(idx);
    tile.appendChild(name);
    frag.appendChild(tile);
    tileNodes.push({ tile, name });
  }
  track.appendChild(frag);
  viewport.appendChild(track);
  viewport.appendChild(needle);
  viewport.appendChild(arrowTop);
  viewport.appendChild(arrowBottom);
  stage.appendChild(viewport);

  const [caseMaxPx, caseMinPx] = scaledFontBounds(19, 10, 32);
  const sizeCache = new Map();
  for (const { name } of tileNodes) {
    const label = name.textContent;
    if (sizeCache.has(label)) {
      name.style.fontSize = sizeCache.get(label);
    } else {
      fitTextToWidth(name, caseMaxPx, caseMinPx, TILE_W - 26);
      sizeCache.set(label, name.style.fontSize);
    }
  }

  const vpWidth = viewport.clientWidth || 568;
  const centerX = vpWidth / 2;
  const winnerCenter = TARGET_IDX * PITCH + TILE_W / 2;
  const nearMissOffset = (Math.random() < 0.5 ? -1 : 1) * Math.round(TILE_W * 0.22);
  const startPos = 2 * PITCH + TILE_W / 2 - centerX;
  const endPosNear = winnerCenter + nearMissOffset - centerX;
  const endPosExact = winnerCenter - centerX;

  let startTime = null;
  let lastTileIdx = -1;
  let locked = false;

  const fireNeedleTick = () => {
    needle.classList.add('is-tick');
    arrowTop.classList.add('is-tick');
    arrowBottom.classList.add('is-tick');
    if (tickTimeout) clearTimeout(tickTimeout);
    tickTimeout = setTimeout(() => {
      tickTimeout = null;
      needle.classList.remove('is-tick');
      arrowTop.classList.remove('is-tick');
      arrowBottom.classList.remove('is-tick');
    }, 65);
  };

  track.style.transform = `translate3d(-${startPos.toFixed(1)}px, 0, 0)`;

  const step = (now) => {
    if (startTime === null) startTime = now;
    const t = Math.min(1, (now - startTime) / spinMs);

    if (t >= 1) {
      if (!locked) {
        locked = true;
        track.style.transition = 'transform 0.28s cubic-bezier(0.16, 1, 0.3, 1)';
        track.style.transform = `translate3d(-${endPosExact.toFixed(1)}px, 0, 0)`;
        tileNodes[TARGET_IDX].tile.classList.add('is-winner');
        card.classList.add('state-locked');
        fireNeedleTick();
      }
      reelRafId = null;
      return;
    }

    const eased = 1 - Math.pow(1 - t, 4.1);
    const pos = startPos + (endPosNear - startPos) * eased;
    track.style.transform = `translate3d(-${pos.toFixed(2)}px, 0, 0)`;

    const underNeedleIdx = Math.floor((pos + centerX) / PITCH);
    if (underNeedleIdx !== lastTileIdx) {
      lastTileIdx = underNeedleIdx;
      fireNeedleTick();
    }

    reelRafId = requestAnimationFrame(step);
  };

  reelRafId = requestAnimationFrame(step);
}

/* =====================================================================
 * Animation 3: 3D Mechanical Split-Flap Display (`split_flap`)
 * ===================================================================== */
function runSplitFlapAnimation(items, winningIndex, spinMs) {
  const stage = $('animStage');
  const winner = items[winningIndex] || items[0] || { displayName: '???', login: 'unknown' };
  const pool = getUniqueParticipants(items, winner);

  const totalFlips = Math.max(12, Math.min(180, Math.round(spinMs / 170)));
  const sequence = [];
  for (let i = 0; i < totalFlips; i += 1) {
    let pick = pool[(i * 5 + 3) % pool.length];
    if (pool.length > 1 && i > 0 && (pick.login || pick.displayName) === (sequence[i - 1].login || sequence[i - 1].displayName)) {
      pick = pool[(pool.indexOf(pick) + 1) % pool.length];
    }
    sequence.push(pick);
  }
  sequence.push(winner);

  // Build normalized flip schedule (0..1) accelerating spacing toward the end
  const flipTimes = [];
  for (let i = 0; i <= totalFlips; i += 1) {
    flipTimes.push(Math.pow(i / totalFlips, 2.35));
  }

  const wrap = document.createElement('div');
  wrap.className = 'flap-wrap';
  const ledLeft = document.createElement('div');
  ledLeft.className = 'flap-led';
  const ledRight = document.createElement('div');
  ledRight.className = 'flap-led';
  const board = document.createElement('div');
  board.className = 'flap-board';

  const makeHalf = (extraCls) => {
    const half = document.createElement('div');
    half.className = `flap-half ${extraCls}`;
    const txt = document.createElement('span');
    txt.className = 'flap-text';
    half.appendChild(txt);
    return { half, txt };
  };

  const topStatic = makeHalf('flap-half-top');
  const bottomStatic = makeHalf('flap-half-bottom');
  const topLeaf = makeHalf('flap-half-top flap-leaf-top');
  const bottomLeaf = makeHalf('flap-half-bottom flap-leaf-bottom');

  const hinge = document.createElement('div');
  hinge.className = 'flap-hinge';
  const rivetL = document.createElement('div');
  rivetL.className = 'flap-rivet flap-rivet-left';
  const rivetR = document.createElement('div');
  rivetR.className = 'flap-rivet flap-rivet-right';

  board.appendChild(topStatic.half);
  board.appendChild(bottomStatic.half);
  board.appendChild(topLeaf.half);
  board.appendChild(bottomLeaf.half);
  board.appendChild(hinge);
  board.appendChild(rivetL);
  board.appendChild(rivetR);

  wrap.appendChild(ledLeft);
  wrap.appendChild(board);
  wrap.appendChild(ledRight);
  stage.appendChild(wrap);

  const setHalfText = (nodeObj, text) => {
    if (nodeObj.txt.textContent === text) return;
    nodeObj.txt.textContent = text;
    const [flapMaxPx, flapMinPx] = scaledFontBounds(50, 22, 68);
    fitTextToWidth(nodeObj.txt, flapMaxPx, flapMinPx, 460);
  };

  let startTime = null;
  let lastFlipIdx = -1;
  let locked = false;

  const fireLedTick = () => {
    ledLeft.classList.add('is-tick');
    ledRight.classList.add('is-tick');
    if (tickTimeout) clearTimeout(tickTimeout);
    tickTimeout = setTimeout(() => {
      tickTimeout = null;
      ledLeft.classList.remove('is-tick');
      ledRight.classList.remove('is-tick');
    }, 60);
  };

  const initialName = getItemName(sequence[0]);
  setHalfText(topStatic, initialName);
  setHalfText(bottomStatic, initialName);
  setHalfText(topLeaf, initialName);
  setHalfText(bottomLeaf, initialName);
  bottomLeaf.half.style.transform = 'rotateX(90deg)';

  const step = (now) => {
    if (startTime === null) startTime = now;
    const t = Math.min(1, (now - startTime) / spinMs);

    if (t >= 1) {
      if (!locked) {
        locked = true;
        const winText = getItemName(winner);
        setHalfText(topStatic, winText);
        setHalfText(bottomStatic, winText);
        setHalfText(topLeaf, winText);
        setHalfText(bottomLeaf, winText);
        topLeaf.half.style.transform = 'rotateX(0deg)';
        topLeaf.half.style.filter = 'none';
        bottomLeaf.half.style.transform = 'rotateX(90deg)';
        bottomLeaf.half.style.filter = 'none';
        wrap.classList.add('is-locked');
      }
      reelRafId = null;
      return;
    }

    let flipIdx = 0;
    for (let i = 0; i < totalFlips; i += 1) {
      if (t >= flipTimes[i]) flipIdx = i;
    }
    const fStart = flipTimes[flipIdx];
    const fEnd = flipTimes[flipIdx + 1] || 1;
    const p = Math.max(0, Math.min(1, (t - fStart) / Math.max(0.0001, fEnd - fStart)));

    const prevText = getItemName(sequence[flipIdx]);
    const nextText = getItemName(sequence[flipIdx + 1]);

    if (flipIdx !== lastFlipIdx) {
      lastFlipIdx = flipIdx;
      fireLedTick();
    }

    setHalfText(topStatic, nextText);
    setHalfText(bottomStatic, prevText);
    setHalfText(topLeaf, prevText);
    setHalfText(bottomLeaf, nextText);

    if (p < 0.5) {
      const k = p / 0.5;
      const angle = -k * 90;
      const shade = Math.max(0.45, 1 - k * 0.5);
      topLeaf.half.style.transform = `rotateX(${angle.toFixed(1)}deg)`;
      topLeaf.half.style.filter = `brightness(${shade.toFixed(2)})`;
      bottomLeaf.half.style.transform = 'rotateX(90deg)';
      bottomLeaf.half.style.filter = 'brightness(1)';
    } else {
      const k = (p - 0.5) / 0.5;
      const angle = 90 - k * 90;
      const shade = Math.min(1, 0.55 + k * 0.45);
      topLeaf.half.style.transform = 'rotateX(-90deg)';
      bottomLeaf.half.style.transform = `rotateX(${angle.toFixed(1)}deg)`;
      bottomLeaf.half.style.filter = `brightness(${shade.toFixed(2)})`;
    }

    reelRafId = requestAnimationFrame(step);
  };

  reelRafId = requestAnimationFrame(step);
}

/* =====================================================================
 * Animation 4: 4x2 Elimination Spotlight Grid (`spotlight_grid`)
 * ===================================================================== */
function runSpotlightGridAnimation(items, winningIndex, spinMs) {
  const stage = $('animStage');
  const winner = items[winningIndex] || items[0] || { displayName: '???', login: 'unknown' };
  const pool = getUniqueParticipants(items, winner);

  const TILE_COUNT = 8;
  const winTileIdx = [1, 2, 5, 6][Math.floor(Math.random() * 4)];
  const tilesData = [];
  const otherPool = pool.filter((p) => (p.login || p.displayName) !== (winner.login || winner.displayName));

  let otherCursor = 0;
  for (let i = 0; i < TILE_COUNT; i += 1) {
    if (i === winTileIdx) {
      tilesData.push(winner);
    } else if (otherPool.length > 0) {
      tilesData.push(otherPool[otherCursor % otherPool.length]);
      otherCursor += 1;
    } else {
      tilesData.push(winner);
    }
  }

  const board = document.createElement('div');
  board.className = 'grid-board';
  const tileNodes = [];
  const frag = document.createDocumentFragment();
  for (let i = 0; i < TILE_COUNT; i += 1) {
    const tile = document.createElement('div');
    tile.className = 'grid-tile';
    const name = document.createElement('span');
    name.className = 'grid-tile-name';
    name.textContent = getItemName(tilesData[i]);
    tile.appendChild(name);
    frag.appendChild(tile);
    tileNodes.push({ tile, name });
  }
  board.appendChild(frag);
  stage.appendChild(board);

  const [gridMaxPx, gridMinPx] = scaledFontBounds(15, 9, 26);
  for (const { name } of tileNodes) {
    fitTextToWidth(name, gridMaxPx, gridMinPx, 112);
  }

  // Build deterministic elimination order of the 7 non-winning tiles
  const nonWin = [];
  for (let i = 0; i < TILE_COUNT; i += 1) {
    if (i !== winTileIdx) nonWin.push(i);
  }
  for (let i = nonWin.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [nonWin[i], nonWin[j]] = [nonWin[j], nonWin[i]];
  }
  const runnerUpIdx = nonWin.pop(); // Eliminated at 100%
  const elimTimes = [0.3, 0.39, 0.48, 0.57, 0.66, 0.76];

  // Pre-build decelerating hop sequence with active pool respected
  const totalHops = Math.max(24, Math.min(220, Math.round(spinMs / 135)));
  const hopSchedule = [];
  let prevTile = -1;
  for (let h = 0; h < totalHops; h += 1) {
    const ht = Math.pow(h / totalHops, 1.95);
    const eliminatedSet = new Set();
    elimTimes.forEach((et, idx) => {
      if (ht >= et) eliminatedSet.add(nonWin[idx]);
    });
    const active = [];
    for (let i = 0; i < TILE_COUNT; i += 1) {
      if (!eliminatedSet.has(i)) active.push(i);
    }
    let pick;
    if (ht >= 0.84) {
      // Final 2 duel alternating cleanly
      pick = h % 2 === 0 ? winTileIdx : runnerUpIdx;
    } else {
      const candidates = active.length > 1 ? active.filter((idx) => idx !== prevTile) : active;
      pick = candidates[(h * 3 + Math.floor(Math.random() * candidates.length)) % candidates.length];
    }
    prevTile = pick;
    hopSchedule.push({ t: ht, idx: pick });
  }

  let startTime = null;
  let lastHop = -1;
  let trailIdx = -1;
  let locked = false;

  const step = (now) => {
    if (startTime === null) startTime = now;
    const t = Math.min(1, (now - startTime) / spinMs);

    if (t >= 1) {
      if (!locked) {
        locked = true;
        for (let i = 0; i < TILE_COUNT; i += 1) {
          const el = tileNodes[i].tile;
          el.classList.remove('is-active', 'is-trail');
          if (i === winTileIdx) {
            el.classList.remove('is-eliminated');
            el.classList.add('is-winner');
          } else {
            el.classList.add('is-eliminated');
          }
        }
      }
      reelRafId = null;
      return;
    }

    elimTimes.forEach((et, idx) => {
      if (t >= et) {
        const el = tileNodes[nonWin[idx]].tile;
        if (!el.classList.contains('is-eliminated')) {
          el.classList.remove('is-active', 'is-trail');
          el.classList.add('is-eliminated');
        }
      }
    });

    let hopIdx = 0;
    for (let i = 0; i < hopSchedule.length; i += 1) {
      if (t >= hopSchedule[i].t) hopIdx = i;
    }
    if (hopIdx !== lastHop) {
      const currentIdx = hopSchedule[hopIdx].idx;
      for (let i = 0; i < TILE_COUNT; i += 1) {
        const el = tileNodes[i].tile;
        el.classList.remove('is-active', 'is-trail');
      }
      if (trailIdx >= 0 && trailIdx !== currentIdx && !tileNodes[trailIdx].tile.classList.contains('is-eliminated')) {
        tileNodes[trailIdx].tile.classList.add('is-trail');
      }
      tileNodes[currentIdx].tile.classList.add('is-active');
      trailIdx = currentIdx;
      lastHop = hopIdx;
    }

    reelRafId = requestAnimationFrame(step);
  };

  reelRafId = requestAnimationFrame(step);
}

/* =====================================================================
 * Animation 5: Cyber Decrypt Scanner (`cyber_decrypt`)
 * ===================================================================== */
function runCyberDecryptAnimation(items, winningIndex, spinMs) {
  const stage = $('animStage');
  const winner = items[winningIndex] || items[0] || { displayName: '???', login: 'unknown' };
  const pool = getUniqueParticipants(items, winner);
  const winnerChars = Array.from(getItemName(winner).toUpperCase());

  const container = document.createElement('div');
  container.className = 'decrypt-stage';

  const telemetry = document.createElement('div');
  telemetry.className = 'decrypt-telemetry';
  const scanLabel = document.createElement('span');
  scanLabel.textContent = 'SCAN // 0x00A4';
  const scanTrack = document.createElement('div');
  scanTrack.className = 'decrypt-scan-track';
  const scanBar = document.createElement('div');
  scanBar.className = 'decrypt-scan-bar';
  scanTrack.appendChild(scanBar);
  const pctLabel = document.createElement('span');
  pctLabel.textContent = '0%';
  telemetry.appendChild(scanLabel);
  telemetry.appendChild(scanTrack);
  telemetry.appendChild(pctLabel);

  const word = document.createElement('div');
  word.className = 'decrypt-word';
  const sweep = document.createElement('div');
  sweep.className = 'decrypt-sweep';

  const status = document.createElement('div');
  status.className = 'decrypt-status';
  status.textContent = 'SCANNING PARTICIPANT DATABASE...';

  container.appendChild(telemetry);
  container.appendChild(word);
  container.appendChild(status);
  container.appendChild(sweep);
  stage.appendChild(container);

  // Measure target font size using the final winner string
  const charSpans = [];
  const lockedFlags = winnerChars.map(() => false);
  const lockOrder = [];
  for (let i = 0; i < winnerChars.length; i += 1) {
    if (winnerChars[i] !== ' ') lockOrder.push(i);
  }
  for (let i = lockOrder.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [lockOrder[i], lockOrder[j]] = [lockOrder[j], lockOrder[i]];
  }

  const buildWordSpans = (chars) => {
    word.textContent = '';
    charSpans.length = 0;
    const frag = document.createDocumentFragment();
    for (let i = 0; i < chars.length; i += 1) {
      const sp = document.createElement('span');
      sp.className = chars[i] === ' ' ? 'decrypt-char is-space' : 'decrypt-char';
      sp.textContent = chars[i];
      frag.appendChild(sp);
      charSpans.push(sp);
    }
    word.appendChild(frag);
    const [decMaxPx, decMinPx] = scaledFontBounds(54, 24, 66);
    fitTextToWidth(word, decMaxPx, decMinPx, 510);
  };

  let startTime = null;
  let lastGlyphUpdate = 0;
  let lastCandidateIdx = -1;
  let inPhase2 = false;
  let locked = false;

  const randomGlyph = () => CIPHER_GLYPHS[Math.floor(Math.random() * CIPHER_GLYPHS.length)];

  const step = (now) => {
    if (startTime === null) startTime = now;
    const elapsed = now - startTime;
    const t = Math.min(1, elapsed / spinMs);

    scanBar.style.transform = `scaleX(${t.toFixed(3)})`;
    pctLabel.textContent = `${Math.round(t * 100)}%`;

    if (t >= 0.93) {
      if (!locked) {
        locked = true;
        buildWordSpans(winnerChars);
        for (const sp of charSpans) {
          sp.classList.remove('is-alt');
          if (!sp.classList.contains('is-space')) {
            sp.classList.add('is-char-locked');
          }
        }
        scanLabel.textContent = 'KEY // VERIFIED';
        status.textContent = 'MATCH CONFIRMED';
        container.classList.add('is-locked');
      }
      if (t >= 1) {
        reelRafId = null;
        return;
      }
      reelRafId = requestAnimationFrame(step);
      return;
    }

    if (t < 0.44) {
      const p = t / 0.44;
      const interval = 55 + p * 120;
      if (elapsed - lastGlyphUpdate >= interval) {
        lastGlyphUpdate = elapsed;
        const candIdx = (lastCandidateIdx + 1) % pool.length;
        lastCandidateIdx = candIdx;
        const hex = Math.floor(Math.random() * 0xffff).toString(16).toUpperCase().padStart(4, '0');
        scanLabel.textContent = `SCAN // 0x${hex}`;
        const rawChars = Array.from(getItemName(pool[candIdx]).toUpperCase());
        const glitchBurst = Math.random() < 0.35;
        const displayChars = rawChars.map((ch) => (ch === ' ' ? ' ' : glitchBurst ? randomGlyph() : ch));
        buildWordSpans(displayChars);
        for (let i = 0; i < charSpans.length; i += 1) {
          if (i % 2 === 1 && Math.random() < 0.5) charSpans[i].classList.add('is-alt');
        }
      }
    } else {
      if (!inPhase2) {
        inPhase2 = true;
        status.textContent = 'DECRYPTING IDENTITY...';
        buildWordSpans(winnerChars.map((ch) => (ch === ' ' ? ' ' : randomGlyph())));
      }
      const p2 = (t - 0.44) / 0.49;
      const lockCount = Math.min(lockOrder.length, Math.floor(p2 * lockOrder.length));
      for (let k = 0; k < lockCount; k += 1) {
        const idx = lockOrder[k];
        if (!lockedFlags[idx]) {
          lockedFlags[idx] = true;
          const sp = charSpans[idx];
          if (sp) {
            sp.textContent = winnerChars[idx];
            sp.classList.remove('is-alt');
            sp.classList.add('is-char-locked');
          }
        }
      }
      if (elapsed - lastGlyphUpdate >= 42) {
        lastGlyphUpdate = elapsed;
        const hex = Math.floor(Math.random() * 0xffff).toString(16).toUpperCase().padStart(4, '0');
        scanLabel.textContent = `DECR // 0x${hex}`;
        for (let i = 0; i < winnerChars.length; i += 1) {
          if (lockedFlags[i] || winnerChars[i] === ' ') continue;
          const sp = charSpans[i];
          if (!sp) continue;
          sp.textContent = randomGlyph();
          sp.classList.toggle('is-alt', Math.random() < 0.42);
        }
      }
    }

    reelRafId = requestAnimationFrame(step);
  };

  reelRafId = requestAnimationFrame(step);
}

/* =====================================================================
 * Animation 6: Tactical Target Lock (`tactical_lock`)
 * ===================================================================== */
function runTacticalLockAnimation(items, winningIndex, spinMs) {
  const stage = $('animStage');
  const winner = items[winningIndex] || items[0] || { displayName: '???', login: 'unknown' };
  const pool = getUniqueParticipants(items, winner);

  const container = document.createElement('div');
  container.className = 'tactical-stage';

  const ruler = document.createElement('div');
  ruler.className = 'tactical-ruler';
  const rulerTrack = document.createElement('div');
  rulerTrack.className = 'tactical-ruler-track';
  for (let deg = -360; deg <= 720; deg += 15) {
    const mark = document.createElement('span');
    mark.textContent = String(((deg % 360) + 360) % 360).padStart(3, '0');
    rulerTrack.appendChild(mark);
  }
  ruler.appendChild(rulerTrack);

  const reticle = document.createElement('div');
  reticle.className = 'tactical-reticle';
  const ring = document.createElement('div');
  ring.className = 'tactical-ring';
  const brTL = document.createElement('div');
  brTL.className = 'tactical-bracket tl';
  const brTR = document.createElement('div');
  brTR.className = 'tactical-bracket tr';
  const brBL = document.createElement('div');
  brBL.className = 'tactical-bracket bl';
  const brBR = document.createElement('div');
  brBR.className = 'tactical-bracket br';
  const nameEl = document.createElement('div');
  nameEl.className = 'tactical-name';
  const laser = document.createElement('div');
  laser.className = 'tactical-laser';

  reticle.appendChild(ring);
  reticle.appendChild(brTL);
  reticle.appendChild(brTR);
  reticle.appendChild(brBL);
  reticle.appendChild(brBR);
  reticle.appendChild(nameEl);
  reticle.appendChild(laser);

  const telemetry = document.createElement('div');
  telemetry.className = 'tactical-telemetry';
  telemetry.textContent = 'ACQUIRING TARGET...';

  container.appendChild(ruler);
  container.appendChild(reticle);
  container.appendChild(telemetry);
  stage.appendChild(container);

  const totalSwitches = Math.max(14, Math.min(180, Math.round(spinMs / 160)));
  const switchTimes = [];
  const switchUsers = [];
  for (let i = 0; i <= totalSwitches; i += 1) {
    switchTimes.push(Math.pow(i / totalSwitches, 2.2));
    if (i === totalSwitches) {
      switchUsers.push(winner);
    } else {
      let pick = pool[(i * 3 + 1) % pool.length];
      if (pool.length > 1 && i > 0 && (pick.login || pick.displayName) === (switchUsers[i - 1].login || switchUsers[i - 1].displayName)) {
        pick = pool[(pool.indexOf(pick) + 1) % pool.length];
      }
      switchUsers.push(pick);
    }
  }

  let startTime = null;
  let lastSwitch = -1;
  let locked = false;

  const updateName = (text, glitch) => {
    nameEl.textContent = text;
    const [tacMaxPx, tacMinPx] = scaledFontBounds(52, 22, 66);
    fitTextToWidth(nameEl, tacMaxPx, tacMinPx, 430);
    if (glitch) {
      nameEl.classList.add('is-glitch');
      const shift = (Math.random() < 0.5 ? -1 : 1) * (2 + Math.random() * 4);
      nameEl.style.transform = `translateX(${shift.toFixed(1)}px) scale(1.03)`;
      if (tickTimeout) clearTimeout(tickTimeout);
      tickTimeout = setTimeout(() => {
        tickTimeout = null;
        nameEl.classList.remove('is-glitch');
        nameEl.style.transform = 'translateX(0) scale(1)';
      }, 65);
    }
  };

  const step = (now) => {
    if (startTime === null) startTime = now;
    const t = Math.min(1, (now - startTime) / spinMs);

    const eased = 1 - Math.pow(1 - t, 3);
    const rulerShift = -eased * 1050;
    rulerTrack.style.transform = `translate3d(${rulerShift.toFixed(1)}px, 0, 0)`;

    const insetX = Math.round(14 + eased * 62);
    const insetY = Math.round(2 + eased * 6);
    brTL.style.left = `${insetX}px`;
    brBL.style.left = `${insetX}px`;
    brTR.style.right = `${insetX}px`;
    brBR.style.right = `${insetX}px`;
    brTL.style.top = `${insetY}px`;
    brTR.style.top = `${insetY}px`;
    brBL.style.bottom = `${insetY}px`;
    brBR.style.bottom = `${insetY}px`;

    const ringScale = 1.4 - eased * 0.4;
    ring.style.transform = `scale(${ringScale.toFixed(2)})`;

    if (t >= 1) {
      if (!locked) {
        locked = true;
        updateName(getItemName(winner), false);
        nameEl.classList.remove('is-glitch');
        nameEl.style.transform = 'translateX(0) scale(1)';
        telemetry.textContent = 'DIST 0.00m // LOCKED';
        container.classList.add('is-locked');
      }
      reelRafId = null;
      return;
    }

    const dist = Math.max(0.05, (1 - eased) * 84.5).toFixed(2);
    telemetry.textContent = `DIST ${dist}m // TRACKING`;

    let swIdx = 0;
    for (let i = 0; i < totalSwitches; i += 1) {
      if (t >= switchTimes[i]) swIdx = i;
    }
    if (swIdx !== lastSwitch) {
      lastSwitch = swIdx;
      updateName(getItemName(switchUsers[swIdx]), true);
    }

    reelRafId = requestAnimationFrame(step);
  };

  reelRafId = requestAnimationFrame(step);
}

/* =====================================================================
 * Unified Roll Dispatcher
 * ===================================================================== */
function startReel(reelItems, winningIndex, durationMs, animationType = 'drum') {
  const card = $('card');
  const viewport = document.querySelector('.reel-viewport');
  const animStage = $('animStage');

  clearCountdown();
  stopReelAnimation();
  showHud();

  card.className = 'card';
  $('headerLabel').textContent = 'РОЗЫГРЫШ';
  $('reelSection').classList.remove('hidden');
  $('winnerSection').classList.add('hidden');

  const safeItems = Array.isArray(reelItems) && reelItems.length > 0
    ? reelItems
    : [{ displayName: '???', login: 'unknown' }];
  const safeWinningIndex = Math.max(0, Math.min(safeItems.length - 1, winningIndex || 0));
  const clampedMs = Math.max(150, durationMs);
  const holdMs = clampedMs >= 600 ? Math.min(450, Math.round(clampedMs * 0.11)) : 0;
  const spinMs = Math.max(120, clampedMs - holdMs);

  const anim = resolveAnimationName(animationType);
  if (anim === 'drum') {
    runDrumAnimation(safeItems, safeWinningIndex, spinMs);
    return;
  }

  viewport.classList.add('hidden');
  animStage.classList.remove('hidden');
  animStage.textContent = '';

  if (anim === 'case_strip') {
    runCaseStripAnimation(safeItems, safeWinningIndex, spinMs);
  } else if (anim === 'split_flap') {
    runSplitFlapAnimation(safeItems, safeWinningIndex, spinMs);
  } else if (anim === 'spotlight_grid') {
    runSpotlightGridAnimation(safeItems, safeWinningIndex, spinMs);
  } else if (anim === 'cyber_decrypt') {
    runCyberDecryptAnimation(safeItems, safeWinningIndex, spinMs);
  } else if (anim === 'tactical_lock') {
    runTacticalLockAnimation(safeItems, safeWinningIndex, spinMs);
  }
}

function showWinnerBase(winner) {
  stopReelAnimation();
  showHud();
  $('reelSection').classList.add('hidden');
  $('winnerSection').classList.remove('hidden');

  const nameEl = $('winnerName');
  nameEl.textContent = winner.displayName || winner.login || '';
  nameEl.style.color = '';

  const badgesEl = $('winnerBadges');
  badgesEl.textContent = '';
  badgesEl.appendChild(createBadgeElements(winner.badges));

  const [winMaxPx, winMinPx] = scaledFontBounds(76, 28, 96);
  fitTextToWidth(nameEl, winMaxPx, winMinPx, 500);
}

function startWaitingReply(winner, deadlineAt, totalTimeoutSec) {
  showWinnerBase(winner);
  $('card').className = 'card';
  $('headerLabel').textContent = 'ПОБЕДИТЕЛЬ';
  $('statusBadge').classList.remove('hidden');
  $('replyBox').classList.add('hidden');
  $('progressWrap').classList.remove('hidden');

  const now = Date.now() + serverOffsetMs;
  const totalMs = Math.max(1000, totalTimeoutSec * 1000);
  const remainMs = Math.max(0, deadlineAt - now);
  const initialRatio = Math.max(0, Math.min(1, remainMs / totalMs));

  if (activeProgressDeadline !== deadlineAt) {
    activeProgressDeadline = deadlineAt;
    const bar = $('progressBar');
    bar.style.transition = 'none';
    bar.style.transform = `scaleX(${initialRatio})`;
    void bar.offsetWidth;
    bar.style.transition = `transform ${remainMs}ms linear`;
    bar.style.transform = 'scaleX(0)';
  }

  const updateText = () => {
    const cur = Date.now() + serverOffsetMs;
    const leftSec = Math.ceil(Math.max(0, deadlineAt - cur) / 1000);
    $('statusBadge').textContent = `ЖДЁМ ОТВЕТ: ${leftSec}С`;
  };

  updateText();
  clearCountdown();
  countdownTimer = setInterval(updateText, 250);
}

function showWinnerReplied(winner, messageText) {
  clearCountdown();
  activeProgressDeadline = null;
  showWinnerBase(winner);
  $('card').className = 'card state-replied';
  $('headerLabel').textContent = 'НА МЕСТЕ ✓';
  $('statusBadge').textContent = 'ПОДТВЕРЖДЕНО В ЧАТЕ';
  $('progressWrap').classList.remove('hidden');

  const bar = $('progressBar');
  bar.style.transition = 'none';
  bar.style.transform = 'scaleX(1)';

  if (messageText) {
    $('statusBadge').classList.add('hidden');
    $('replyText').textContent = messageText;
    $('replyBox').classList.remove('hidden');
    const [winReplyMaxPx, winReplyMinPx] = scaledFontBounds(68, 26, 84);
    fitTextToWidth($('winnerName'), winReplyMaxPx, winReplyMinPx, 500);
  } else {
    $('statusBadge').classList.remove('hidden');
    $('replyBox').classList.add('hidden');
  }
}

function showWinnerTimeout(winner) {
  clearCountdown();
  activeProgressDeadline = null;
  showWinnerBase(winner);
  $('card').className = 'card state-timeout';
  $('headerLabel').textContent = 'НЕТ ОТВЕТА';
  $('statusBadge').textContent = 'ВРЕМЯ ВЫШЛО';
  $('statusBadge').classList.remove('hidden');
  $('progressWrap').classList.add('hidden');
  $('replyBox').classList.add('hidden');
}

function applyLiveState(snapshot) {
  latestSnapshot = snapshot;
  const { config, giveaway } = snapshot;
  applyOverlayTheme(forcedOverlayTheme || config?.overlayTheme);
  applyOverlayAlign(config?.idleBannerAlign);
  const scaleRes = applyOverlayScale(config?.overlayScale, config?.overlayTextScale);
  if (typeof giveaway.serverNow === 'number') {
    serverOffsetMs = giveaway.serverNow - Date.now();
  }

  if (giveaway.phase === 'idle') {
    if (!testActive) {
      lastPhase = 'idle';
      showIdleBanner(snapshot);
    } else if (scaleRes.changed && !$('winnerSection').classList.contains('hidden')) {
      const hasReply = !$('replyBox').classList.contains('hidden');
      const [maxPx, minPx] = hasReply
        ? scaledFontBounds(68, 26, 84)
        : scaledFontBounds(76, 28, 96);
      fitTextToWidth($('winnerName'), maxPx, minPx, 500);
    }
    return;
  }

  if (testActive) {
    clearTestTimers();
  }

  if (giveaway.phase === 'rolling') {
    if (giveaway.rollId !== lastRollId || lastPhase !== 'rolling') {
      lastRollId = giveaway.rollId;
      lastPhase = 'rolling';
      const now = Date.now() + serverOffsetMs;
      const remainMs = Math.max(0, (giveaway.rollEndsAt || now) - now);
      startReel(
        giveaway.reelItems,
        giveaway.winningIndex,
        remainMs,
        giveaway.rollAnimation || config.rollAnimation || 'drum',
      );
    }
    return;
  }

  lastRollId = giveaway.rollId;
  lastPhase = giveaway.phase;

  if (giveaway.phase === 'waiting_reply' && giveaway.winner) {
    startWaitingReply(
      giveaway.winner,
      giveaway.replyDeadlineAt,
      config.responseTimeoutSec || 30,
    );
  } else if (giveaway.phase === 'winner_replied' && giveaway.winner) {
    const firstMsg = giveaway.winnerMessages?.[0]?.text || '';
    showWinnerReplied(giveaway.winner, firstMsg);
  } else if (giveaway.phase === 'winner_timeout' && giveaway.winner) {
    showWinnerTimeout(giveaway.winner);
  }
}

function runOverlayTest(payload) {
  clearTestTimers();
  testActive = true;
  $('testBadge').classList.remove('hidden');
  applyOverlayTheme(
    forcedOverlayTheme ||
      payload?.overlayTheme ||
      latestSnapshot?.config?.overlayTheme,
  );
  applyOverlayAlign(payload?.idleBannerAlign ?? latestSnapshot?.config?.idleBannerAlign);
  applyOverlayScale(
    payload?.overlayScale ?? latestSnapshot?.config?.overlayScale,
    payload?.overlayTextScale ?? latestSnapshot?.config?.overlayTextScale,
  );

  const rollMs = payload.rollDurationMs || 3500;
  const timeoutSec = payload.responseTimeoutSec || 30;
  startReel(
    payload.reelItems,
    payload.winningIndex,
    rollMs,
    payload.rollAnimation || latestSnapshot?.config?.rollAnimation || 'drum',
  );

  testTimers.push(
    setTimeout(() => {
      if (!testActive) return;
      const deadline = Date.now() + serverOffsetMs + timeoutSec * 1000;
      startWaitingReply(payload.winner, deadline, timeoutSec);
    }, rollMs),
  );

  testTimers.push(
    setTimeout(() => {
      if (!testActive) return;
      showWinnerReplied(payload.winner, payload.sampleReply || 'Я тут, спасибо!');
    }, rollMs + 4000),
  );

  testTimers.push(
    setTimeout(() => {
      if (!testActive) return;
      clearTestTimers();
      if (latestSnapshot && latestSnapshot.giveaway?.phase === 'idle') {
        showIdleBanner(latestSnapshot);
      } else {
        hideStage();
      }
    }, rollMs + 9000),
  );
}

function connectEvents() {
  const es = new EventSource('/api/events');
  es.addEventListener('state', (event) => {
    try {
      applyLiveState(JSON.parse(event.data));
    } catch {
      // Ignore malformed payload.
    }
  });
  es.addEventListener('overlay_test', (event) => {
    try {
      runOverlayTest(JSON.parse(event.data));
    } catch {
      // Ignore malformed payload.
    }
  });
}

function buildPreviewReel(winnerIndex = 24) {
  const winner = {
    ...PREVIEW_DEMO_USERS[0],
    userId: 'demo',
    badges: { broadcaster: false, moderator: false, vip: false, subscriber: true },
  };
  const reelItems = [];
  for (let i = 0; i < 30; i += 1) {
    if (i === winnerIndex) {
      reelItems.push(winner);
      continue;
    }
    let pick = PREVIEW_DEMO_USERS[(i * 3 + 1) % PREVIEW_DEMO_USERS.length];
    if (i > 0 && pick.login === reelItems[i - 1].login) {
      pick = PREVIEW_DEMO_USERS[(PREVIEW_DEMO_USERS.indexOf(pick) + 1) % PREVIEW_DEMO_USERS.length];
    }
    if (i === winnerIndex + 1 && pick.login === winner.login) {
      pick = PREVIEW_DEMO_USERS[(PREVIEW_DEMO_USERS.indexOf(pick) + 1) % PREVIEW_DEMO_USERS.length];
    }
    reelItems.push(pick);
  }
  return { winner, reelItems, winningIndex: winnerIndex };
}

function initPreviewMode() {
  applyOverlayTheme(forcedOverlayTheme || DEFAULT_OVERLAY_THEME);
  applyOverlayAlign('center');
  applyOverlayScale(100, 100);
  $('testBadge')?.classList.add('hidden');

  const demo = buildPreviewReel(24);
  const runPreviewRoll = (animation = 'drum', durationMs = 3200, theme) => {
    clearTestTimers();
    if (theme) applyOverlayTheme(theme);
    const ms = Math.max(800, Math.min(15000, Number(durationMs) || 3200));
    startReel(demo.reelItems, demo.winningIndex, ms, resolveAnimationName(animation));
    testTimers.push(
      setTimeout(() => {
        const deadline = Date.now() + serverOffsetMs + 30000;
        startWaitingReply(demo.winner, deadline, 30);
      }, ms),
    );
  };

  window.addEventListener('message', (event) => {
    if (event.origin && window.location?.origin && event.origin !== window.location.origin) {
      return;
    }
    const msg = event.data;
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'preview_theme' && msg.theme) {
      applyOverlayTheme(msg.theme);
    } else if (msg.type === 'preview_roll') {
      runPreviewRoll(msg.animation, msg.durationMs, msg.theme);
    } else if (msg.type === 'preview_phase') {
      clearTestTimers();
      if (msg.theme) applyOverlayTheme(msg.theme);
      if (msg.phase === 'waiting_reply') {
        startWaitingReply(demo.winner, Date.now() + serverOffsetMs + 24000, 30);
      } else if (msg.phase === 'winner_replied') {
        showWinnerReplied(demo.winner, 'Я тут, спасибо за розыгрыш!');
      } else if (msg.phase === 'winner_timeout') {
        showWinnerTimeout(demo.winner);
      } else {
        runPreviewRoll(msg.animation || 'drum', msg.durationMs || 3200, msg.theme);
      }
    }
  });

  // Auto-start a showcase roll when opened standalone
  if (window.parent === window) {
    runPreviewRoll('drum', 3200);
  } else {
    showWinnerReplied(demo.winner, 'Я тут, спасибо за розыгрыш!');
  }
}

globalThis.__bannerOverlay = {
  ROLL_ANIMATIONS,
  OVERLAY_THEMES,
  DEFAULT_OVERLAY_THEME,
  resolveAnimationName,
  resolveOverlayTheme,
  applyOverlayTheme,
  resolveBannerAlign,
  applyOverlayAlign,
  resolveOverlayScale,
  resolveOverlayTextScale,
  applyOverlayScale,
  buildExtendedDrumReel,
  normalizeBannerColor,
  parseBannerMarkup,
  parseBannerOverlayLines,
};

function refitVisibleOverlayText() {
  if (idleActive && latestSnapshot) {
    renderIdleSlide(latestSnapshot, false);
  } else if (!$('winnerSection')?.classList.contains('hidden')) {
    const hasReply = !$('replyBox')?.classList.contains('hidden');
    const [maxPx, minPx] = hasReply
      ? scaledFontBounds(68, 26, 84)
      : scaledFontBounds(76, 28, 96);
    fitTextToWidth($('winnerName'), maxPx, minPx, 500);
  }
}

if (!globalThis.__BANNER_TEST_MODE) {
  if (forcedOverlayTheme) {
    applyOverlayTheme(forcedOverlayTheme);
  }
  if (document.fonts?.ready) {
    document.fonts.ready.then(() => {
      refitVisibleOverlayText();
    });
  }

  window.addEventListener('resize', () => {
    if (resizeRefitRaf !== null) return;
    resizeRefitRaf = requestAnimationFrame(() => {
      resizeRefitRaf = null;
      refitVisibleOverlayText();
    });
  });

  if (isPreviewMode) {
    initPreviewMode();
  } else {
    connectEvents();
  }
}
