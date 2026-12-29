import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { ROLL_ANIMATIONS } from './config.js';

const REEL_LENGTH = 30;
const WINNING_INDEX = 24;
const MAX_WINNER_MESSAGES = 50;

export function formatAnnouncement(template, winner, seconds) {
  const safeTemplate =
    typeof template === 'string' && template.trim()
      ? template
      : '🎉 Победитель розыгрыша: @{winner}! Напиши любое сообщение в чат в течение {seconds} сек., чтобы подтвердить участие!';
  const name = winner?.displayName || winner?.login || '';
  return safeTemplate
    .replaceAll('{winner}', name)
    .replaceAll('{seconds}', String(seconds));
}

function participantKey(user) {
  return user.userId || (user.login || '').toLowerCase();
}

function buildReel(eligible, winner) {
  const items = [];
  for (let i = 0; i < REEL_LENGTH; i += 1) {
    if (i === WINNING_INDEX) {
      items.push({
        displayName: winner.displayName,
        color: winner.color,
        login: winner.login,
      });
      continue;
    }

    let pick = eligible[crypto.randomInt(0, eligible.length)];
    if (eligible.length > 1 && i > 0) {
      const prevLogin = items[i - 1].login;
      let guard = 0;
      while (pick.login === prevLogin && guard < 8) {
        pick = eligible[crypto.randomInt(0, eligible.length)];
        guard += 1;
      }
    }
    if (eligible.length > 1 && i === WINNING_INDEX + 1 && pick.login === winner.login) {
      pick = eligible.find((p) => p.login !== winner.login) || pick;
    }
    items.push({
      displayName: pick.displayName,
      color: pick.color,
      login: pick.login,
    });
  }
  return items;
}

export class GiveawayEngine extends EventEmitter {
  constructor(configStore) {
    super();
    this.configStore = configStore;

    this.collecting = false;
    this.participants = new Map();
    this.excludedUserIds = new Set();

    this.phase = 'idle';
    this.rollId = 0;
    this.winner = null;
    this.lastWinnerKey = null;
    this.winnerMessages = [];
    this.reelItems = [];
    this.winningIndex = WINNING_INDEX;
    this.rollAnimation = null;
    this.rollEndsAt = null;
    this.replyDeadlineAt = null;
    this.repliedAt = null;
    this.autoHideAt = null;
    this.lastChatAnnouncement = null;

    this.rollTimer = null;
    this.replyTimer = null;
    this.autoHideTimer = null;
  }

  handleChatMessage(msg) {
    if (!msg || typeof msg !== 'object') return;
    const login = (msg.login || '').toLowerCase();
    const text = typeof msg.text === 'string' ? msg.text : '';
    const timestamp = msg.timestamp || Date.now();
    let changed = false;

    if (this.winner) {
      const isWinner =
        this.winner.userId && msg.userId
          ? this.winner.userId === msg.userId
          : this.winner.login === login;

      if (isWinner) {
        if (this.phase === 'waiting_reply') {
          this.#clearReplyTimer();
          this.phase = 'winner_replied';
          this.repliedAt = timestamp;
          this.winnerMessages.push({ text, timestamp });
          this.#scheduleAutoHide(this.rollId);
          changed = true;
        } else if (
          this.phase === 'winner_replied' ||
          this.phase === 'winner_timeout'
        ) {
          this.winnerMessages.push({ text, timestamp });
          if (this.winnerMessages.length > MAX_WINNER_MESSAGES) {
            this.winnerMessages.splice(0, this.winnerMessages.length - MAX_WINNER_MESSAGES);
          }
          changed = true;
        }
      }
    }

    if (this.collecting) {
      const config = this.configStore.get();
      const ignored = new Set(config.ignoredUsers || []);
      if (config.botUsername) ignored.add(config.botUsername.toLowerCase());

      if (!ignored.has(login)) {
        const kw = (config.keyword || '').trim().toLowerCase();
        const textNorm = text.trim().toLowerCase();
        const matched = kw
          ? config.matchMode === 'contains'
            ? textNorm.includes(kw)
            : textNorm === kw
          : false;

        if (matched) {
          const entry = {
            userId: msg.userId || '',
            login,
            displayName: msg.displayName || login,
            color: msg.color || '',
            badges: msg.badges || {
              broadcaster: false,
              moderator: false,
              vip: false,
              subscriber: false,
            },
            joinedAt: timestamp,
          };
          const key = participantKey(entry);
          if (key && !this.participants.has(key)) {
            this.participants.set(key, entry);
            changed = true;
          }
        }
      }
    }

    if (changed) {
      this.emit('change');
    }
  }

  startCollecting() {
    if (!this.collecting) {
      this.collecting = true;
      this.emit('change');
    }
  }

  stopCollecting() {
    if (this.collecting) {
      this.collecting = false;
      this.emit('change');
    }
  }

  removeParticipant(key) {
    if (this.participants.delete(key)) {
      this.excludedUserIds.delete(key);
      this.emit('change');
      return true;
    }
    return false;
  }

  clearParticipants() {
    this.#clearTimers();
    this.participants.clear();
    this.excludedUserIds.clear();
    this.lastWinnerKey = null;
    this.#resetRound();
    this.emit('change');
  }

