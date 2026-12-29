const $ = (id) => document.getElementById(id);

let currentState = null;
let settingsHydrated = false;
let timerInterval = null;
let toastTimer = null;
let serverOffsetMs = 0;
let lastSyncedBannerText = null;
let bannerDirty = false;
let savedBannerSelection = null;
let sizeSaveTimer = null;
let isDraggingSizeRange = false;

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
  const normColor = color && color !== '#ffffff' ? color : null;
  const last = line[line.length - 1];
  if (last && last.color === normColor) {
    last.text += text;
  } else {
    line.push({ text, color: normColor });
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

function serializeLinesToMarkup(lines) {
  if (!Array.isArray(lines) || lines.length === 0) return '';
  return lines
    .map((line) => {
      const merged = [];
      for (const seg of line || []) {
        if (!seg || !seg.text) continue;
        const color = seg.color ? normalizeBannerColor(seg.color) : null;
        appendBannerSegment(merged, seg.text, color);
      }
      return merged
        .map((seg) => (seg.color ? `[${seg.color}]${seg.text}[/]` : seg.text))
        .join('');
    })
    .join('\n');
}

function applyColorToLines(lines, startOffset, endOffset, color) {
  const safeStart = Math.max(0, Math.min(startOffset, endOffset));
  const safeEnd = Math.max(safeStart, endOffset);
  const rawNorm = color ? normalizeBannerColor(color) : null;
  const targetColor = rawNorm && rawNorm !== '#ffffff' ? rawNorm : null;

  let cursor = 0;
  return (lines || [[]]).map((line, lineIdx) => {
    if (lineIdx > 0) cursor += 1; // '\n' between lines
    const nextLine = [];
    for (const seg of line || []) {
      const text = seg?.text || '';
      const segColor = seg?.color ? normalizeBannerColor(seg.color) : null;
      const baseColor = segColor && segColor !== '#ffffff' ? segColor : null;
      const segStart = cursor;
      const segEnd = cursor + text.length;
      cursor = segEnd;

      if (!text) continue;
      if (safeEnd <= segStart || safeStart >= segEnd) {
        appendBannerSegment(nextLine, text, baseColor);
        continue;
      }

      const relStart = Math.max(0, safeStart - segStart);
      const relEnd = Math.min(text.length, safeEnd - segStart);
      if (relStart > 0) {
        appendBannerSegment(nextLine, text.slice(0, relStart), baseColor);
      }
      if (relEnd > relStart) {
        appendBannerSegment(nextLine, text.slice(relStart, relEnd), targetColor);
      }
      if (relEnd < text.length) {
        appendBannerSegment(nextLine, text.slice(relEnd), baseColor);
      }
    }
    return nextLine;
  });
}

function replaceTextInLines(lines, startOffset, endOffset, replacementText) {
  const safeStart = Math.max(0, Math.min(startOffset, endOffset));
  const safeEnd = Math.max(safeStart, endOffset);
  const replacement = typeof replacementText === 'string'
    ? replacementText.replace(/\r\n?/g, '\n')
    : '';
  const repParts = replacement.split('\n');

  const prefixLines = [[]];
  const suffixLines = [[]];
  let cursor = 0;

  const srcLines = Array.isArray(lines) && lines.length > 0 ? lines : [[]];
  for (let lineIdx = 0; lineIdx < srcLines.length; lineIdx += 1) {
    const line = srcLines[lineIdx] || [];
    if (lineIdx > 0) {
      const nlPos = cursor;
      cursor += 1;
      if (nlPos < safeStart) {
        prefixLines.push([]);
      } else if (nlPos >= safeEnd) {
        suffixLines.push([]);
      }
    }
    for (const seg of line) {
      const text = seg?.text || '';
      const segColor = seg?.color ? normalizeBannerColor(seg.color) : null;
      const baseColor = segColor && segColor !== '#ffffff' ? segColor : null;
      const segStart = cursor;
      const segEnd = cursor + text.length;
      cursor = segEnd;
      if (!text) continue;

      if (segStart < safeStart) {
        const before = text.slice(0, Math.min(text.length, safeStart - segStart));
        appendBannerSegment(prefixLines[prefixLines.length - 1], before, baseColor);
      }
      if (segEnd > safeEnd) {
        const afterStart = Math.max(0, safeEnd - segStart);
        const after = text.slice(afterStart);
        appendBannerSegment(suffixLines[suffixLines.length - 1], after, baseColor);
      }
    }
  }

  const result = prefixLines.slice(0, -1);
  const currentLine = [...prefixLines[prefixLines.length - 1]];
  if (repParts[0]) {
    appendBannerSegment(currentLine, repParts[0], null);
  }
  result.push(currentLine);

  for (let i = 1; i < repParts.length; i += 1) {
    const nextLine = [];
    if (repParts[i]) {
      appendBannerSegment(nextLine, repParts[i], null);
    }
    result.push(nextLine);
  }

  const lastResultLine = result[result.length - 1];
  for (const seg of suffixLines[0]) {
    appendBannerSegment(lastResultLine, seg.text, seg.color);
  }
  for (let i = 1; i < suffixLines.length; i += 1) {
    result.push(suffixLines[i]);
  }

  return result;
}

function stripBannerColors(lines) {
  return (lines || [[]]).map((line) => {
    const nextLine = [];
    for (const seg of line || []) {
      appendBannerSegment(nextLine, seg?.text || '', null);
    }
    return nextLine;
  });
}

function renderBannerEditor(editor, markup) {
  if (!editor) return;
  editor.textContent = '';
  if (!markup) return;

  const lines = parseBannerMarkup(markup);
  const frag = document.createDocumentFragment();
  for (const line of lines) {
    const div = document.createElement('div');
    if (!line || line.length === 0) {
      div.appendChild(document.createElement('br'));
    } else {
      for (const seg of line) {
        if (seg.color) {
          const span = document.createElement('span');
          span.style.color = seg.color;
          span.textContent = seg.text;
          div.appendChild(span);
        } else {
          div.appendChild(document.createTextNode(seg.text));
        }
      }
    }
    frag.appendChild(div);
  }
  editor.appendChild(frag);
}

function walkBannerEditor(editor, range = null) {
  const lines = [[]];
  let cursor = 0;
  let start = null;
  let end = null;
  let lineHasContent = false;

  const pushNewLine = () => {
    lines.push([]);
    cursor += 1;
    lineHasContent = false;
  };

  const checkBoundary = (container, offset) => {
    if (!range) return;
    if (container === range.startContainer && offset === range.startOffset && start === null) {
      start = cursor;
    }
    if (container === range.endContainer && offset === range.endOffset && end === null) {
      end = cursor;
    }
  };

  const isBlockTag = (node) => {
    if (!node || node.nodeType !== 1) return false;
    const tag = node.tagName;
    return tag === 'DIV' || tag === 'P';
  };

  const getElementColor = (node, inheritedColor) => {
    if (!node || node.nodeType !== 1) return inheritedColor;
    const rawColor = node.style?.color || node.getAttribute?.('color') || '';
    if (!rawColor) return inheritedColor;
    const norm = normalizeBannerColor(rawColor);
    if (!norm) return inheritedColor;
    return norm === '#ffffff' ? null : norm;
  };

  const isSentinelBr = (parent, index, insideBlock) => {
    if (!insideBlock) return false;
    const child = parent.childNodes[index];
    if (!child || child.nodeType !== 1 || child.tagName !== 'BR') return false;
    return index === parent.childNodes.length - 1;
  };

  const visitChildren = (parent, color, insideBlock) => {
    const children = parent.childNodes;
    for (let i = 0; i < children.length; i += 1) {
      checkBoundary(parent, i);
      const child = children[i];

      if (child.nodeType === 3) {
        const text = child.nodeValue || '';
        if (range) {
          if (child === range.startContainer && start === null) {
            start = cursor + range.startOffset;
          }
          if (child === range.endContainer && end === null) {
            end = cursor + range.endOffset;
          }
        }
        if (text) {
          const parts = text.split('\n');
          for (let p = 0; p < parts.length; p += 1) {
            if (p > 0) pushNewLine();
            if (parts[p]) {
              appendBannerSegment(lines[lines.length - 1], parts[p], color);
              cursor += parts[p].length;
              lineHasContent = true;
            }
          }
        }
      } else if (child.nodeType === 1) {
        const tag = child.tagName;
        if (tag === 'BR') {
          if (!isSentinelBr(parent, i, insideBlock)) {
            pushNewLine();
          }
        } else if (isBlockTag(child)) {
          if (lines.length > 1 || lineHasContent || i > 0) {
            pushNewLine();
          }
          const blockColor = getElementColor(child, color);
          visitChildren(child, blockColor, true);
        } else {
          const nextColor = getElementColor(child, color);
          visitChildren(child, nextColor, insideBlock);
        }
      }
    }
    checkBoundary(parent, children.length);
  };

  if (editor) {
    visitChildren(editor, null, false);
  }

  return { lines, start, end };
}

function extractEditorLines(editor) {
  return walkBannerEditor(editor, null).lines;
}

function getEditorSelectionOffsets(editor) {
  if (!editor) return null;
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return null;
  const range = sel.getRangeAt(0);
  if (!editor.contains(range.startContainer) || !editor.contains(range.endContainer)) {
    return null;
  }
  const { start, end } = walkBannerEditor(editor, range);
  if (start === null || end === null) return null;
  return {
    start: Math.min(start, end),
    end: Math.max(start, end),
  };
}

function restoreEditorSelection(editor, startOffset, endOffset) {
  if (!editor) return;
  const safeStart = Math.max(0, Math.min(startOffset, endOffset));
  const safeEnd = Math.max(safeStart, endOffset);
  let cursor = 0;
  let startNode = null;
  let startPos = 0;
  let endNode = null;
  let endPos = 0;

  const setIfMatched = (node, pos, localStart, localEnd) => {
    if (startNode === null && safeStart >= localStart && safeStart <= localEnd) {
      startNode = node;
      startPos = pos + (safeStart - localStart);
    }
    if (endNode === null && safeEnd >= localStart && safeEnd <= localEnd) {
      endNode = node;
      endPos = pos + (safeEnd - localStart);
    }
  };

  const divs = Array.from(editor.childNodes).filter(
    (n) => n.nodeType === 1 && n.tagName === 'DIV',
  );

  if (divs.length === 0) {
    const sel = window.getSelection();
    if (!sel) return;
    const range = document.createRange();
    range.selectNodeContents(editor);
    range.collapse(true);
    sel.removeAllRanges();
    sel.addRange(range);
    return;
  }

  for (let i = 0; i < divs.length; i += 1) {
    if (i > 0) {
      cursor += 1;
    }
    const div = divs[i];
    const hasOnlyBr =
      div.childNodes.length === 1 &&
      div.childNodes[0].nodeType === 1 &&
      div.childNodes[0].tagName === 'BR';
    if (hasOnlyBr) {
      if (startNode === null && safeStart <= cursor) {
        startNode = div;
        startPos = 0;
      }
      if (endNode === null && safeEnd <= cursor) {
        endNode = div;
        endPos = 0;
      }
      continue;
    }

    const walker = document.createTreeWalker(div, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      const len = (node.nodeValue || '').length;
      setIfMatched(node, 0, cursor, cursor + len);
      cursor += len;
    }
  }

  if (startNode === null) {
    const lastDiv = divs[divs.length - 1];
    startNode = lastDiv;
    startPos = lastDiv.childNodes.length;
  }
  if (endNode === null) {
    const lastDiv = divs[divs.length - 1];
    endNode = lastDiv;
    endPos = lastDiv.childNodes.length;
  }

  const sel = window.getSelection();
  if (!sel) return;
  const range = document.createRange();
  try {
    range.setStart(startNode, startPos);
    range.setEnd(endNode, endPos);
    sel.removeAllRanges();
    sel.addRange(range);
  } catch {
    // Ignore invalid range restoration
  }
}

function getSelectionColor(lines, sel) {
  if (!sel) return null;
  let cursor = 0;
  const targetStart = sel.start;
  const targetEnd = sel.end;
  const colors = new Set();

  for (let lineIdx = 0; lineIdx < lines.length; lineIdx += 1) {
    if (lineIdx > 0) cursor += 1;
    for (const seg of lines[lineIdx] || []) {
      const text = seg.text || '';
      const segStart = cursor;
      const segEnd = cursor + text.length;
      cursor = segEnd;
      if (!text) continue;

      if (targetStart === targetEnd) {
        if (targetStart >= segStart && targetStart <= segEnd) {
          return seg.color || null;
        }
      } else if (segEnd > targetStart && segStart < targetEnd) {
        colors.add(seg.color || null);
      }
    }
  }

  if (colors.size === 1) {
    return colors.values().next().value;
  }
  return undefined;
}

function setBannerDirty(dirty) {
  bannerDirty = Boolean(dirty);
  const btn = $('saveBannerBtn');
  if (btn) {
    btn.classList.toggle('is-dirty', bannerDirty);
  }
}

function updateActiveSwatchState(overrideSel = undefined) {
  const editor = $('idleBannerEditor');
  if (!editor) return;
  const sel = overrideSel !== undefined ? overrideSel : getEditorSelectionOffsets(editor);
  const color = sel ? getSelectionColor(extractEditorLines(editor), sel) : undefined;
  const norm = color === null ? '' : typeof color === 'string' ? color.toLowerCase() : null;

  for (const btn of document.querySelectorAll('.color-swatch')) {
    const swatchColor = (btn.dataset.color || '').toLowerCase();
    btn.classList.toggle('is-active', norm !== null && swatchColor === norm);
  }

  const picker = $('bannerCustomColorInput');
  if (picker && color && /^#[0-9a-f]{6}$/i.test(color)) {
    picker.value = color.toLowerCase();
  }
}

function cleanupEmptyBannerEditor(editor) {
  if (!editor) return;
  if (editor.textContent.length > 0) return;
  const childCount = editor.childNodes.length;
  if (childCount === 0) return;
  if (
    childCount === 1 &&
    editor.childNodes[0].nodeType === 1 &&
    (editor.childNodes[0].tagName === 'BR' ||
      (editor.childNodes[0].tagName === 'DIV' &&
        editor.childNodes[0].childNodes.length <= 1))
  ) {
    editor.textContent = '';
  }
}

function applyBannerColor(color, { save = false, toastMessage = 'Цвет обновлён' } = {}) {
  const editor = $('idleBannerEditor');
  if (!editor) return false;
  const sel = getEditorSelectionOffsets(editor) || savedBannerSelection;
  if (!sel || sel.end <= sel.start) {
    showToast('Выделите часть текста в баннере, чтобы изменить цвет');
    return false;
  }

  const lines = extractEditorLines(editor);
  const nextLines = applyColorToLines(lines, sel.start, sel.end, color);
  const nextMarkup = serializeLinesToMarkup(nextLines);
  renderBannerEditor(editor, nextMarkup);
  savedBannerSelection = { start: sel.start, end: sel.end };
  restoreEditorSelection(editor, sel.start, sel.end);
  setBannerDirty(true);
  updateActiveSwatchState(savedBannerSelection);

  if (save) {
    saveBannerConfig(toastMessage);
  }
  return true;
}

function ensureReadableColor(hex) {
  if (typeof hex !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(hex)) {
    return '#d8b4fe';
  }
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  if (lum >= 0.48) return hex;
  const mix = 0.55;
  const nr = Math.round(r + (255 - r) * mix);
  const ng = Math.round(g + (255 - g) * mix);
  const nb = Math.round(b + (255 - b) * mix);
  return `rgb(${nr}, ${ng}, ${nb})`;
}

function showToast(message) {
  const el = $('toast');
  el.textContent = message;
  el.classList.remove('hidden');
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.classList.add('hidden');
  }, 2400);
}