  roll({ excludeCurrentWinner = false } = {}) {
    const excludeKey = excludeCurrentWinner
      ? this.winner
        ? participantKey(this.winner)
        : this.lastWinnerKey
      : null;

    const eligible = [];
    for (const [key, participant] of this.participants.entries()) {
      if (!this.excludedUserIds.has(key) && key !== excludeKey) {
        eligible.push(participant);
      }
    }

    if (eligible.length === 0) {
      return {
        ok: false,
        error: excludeCurrentWinner
          ? 'Больше нет других участников для реролла'
          : 'Нет доступных участников для розыгрыша',
      };
    }

    if (excludeKey) {
      this.excludedUserIds.add(excludeKey);
    }

    this.#clearTimers();

    const winner = eligible[crypto.randomInt(0, eligible.length)];
    const config = this.configStore.get();
    const rollDurationMs = Math.max(0, Number(config.rollDurationMs) || 3500);
    const responseTimeoutSec = Math.max(0.05, Number(config.responseTimeoutSec) || 30);

    this.rollId += 1;
    const currentRollId = this.rollId;
    this.winner = {
      ...winner,
      badges: { ...winner.badges },
    };
    this.lastWinnerKey = participantKey(winner);
    this.winnerMessages = [];
    const configuredAnim = config.rollAnimation || 'drum';
    this.rollAnimation =
      configuredAnim === 'random'
        ? ROLL_ANIMATIONS[crypto.randomInt(0, ROLL_ANIMATIONS.length)]
        : ROLL_ANIMATIONS.includes(configuredAnim)
          ? configuredAnim
          : 'drum';
    this.reelItems = buildReel(eligible, winner);
    this.phase = 'rolling';
    this.rollEndsAt = Date.now() + rollDurationMs;
    this.replyDeadlineAt = null;
    this.repliedAt = null;
    this.autoHideAt = null;
    this.lastChatAnnouncement = null;

    this.emit('change');

    this.rollTimer = setTimeout(() => {
      this.rollTimer = null;
      if (this.rollId !== currentRollId || this.phase !== 'rolling') return;

      this.phase = 'waiting_reply';
      this.replyDeadlineAt = Date.now() + responseTimeoutSec * 1000;
      this.emit('winner_revealed', {
        rollId: currentRollId,
        winner: this.winner,
        responseTimeoutSec,
      });
      this.emit('change');

      this.replyTimer = setTimeout(() => {
        this.replyTimer = null;
        if (this.rollId !== currentRollId || this.phase !== 'waiting_reply') return;
        this.phase = 'winner_timeout';
        this.#scheduleAutoHide(currentRollId);
        this.emit('change');
      }, responseTimeoutSec * 1000);
      this.replyTimer.unref?.();
    }, rollDurationMs);
    this.rollTimer.unref?.();

    return { ok: true, winner: this.winner, rollId: currentRollId };
  }

  hideOverlay() {
    this.#clearTimers();
    this.#resetRound();
    this.emit('change');
  }

  setChatAnnouncementResult(res) {
    this.lastChatAnnouncement = {
      sent: Boolean(res?.sent),
      reason: res?.reason || '',
      timestamp: Date.now(),
    };
    this.emit('change');
  }

  getState() {
    const participants = [];
    let eligibleCount = 0;
    for (const [key, participant] of this.participants.entries()) {
      const excluded = this.excludedUserIds.has(key);
      if (!excluded) eligibleCount += 1;
      participants.push({
        key,
        ...participant,
        excluded,
      });
    }

    const lastParticipant =
      participants.length > 0 ? participants[participants.length - 1] : null;

    return {
      collecting: this.collecting,
      participants,
      participantCount: participants.length,
      eligibleCount,
      lastParticipant,
      excludedUserIds: [...this.excludedUserIds],
      phase: this.phase,
      rollId: this.rollId,
      winner: this.winner ? { ...this.winner, badges: { ...this.winner.badges } } : null,
      lastWinnerKey: this.lastWinnerKey,
      winnerMessages: [...this.winnerMessages],
      reelItems: this.reelItems,
      winningIndex: this.winningIndex,
      rollAnimation: this.rollAnimation,
      rollEndsAt: this.rollEndsAt,
      replyDeadlineAt: this.replyDeadlineAt,
      repliedAt: this.repliedAt,
      autoHideAt: this.autoHideAt,
      lastChatAnnouncement: this.lastChatAnnouncement,
      serverNow: Date.now(),
    };
  }

  dispose() {
    this.#clearTimers();
  }

  #resetRound() {
    this.phase = 'idle';
    this.winner = null;
    this.winnerMessages = [];
    this.reelItems = [];
    this.rollAnimation = null;
    this.rollEndsAt = null;
    this.replyDeadlineAt = null;
    this.repliedAt = null;
    this.autoHideAt = null;
    this.lastChatAnnouncement = null;
  }

  #scheduleAutoHide(currentRollId) {
    if (this.autoHideTimer) {
      clearTimeout(this.autoHideTimer);
      this.autoHideTimer = null;
    }
    const resultDisplaySec = Math.max(
      0.05,
      Number(this.configStore.get().resultDisplaySec) || 30,
    );
    this.autoHideAt = Date.now() + resultDisplaySec * 1000;
    this.autoHideTimer = setTimeout(() => {
      this.autoHideTimer = null;
      if (this.rollId !== currentRollId) return;
      if (this.phase !== 'winner_replied' && this.phase !== 'winner_timeout') return;
      this.hideOverlay();
    }, resultDisplaySec * 1000);
    this.autoHideTimer.unref?.();
  }

  #clearReplyTimer() {
    if (this.replyTimer) {
      clearTimeout(this.replyTimer);
      this.replyTimer = null;
    }
  }

  #clearTimers() {
    if (this.rollTimer) {
      clearTimeout(this.rollTimer);
      this.rollTimer = null;
    }
    this.#clearReplyTimer();
    if (this.autoHideTimer) {
      clearTimeout(this.autoHideTimer);
      this.autoHideTimer = null;
    }
  }
}