async function api(path, options = {}) {
  const res = await fetch(path, {
    headers: options.body ? { 'Content-Type': 'application/json' } : undefined,
    ...options,
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  if (!res.ok) {
    throw new Error(data?.error || `HTTP ${res.status}`);
  }
  return data;
}

function formatTime(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  return d.toLocaleTimeString('ru-RU', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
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

function stopTimerLoop() {
  if (timerInterval) {
    clearInterval(timerInterval);
    timerInterval = null;
  }
}

function updateTimerDisplay() {
  if (!currentState) return;
  const g = currentState.giveaway;
  if (g.phase !== 'waiting_reply' || !g.replyDeadlineAt) {
    stopTimerLoop();
    return;
  }
  const now = Date.now() + serverOffsetMs;
  const totalMs = Math.max(1000, (currentState.config.responseTimeoutSec || 30) * 1000);
  const remainMs = Math.max(0, g.replyDeadlineAt - now);
  const remainSec = Math.ceil(remainMs / 1000);
  const ratio = Math.max(0, Math.min(1, remainMs / totalMs));

  $('winnerTimerText').textContent = `Ждём ответ: ${remainSec}с`;
  $('winnerTimerBar').style.transform = `scaleX(${ratio})`;
  $('winnerPhaseBadge').textContent = `Ждём ответ (${remainSec}с)`;
}

function renderIrcStatus(irc) {
  const pill = $('ircStatusPill');
  const text = $('ircStatusText');
  const banner = $('ircErrorBanner');

  pill.className = `status-pill status-${irc.status || 'idle'}`;
  const modeLabel = irc.authenticated ? 'Чтение + Чат' : 'Только чтение';

  if (irc.status === 'connected') {
    text.textContent = `#${irc.channel} • ${modeLabel}`;
  } else if (irc.status === 'connecting') {
    text.textContent = `Подключение к #${irc.channel}...`;
  } else if (irc.status === 'reconnecting') {
    text.textContent = 'Переподключение...';
  } else if (irc.status === 'auth_error') {
    text.textContent = 'Ошибка OAuth';
  } else {
    text.textContent = 'Канал не задан';
  }

  if (irc.lastError) {
    banner.textContent = irc.lastError;
    banner.classList.remove('hidden');
  } else {
    banner.classList.add('hidden');
  }
}

function renderWinner(g) {
  const card = $('winnerCard');
  if (g.phase === 'idle' || !g.winner) {
    card.classList.add('hidden');
    stopTimerLoop();
    return;
  }

  card.classList.remove('hidden');
  card.classList.toggle('is-replied', g.phase === 'winner_replied');
  card.classList.toggle('is-timeout', g.phase === 'winner_timeout');

  const nameEl = $('winnerName');
  nameEl.textContent = g.winner.displayName || g.winner.login;
  nameEl.style.color = ensureReadableColor(g.winner.color);

  const badgesEl = $('winnerBadges');
  badgesEl.textContent = '';
  badgesEl.appendChild(createBadgeElements(g.winner.badges));

  const badge = $('winnerPhaseBadge');
  badge.className = 'phase-badge';
  const timerRow = $('winnerTimerRow');

  if (g.phase === 'rolling') {
    badge.textContent = 'Крутим рулетку...';
    timerRow.classList.add('hidden');
    stopTimerLoop();
  } else if (g.phase === 'waiting_reply') {
    timerRow.classList.remove('hidden');
    updateTimerDisplay();
    if (!timerInterval) {
      timerInterval = setInterval(updateTimerDisplay, 200);
    }
  } else if (g.phase === 'winner_replied') {
    badge.classList.add('phase-replied');
    badge.textContent = 'Победитель на месте! ✓';
    timerRow.classList.add('hidden');
    stopTimerLoop();
  } else if (g.phase === 'winner_timeout') {
    badge.classList.add('phase-timeout');
    badge.textContent = 'Время вышло — нет ответа';
    timerRow.classList.add('hidden');
    stopTimerLoop();
  }

  const noteEl = $('chatAnnounceNote');
  if (g.lastChatAnnouncement) {
    noteEl.classList.remove('hidden');
    if (g.lastChatAnnouncement.sent) {
      noteEl.classList.add('is-sent');
      noteEl.textContent = '✓ Сообщение о победителе отправлено в чат Twitch';
    } else {
      noteEl.classList.remove('is-sent');
      noteEl.textContent = `В чат не отправлено: ${g.lastChatAnnouncement.reason || 'недоступно'}`;
    }
  } else {
    noteEl.classList.add('hidden');
  }

  const msgList = $('winnerMessagesList');
  msgList.textContent = '';
  if (!g.winnerMessages || g.winnerMessages.length === 0) {
    const empty = document.createElement('li');
    empty.className = 'message-item';
    empty.style.color = '#a1a1aa';
    empty.textContent =
      g.phase === 'rolling'
        ? 'Ожидание завершения прокрутки...'
        : 'Сообщений пока нет.';
    msgList.appendChild(empty);
  } else {
    for (const m of g.winnerMessages) {
      const li = document.createElement('li');
      li.className = 'message-item';
      const time = document.createElement('span');
      time.className = 'message-time';
      time.textContent = formatTime(m.timestamp);
      const txt = document.createElement('span');
      txt.textContent = m.text;
      li.appendChild(time);
      li.appendChild(txt);
      msgList.appendChild(li);
    }
    msgList.scrollTop = msgList.scrollHeight;
  }
}

function renderParticipants(g) {
  const query = $('searchInput').value.trim().toLowerCase();
  const list = $('participantsList');
  const empty = $('participantsEmpty');

  const excludedCount = g.participantCount - g.eligibleCount;
  $('participantsCountText').textContent = `${g.eligibleCount}`;
  const excludedChip = $('excludedCountText');
  if (excludedCount > 0) {
    excludedChip.textContent = `исключено: ${excludedCount}`;
    excludedChip.classList.remove('hidden');
  } else {
    excludedChip.classList.add('hidden');
  }

  const filtered = (g.participants || []).filter((p) => {
    if (!query) return true;
    return (
      (p.displayName || '').toLowerCase().includes(query) ||
      (p.login || '').toLowerCase().includes(query)
    );
  });

  list.textContent = '';
  if (filtered.length === 0) {
    empty.classList.remove('hidden');
    empty.textContent =
      g.participantCount === 0
        ? 'Пока нет участников. Нажмите «Начать сбор», чтобы бот начал ловить кодовое слово в чате.'
        : 'По запросу ничего не найдено.';
    return;
  }

  empty.classList.add('hidden');
  const frag = document.createDocumentFragment();
  for (const p of filtered) {
    const li = document.createElement('li');
    li.className = p.excluded ? 'participant-row is-excluded' : 'participant-row';

    const info = document.createElement('div');
    info.className = 'participant-info';

    const name = document.createElement('span');
    name.className = 'participant-name';
    name.textContent = p.displayName || p.login;
    name.style.color = ensureReadableColor(p.color);
    info.appendChild(name);
    info.appendChild(createBadgeElements(p.badges));

    if (p.excluded) {
      const ex = document.createElement('span');
      ex.className = 'excluded-tag';
      ex.textContent = 'исключён';
      info.appendChild(ex);
    }

    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'remove-btn';
    del.title = 'Удалить участника';
    del.textContent = '×';
    del.addEventListener('click', async () => {
      try {
        await api(`/api/giveaway/participants/${encodeURIComponent(p.key)}`, {
          method: 'DELETE',
        });
      } catch (err) {
        showToast(err.message);
      }
    });

    li.appendChild(info);
    li.appendChild(del);
    frag.appendChild(li);
  }
  list.appendChild(frag);
}

function updateOverlaySizeDisplay(overlayScalePct) {
  const pct = Number.isFinite(Number(overlayScalePct))
    ? Math.min(250, Math.max(40, Math.round(Number(overlayScalePct))))
    : 100;
  const w = Math.round((640 * pct) / 100);
  const h = Math.round((300 * pct) / 100);
  const dim = `${w}×${h}`;

  const badge = $('overlayPixelSizeBadge');
  if (badge) badge.textContent = dim;

  const urlLabel = $('overlayUrlLabel');
  if (urlLabel) urlLabel.textContent = `Оверлей (Браузер, ${dim})`;

  const hint = $('overlaySizeHint');
  if (hint) {
    if (pct > 100) {
      hint.textContent = `При масштабе ${pct}% увеличьте размер источника в OBS минимум до ${dim}, чтобы края не обрезались.`;
    } else {
      hint.textContent = 'Изменения сразу применяются в OBS. Базовый размер источника: 640×300.';
    }
  }
}

async function saveOverlaySizeConfig({ overlayScale, overlayTextScale, toastMessage } = {}) {
  const payload = {};
  if (Number.isFinite(overlayScale)) payload.overlayScale = overlayScale;
  if (Number.isFinite(overlayTextScale)) payload.overlayTextScale = overlayTextScale;
  if (Object.keys(payload).length === 0) return;

  try {
    await api('/api/config', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    if (toastMessage) {
      showToast(toastMessage);
    }
  } catch (err) {
    showToast(err.message);
  }
}

function hydrateInputs(cfg, force = false) {
  const origin = window.location.origin;
  $('dockUrlInput').value = `${origin}/`;
  $('overlayUrlInput').value = `${origin}/overlay`;

  if (force || document.activeElement !== $('channelInput')) {
    $('channelInput').value = cfg.channel || '';
  }
  if (force || document.activeElement !== $('keywordInput')) {
    $('keywordInput').value = cfg.keyword || '';
  }
  if (force || document.activeElement !== $('matchModeSelect')) {
    $('matchModeSelect').value = cfg.matchMode || 'exact';
  }
  const rollAnimSelect = $('rollAnimationSelect');
  if (rollAnimSelect && (force || document.activeElement !== rollAnimSelect)) {
    rollAnimSelect.value = cfg.rollAnimation || 'drum';
  }
  const overlayThemeSelect = $('overlayThemeSelect');
  if (
    overlayThemeSelect &&
    (force || document.activeElement !== overlayThemeSelect)
  ) {
    overlayThemeSelect.value = cfg.overlayTheme || 'obs_glass';
  }
  const formattedRollSec = String(((cfg.rollDurationMs ?? 3500) / 1000).toFixed(1));
  const quickRollDurationInput = $('quickRollDurationInput');
  if (
    quickRollDurationInput &&
    (force || document.activeElement !== quickRollDurationInput)
  ) {
    quickRollDurationInput.value = formattedRollSec;
  }
  const rollDurationInput = $('rollDurationInput');
  if (
    rollDurationInput &&
    (force || !settingsHydrated || document.activeElement !== rollDurationInput)
  ) {
    rollDurationInput.value = formattedRollSec;
  }

  const overlayScaleVal = Math.min(250, Math.max(40, Math.round(cfg.overlayScale ?? 100)));
  const overlayTextScaleVal = Math.min(200, Math.max(50, Math.round(cfg.overlayTextScale ?? 100)));
  const scaleRange = $('overlayScaleRange');
  const scaleInput = $('overlayScaleInput');
  const textScaleRange = $('overlayTextScaleRange');
  const textScaleInput = $('overlayTextScaleInput');

  const editingScale =
    isDraggingSizeRange ||
    document.activeElement === scaleRange ||
    document.activeElement === scaleInput;
  const editingTextScale =
    isDraggingSizeRange ||
    document.activeElement === textScaleRange ||
    document.activeElement === textScaleInput;

  if (force || !editingScale) {
    if (scaleRange) scaleRange.value = String(overlayScaleVal);
    if (scaleInput) scaleInput.value = String(overlayScaleVal);
    updateOverlaySizeDisplay(overlayScaleVal);
  }
  if (force || !editingTextScale) {
    if (textScaleRange) textScaleRange.value = String(overlayTextScaleVal);
    if (textScaleInput) textScaleInput.value = String(overlayTextScaleVal);
  }

  $('idleBannerEnabledCheckbox').checked = Boolean(cfg.idleBannerEnabled);
  const showLast = cfg.idleBannerShowLast !== false;
  $('idleBannerShowLastCheckbox').checked = showLast;
  const editor = $('idleBannerEditor');
  const serverBannerText = typeof cfg.idleBannerText === 'string' ? cfg.idleBannerText : '';
  const editorFocused = document.activeElement === editor;
  if (
    force ||
    lastSyncedBannerText === null ||
    (!editorFocused && !bannerDirty && serverBannerText !== lastSyncedBannerText)
  ) {
    renderBannerEditor(editor, serverBannerText);
    lastSyncedBannerText = serverBannerText;
    setBannerDirty(false);
  }
  if (force || document.activeElement !== $('idleBannerIntervalInput')) {
    $('idleBannerIntervalInput').value = String(cfg.idleBannerIntervalSec ?? 30);
  }
  if (force || document.activeElement !== $('idleBannerLastDurationInput')) {
    $('idleBannerLastDurationInput').value = String(cfg.idleBannerLastDurationSec ?? 6);
  }
  if (force || document.activeElement !== $('idleBannerAlignSelect')) {
    $('idleBannerAlignSelect').value = cfg.idleBannerAlign || 'left';
  }
  $('idleBannerIntervalInput').disabled = !showLast;
  $('idleBannerLastDurationInput').disabled = !showLast;

  if (force || !settingsHydrated) {
    $('responseTimeoutInput').value = String(cfg.responseTimeoutSec ?? 30);
    $('resultDisplaySecInput').value = String(cfg.resultDisplaySec ?? 30);
    $('autoStartCollectingCheckbox').checked = cfg.autoStartCollecting !== false;
    $('rollDurationInput').value = formattedRollSec;
    $('announceInChatCheckbox').checked = Boolean(cfg.announceInChat);
    $('botUsernameInput').value = cfg.botUsername || '';
    $('announceTemplateInput').value = cfg.announceTemplate || '';
    $('ignoredUsersInput').value = (cfg.ignoredUsers || []).join('\n');
    settingsHydrated = true;
  }

  $('tokenStatusBadge').classList.toggle('hidden', !cfg.hasOAuthToken);
  $('clearTokenBtn').classList.toggle('hidden', !cfg.hasOAuthToken);
}

function renderState(snapshot) {
  currentState = snapshot;
  const { config, irc, giveaway } = snapshot;

  if (typeof giveaway.serverNow === 'number') {
    serverOffsetMs = giveaway.serverNow - Date.now();
  }

  renderIrcStatus(irc);
  hydrateInputs(config);

  const collectBtn = $('toggleCollectBtn');
  collectBtn.classList.toggle('is-active', giveaway.collecting);
  $('collectDot').classList.toggle('hidden', !giveaway.collecting);
  $('toggleCollectText').textContent = giveaway.collecting
    ? 'Остановить сбор'
    : 'Начать сбор';

  $('rollCountBadge').textContent = String(giveaway.eligibleCount);
  $('rollBtn').disabled = giveaway.eligibleCount === 0;
  $('rerollBtn').disabled = giveaway.participantCount === 0;
  $('hideBtn').disabled = giveaway.phase === 'idle';
  $('hideBtn').textContent = config.idleBannerEnabled ? 'Скрыть итог' : 'Скрыть оверлей';

  renderWinner(giveaway);
  renderParticipants(giveaway);
}

async function saveQuickConfig() {
  try {
    await api('/api/config', {
      method: 'POST',
      body: JSON.stringify({
        channel: $('channelInput').value,
        keyword: $('keywordInput').value,
        matchMode: $('matchModeSelect').value,
      }),
    });
    showToast('Настройки канала и слова сохранены');
  } catch (err) {
    showToast(err.message);
  }
}

async function saveBannerConfig(toastMessage = 'Баннер обновлён') {
  const intervalVal = parseInt($('idleBannerIntervalInput').value, 10);
  const durationVal = parseInt($('idleBannerLastDurationInput').value, 10);
  const editor = $('idleBannerEditor');
  const serializedText = serializeLinesToMarkup(extractEditorLines(editor));
  try {
    await api('/api/config', {
      method: 'POST',
      body: JSON.stringify({
        idleBannerEnabled: $('idleBannerEnabledCheckbox').checked,
        idleBannerText: serializedText,
        idleBannerIntervalSec: Number.isFinite(intervalVal) ? intervalVal : 30,
        idleBannerLastDurationSec: Number.isFinite(durationVal) ? durationVal : 6,
        idleBannerShowLast: $('idleBannerShowLastCheckbox').checked,
        idleBannerAlign: $('idleBannerAlignSelect').value,
      }),
    });
    lastSyncedBannerText = serializedText;
    setBannerDirty(false);
    showToast(toastMessage);
  } catch (err) {
    showToast(err.message);
  }
}

function bindEvents() {
  $('connectBtn').addEventListener('click', saveQuickConfig);
  $('channelInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') saveQuickConfig();
  });
  $('keywordInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') saveQuickConfig();
  });
  $('keywordInput').addEventListener('change', saveQuickConfig);
  $('matchModeSelect').addEventListener('change', saveQuickConfig);

  $('saveBannerBtn').addEventListener('click', () => {
    saveBannerConfig('Баннер обновлён');
  });
  $('idleBannerEnabledCheckbox').addEventListener('change', () => {
    const enabled = $('idleBannerEnabledCheckbox').checked;
    saveBannerConfig(enabled ? 'Баннер включён' : 'Баннер скрыт');
  });
  $('idleBannerShowLastCheckbox').addEventListener('change', () => {
    const showLast = $('idleBannerShowLastCheckbox').checked;
    $('idleBannerIntervalInput').disabled = !showLast;
    $('idleBannerLastDurationInput').disabled = !showLast;
    saveBannerConfig('Настройки чередования сохранены');
  });
  $('idleBannerIntervalInput').addEventListener('change', () => {
    saveBannerConfig('Тайминг баннера сохранён');
  });
  $('idleBannerLastDurationInput').addEventListener('change', () => {
    saveBannerConfig('Тайминг баннера сохранён');
  });
  $('idleBannerAlignSelect').addEventListener('change', () => {
    saveBannerConfig('Выравнивание сохранено');
  });
  const bannerEditor = $('idleBannerEditor');
  document.addEventListener('selectionchange', () => {
    const sel = getEditorSelectionOffsets(bannerEditor);
    if (sel) {
      savedBannerSelection = sel;
      updateActiveSwatchState(sel);
    }
  });

  bannerEditor.addEventListener('input', () => {
    cleanupEmptyBannerEditor(bannerEditor);
    setBannerDirty(true);
    const sel = getEditorSelectionOffsets(bannerEditor);
    if (sel) {
      savedBannerSelection = sel;
      updateActiveSwatchState(sel);
    }
  });

  bannerEditor.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      saveBannerConfig('Баннер обновлён');
    }
  });

  bannerEditor.addEventListener('paste', (e) => {
    e.preventDefault();
    const text = (e.clipboardData?.getData('text/plain') || '').replace(/\r\n?/g, '\n');
    const sel = getEditorSelectionOffsets(bannerEditor) ||
      savedBannerSelection || { start: 0, end: 0 };
    const lines = extractEditorLines(bannerEditor);
    const nextLines = replaceTextInLines(lines, sel.start, sel.end, text);
    const nextMarkup = serializeLinesToMarkup(nextLines);
    renderBannerEditor(bannerEditor, nextMarkup);
    const caret = sel.start + text.length;
    savedBannerSelection = { start: caret, end: caret };
    restoreEditorSelection(bannerEditor, caret, caret);
    setBannerDirty(true);
    updateActiveSwatchState(savedBannerSelection);
  });

  bannerEditor.addEventListener('drop', (e) => {
    e.preventDefault();
  });

  for (const btn of document.querySelectorAll('.color-swatch')) {
    btn.addEventListener('mousedown', (e) => {
      e.preventDefault();
    });
    btn.addEventListener('click', () => {
      const color = btn.dataset.color || null;
      applyBannerColor(color, { save: true, toastMessage: 'Цвет обновлён' });
    });
  }

  const customColorInput = $('bannerCustomColorInput');
  customColorInput.addEventListener('click', (e) => {
    const sel = getEditorSelectionOffsets(bannerEditor) || savedBannerSelection;
    if (!sel || sel.end <= sel.start) {
      e.preventDefault();
      showToast('Выделите часть текста в баннере, чтобы выбрать цвет');
    }
  });
  customColorInput.addEventListener('input', () => {
    applyBannerColor(customColorInput.value, { save: false });
  });
  customColorInput.addEventListener('change', () => {
    applyBannerColor(customColorInput.value, { save: true, toastMessage: 'Цвет обновлён' });
  });

  const clearColorsBtn = $('bannerClearColorsBtn');
  clearColorsBtn.addEventListener('mousedown', (e) => {
    e.preventDefault();
  });
  clearColorsBtn.addEventListener('click', () => {
    const sel = getEditorSelectionOffsets(bannerEditor) || savedBannerSelection;
    if (sel && sel.end > sel.start) {
      applyBannerColor(null, { save: true, toastMessage: 'Цвета сброшены' });
      return;
    }
    const lines = stripBannerColors(extractEditorLines(bannerEditor));
    const nextMarkup = serializeLinesToMarkup(lines);
    renderBannerEditor(bannerEditor, nextMarkup);
    setBannerDirty(true);
    updateActiveSwatchState();
    saveBannerConfig('Цвета сброшены');
  });

  $('toggleCollectBtn').addEventListener('click', async () => {
    if (!currentState) return;
    try {
      const path = currentState.giveaway.collecting
        ? '/api/giveaway/stop'
        : '/api/giveaway/start';
      await api(path, { method: 'POST' });
    } catch (err) {
      showToast(err.message);
    }
  });

  $('rollBtn').addEventListener('click', async () => {
    try {
      await api('/api/giveaway/roll', { method: 'POST' });
    } catch (err) {
      showToast(err.message);
    }
  });

  $('rerollBtn').addEventListener('click', async () => {
    try {
      await api('/api/giveaway/reroll', { method: 'POST' });
    } catch (err) {
      showToast(err.message);
    }
  });

  $('hideBtn').addEventListener('click', async () => {
    try {
      await api('/api/giveaway/hide', { method: 'POST' });
    } catch (err) {
      showToast(err.message);
    }
  });

  $('clearBtn').addEventListener('click', async () => {
    try {
      await api('/api/giveaway/clear', { method: 'POST' });
      showToast('Список участников очищен');
    } catch (err) {
      showToast(err.message);
    }
  });

  $('quickTestBtn').addEventListener('click', async () => {
    try {
      const animation = $('rollAnimationSelect')?.value;
      const theme = $('overlayThemeSelect')?.value;
      const body = {};
      if (animation) body.animation = animation;
      if (theme) body.theme = theme;
      await api('/api/overlay/test', {
        method: 'POST',
        body: JSON.stringify(body),
      });
      showToast('Запущен тест оверлея');
    } catch (err) {
      showToast(err.message);
    }
  });

  const overlayThemeSelect = $('overlayThemeSelect');
  if (overlayThemeSelect) {
    overlayThemeSelect.addEventListener('change', async () => {
      const selectedOption =
        overlayThemeSelect.options[overlayThemeSelect.selectedIndex];
      const label = selectedOption
        ? selectedOption.textContent
        : overlayThemeSelect.value;
      try {
        await api('/api/config', {
          method: 'POST',
          body: JSON.stringify({ overlayTheme: overlayThemeSelect.value }),
        });
        showToast(`Дизайн: ${label}`);
      } catch (err) {
        showToast(err.message);
      }
    });
  }

  const rollAnimSelect = $('rollAnimationSelect');
  if (rollAnimSelect) {
    rollAnimSelect.addEventListener('change', async () => {
      const selectedOption = rollAnimSelect.options[rollAnimSelect.selectedIndex];
      const label = selectedOption ? selectedOption.textContent : rollAnimSelect.value;
      try {
        await api('/api/config', {
          method: 'POST',
          body: JSON.stringify({ rollAnimation: rollAnimSelect.value }),
        });
        showToast(`Анимация: ${label}`);
      } catch (err) {
        showToast(err.message);
      }
    });
  }

  const quickRollDurationInput = $('quickRollDurationInput');
  if (quickRollDurationInput) {
    const commitQuickRollDuration = async () => {
      const raw = parseFloat(quickRollDurationInput.value);
      const sec = Number.isFinite(raw) ? Math.min(120, Math.max(1, raw)) : 3.5;
      const formatted = sec.toFixed(1);
      quickRollDurationInput.value = formatted;
      if ($('rollDurationInput')) {
        $('rollDurationInput').value = formatted;
      }
      try {
        await api('/api/config', {
          method: 'POST',
          body: JSON.stringify({ rollDurationMs: Math.round(sec * 1000) }),
        });
        showToast(`Прокрутка: ${sec % 1 === 0 ? sec.toFixed(0) : formatted} сек.`);
      } catch (err) {
        showToast(err.message);
      }
    };
    quickRollDurationInput.addEventListener('change', commitQuickRollDuration);
    quickRollDurationInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        quickRollDurationInput.blur();
      }
    });
  }

  const clampScale = (val, min, max, fallback) => {
    const num = Number(val);
    if (!Number.isFinite(num)) return fallback;
    return Math.min(max, Math.max(min, Math.round(num)));
  };

  const scheduleSizeSave = (patch) => {
    if (sizeSaveTimer) clearTimeout(sizeSaveTimer);
    sizeSaveTimer = setTimeout(() => {
      sizeSaveTimer = null;
      saveOverlaySizeConfig(patch);
    }, 120);
  };

  const bindSizePair = (rangeId, inputId, key, min, max, isOverlayScale) => {
    const rangeEl = $(rangeId);
    const numEl = $(inputId);
    if (!rangeEl || !numEl) return;

    const endDrag = () => {
      if (!isDraggingSizeRange) return;
      isDraggingSizeRange = false;
      if (sizeSaveTimer) {
        clearTimeout(sizeSaveTimer);
        sizeSaveTimer = null;
      }
      const val = clampScale(rangeEl.value, min, max, 100);
      rangeEl.value = String(val);
      numEl.value = String(val);
      if (isOverlayScale) updateOverlaySizeDisplay(val);
      saveOverlaySizeConfig({ [key]: val });
    };

    rangeEl.addEventListener('pointerdown', () => {
      isDraggingSizeRange = true;
    });
    rangeEl.addEventListener('mousedown', () => {
      isDraggingSizeRange = true;
    });
    rangeEl.addEventListener('input', () => {
      const val = clampScale(rangeEl.value, min, max, 100);
      numEl.value = String(val);
      if (isOverlayScale) updateOverlaySizeDisplay(val);
      scheduleSizeSave({ [key]: val });
    });
    rangeEl.addEventListener('change', endDrag);
    rangeEl.addEventListener('pointerup', endDrag);

    numEl.addEventListener('input', () => {
      const parsed = Number(numEl.value);
      if (!Number.isFinite(parsed)) return;
      const clamped = clampScale(parsed, min, max, 100);
      rangeEl.value = String(clamped);
      if (isOverlayScale) updateOverlaySizeDisplay(clamped);
    });
    const commitNumber = () => {
      if (sizeSaveTimer) {
        clearTimeout(sizeSaveTimer);
        sizeSaveTimer = null;
      }
      const val = clampScale(numEl.value, min, max, 100);
      numEl.value = String(val);
      rangeEl.value = String(val);
      if (isOverlayScale) updateOverlaySizeDisplay(val);
      saveOverlaySizeConfig({
        [key]: val,
        toastMessage: isOverlayScale
          ? `Размер оверлея: ${val}%`
          : `Размер текста: ${val}%`,
      });
    };
    numEl.addEventListener('change', commitNumber);
    numEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        numEl.blur();
      }
    });
  };

  bindSizePair('overlayScaleRange', 'overlayScaleInput', 'overlayScale', 40, 250, true);
  bindSizePair('overlayTextScaleRange', 'overlayTextScaleInput', 'overlayTextScale', 50, 200, false);

  const resetSizeBtn = $('resetOverlaySizeBtn');
  if (resetSizeBtn) {
    resetSizeBtn.addEventListener('click', () => {
      if (sizeSaveTimer) {
        clearTimeout(sizeSaveTimer);
        sizeSaveTimer = null;
      }
      isDraggingSizeRange = false;
      if ($('overlayScaleRange')) $('overlayScaleRange').value = '100';
      if ($('overlayScaleInput')) $('overlayScaleInput').value = '100';
      if ($('overlayTextScaleRange')) $('overlayTextScaleRange').value = '100';
      if ($('overlayTextScaleInput')) $('overlayTextScaleInput').value = '100';
      updateOverlaySizeDisplay(100);
      saveOverlaySizeConfig({
        overlayScale: 100,
        overlayTextScale: 100,
        toastMessage: 'Размеры сброшены (100%)',
      });
    });
  }

  $('copyWinnerBtn').addEventListener('click', async () => {
    const nick = currentState?.giveaway?.winner?.displayName;
    if (!nick) return;
    try {
      await navigator.clipboard.writeText(nick);
      showToast(`Скопирован ник: ${nick}`);
    } catch {
      showToast(nick);
    }
  });

  $('searchInput').addEventListener('input', () => {
    if (currentState) renderParticipants(currentState.giveaway);
  });

  for (const btn of document.querySelectorAll('.copy-btn')) {
    btn.addEventListener('click', async () => {
      const target = $(btn.dataset.copy);
      if (!target) return;
      try {
        await navigator.clipboard.writeText(target.value);
        showToast('Ссылка скопирована');
      } catch {
        target.select();
        showToast('Выделено — нажми Ctrl+C');
      }
    });
  }

  $('clearTokenBtn').addEventListener('click', async () => {
    try {
      await api('/api/config', {
        method: 'POST',
        body: JSON.stringify({ clearOAuthToken: true }),
      });
      $('oauthTokenInput').value = '';
      showToast('OAuth-токен удалён');
    } catch (err) {
      showToast(err.message);
    }
  });

  $('saveSettingsBtn').addEventListener('click', async () => {
    const rollSec = parseFloat($('rollDurationInput').value);
    const payload = {
      channel: $('channelInput').value,
      keyword: $('keywordInput').value,
      matchMode: $('matchModeSelect').value,
      responseTimeoutSec: parseInt($('responseTimeoutInput').value, 10),
      resultDisplaySec: parseInt($('resultDisplaySecInput').value, 10),
      autoStartCollecting: $('autoStartCollectingCheckbox').checked,
      rollDurationMs: Number.isFinite(rollSec) ? Math.round(rollSec * 1000) : 3500,
      rollAnimation: $('rollAnimationSelect')?.value || 'drum',
      announceInChat: $('announceInChatCheckbox').checked,
      botUsername: $('botUsernameInput').value,
      announceTemplate: $('announceTemplateInput').value,
      ignoredUsers: $('ignoredUsersInput').value,
    };

    const newToken = $('oauthTokenInput').value.trim();
    if (newToken) {
      payload.oauthToken = newToken;
    }

    try {
      const res = await api('/api/config', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      $('oauthTokenInput').value = '';
      settingsHydrated = false;
      renderState(res.state);
      showToast('Настройки сохранены');
    } catch (err) {
      showToast(err.message);
    }
  });
}

function connectEvents() {
  const es = new EventSource('/api/events');
  es.addEventListener('state', (event) => {
    try {
      const snapshot = JSON.parse(event.data);
      renderState(snapshot);
    } catch {
      // Ignore malformed payload.
    }
  });
}

globalThis.__bannerPanel = {
  normalizeBannerColor,
  parseBannerMarkup,
  serializeLinesToMarkup,
  applyColorToLines,
  replaceTextInLines,
  stripBannerColors,
};

if (!globalThis.__BANNER_TEST_MODE) {
  bindEvents();
  connectEvents();
}
