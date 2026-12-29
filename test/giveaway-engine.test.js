import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { describe, it } from 'node:test';
import {
  ConfigStore,
  DEFAULT_OVERLAY_THEME,
  OVERLAY_THEMES,
  ROLL_ANIMATIONS,
} from '../src/config.js';
import { formatAnnouncement, GiveawayEngine } from '../src/giveaway-engine.js';
import { createHttpServer } from '../src/http-server.js';
import { TwitchIrcClient } from '../src/twitch-irc.js';

function createTempStore(overrides = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gwb-test-'));
  const filePath = path.join(dir, 'config.json');
  const store = new ConfigStore(filePath);
  store.load();
  store.update({
    channel: 'streamer',
    keyword: '!участвую',
    matchMode: 'exact',
    botUsername: 'mybot',
    rollDurationMs: 40,
    responseTimeoutSec: 1,
    ...overrides,
  });
  // Allow sub-second test timeouts directly inside engine test harness
  const origGet = store.get.bind(store);
  if (
    overrides.rollDurationMs !== undefined ||
    overrides.responseTimeoutSec !== undefined ||
    overrides.resultDisplaySec !== undefined
  ) {
    store.get = () => ({
      ...origGet(),
      ...(overrides.rollDurationMs !== undefined ? { rollDurationMs: overrides.rollDurationMs } : {}),
      ...(overrides.responseTimeoutSec !== undefined
        ? { responseTimeoutSec: overrides.responseTimeoutSec }
        : {}),
      ...(overrides.resultDisplaySec !== undefined
        ? { resultDisplaySec: overrides.resultDisplaySec }
        : {}),
    });
  }
  return { store, dir };
}

function makeMsg(userId, login, text, displayName = login) {
  return {
    userId,
    login,
    displayName,
    color: '#9146ff',
    badges: { broadcaster: false, moderator: false, vip: false, subscriber: false },
    text,
    timestamp: Date.now(),
  };
}

describe('GiveawayEngine', () => {
  it('formats announcement template', () => {
    const out = formatAnnouncement(
      'Победил @{winner}, у тебя {seconds} сек!',
      { displayName: 'Котик' },
      30,
    );
    assert.equal(out, 'Победил @Котик, у тебя 30 сек!');
  });

  it('matches exact keyword, deduplicates, and ignores bots', () => {
    const { store, dir } = createTempStore({ matchMode: 'exact', keyword: '!участвую' });
    const engine = new GiveawayEngine(store);
    try {
      engine.startCollecting();
      engine.handleChatMessage(makeMsg('1', 'alice', '  !УЧАСТВУЮ  ', 'Alice'));
      engine.handleChatMessage(makeMsg('1', 'alice', '!участвую', 'Alice'));
      engine.handleChatMessage(makeMsg('2', 'bob', '!участвую хочу приз', 'Bob'));
      engine.handleChatMessage(makeMsg('3', 'nightbot', '!участвую', 'Nightbot'));
      engine.handleChatMessage(makeMsg('4', 'streamelements', '!участвую', 'StreamElements'));
      engine.handleChatMessage(makeMsg('5', 'mybot', '!участвую', 'MyBot'));

      const state = engine.getState();
      assert.equal(state.participantCount, 1);
      assert.equal(state.participants[0].displayName, 'Alice');
    } finally {
      engine.dispose();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('matches contains keyword mode case-insensitively', () => {
    const { store, dir } = createTempStore({ matchMode: 'contains', keyword: 'розыгрыш' });
    const engine = new GiveawayEngine(store);
    try {
      engine.startCollecting();
      engine.handleChatMessage(makeMsg('2', 'bob', 'Хочу на РОЗЫГРЫШ!', 'Bob'));
      assert.equal(engine.getState().participantCount, 1);
    } finally {
      engine.dispose();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('transitions rolling -> waiting_reply -> winner_replied and tracks messages', async () => {
    const { store, dir } = createTempStore({ rollDurationMs: 30, responseTimeoutSec: 0.25 });
    const engine = new GiveawayEngine(store);
    const revealed = [];
    engine.on('winner_revealed', (e) => revealed.push(e));

    try {
      engine.startCollecting();
      engine.handleChatMessage(makeMsg('10', 'charlie', '!участвую', 'Charlie'));

      const res = engine.roll();
      assert.equal(res.ok, true);
      assert.equal(engine.getState().phase, 'rolling');
      assert.equal(engine.getState().reelItems.length, 30);
      assert.equal(engine.getState().reelItems[24].login, 'charlie');
      assert.equal(revealed.length, 0);

      await delay(55);
      assert.equal(engine.getState().phase, 'waiting_reply');
      assert.equal(revealed.length, 1);

      engine.handleChatMessage(makeMsg('10', 'charlie', 'Я тут!', 'Charlie'));
      assert.equal(engine.getState().phase, 'winner_replied');
      assert.equal(engine.getState().winnerMessages.length, 1);
      assert.equal(engine.getState().winnerMessages[0].text, 'Я тут!');

      await delay(260);
      assert.equal(engine.getState().phase, 'winner_replied');
      engine.handleChatMessage(makeMsg('10', 'charlie', 'Ура спасибо', 'Charlie'));
      assert.equal(engine.getState().winnerMessages.length, 2);
    } finally {
      engine.dispose();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('transitions to winner_timeout when winner stays silent and supports reroll exclusion', async () => {
    const { store, dir } = createTempStore({ rollDurationMs: 20, responseTimeoutSec: 0.08 });
    const engine = new GiveawayEngine(store);
    try {
      engine.startCollecting();
      engine.handleChatMessage(makeMsg('1', 'user_a', '!участвую', 'UserA'));
      engine.handleChatMessage(makeMsg('2', 'user_b', '!участвую', 'UserB'));

      const first = engine.roll();
      assert.equal(first.ok, true);
      await delay(140);
      assert.equal(engine.getState().phase, 'winner_timeout');

      const second = engine.roll({ excludeCurrentWinner: true });
      assert.equal(second.ok, true);
      assert.notEqual(second.winner.login, first.winner.login);

      const third = engine.roll({ excludeCurrentWinner: true });
      assert.equal(third.ok, false);
    } finally {
      engine.dispose();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('auto-hides after resultDisplaySec from winner_replied and winner_timeout while keeping lastWinnerKey for reroll', async () => {
    const { store, dir } = createTempStore({
      rollDurationMs: 20,
      responseTimeoutSec: 0.08,
      resultDisplaySec: 0.08,
    });
    const engine = new GiveawayEngine(store);
    try {
      engine.startCollecting();
      engine.handleChatMessage(makeMsg('1', 'user_a', '!участвую', 'UserA'));
      engine.handleChatMessage(makeMsg('2', 'user_b', '!участвую', 'UserB'));

      // winner_replied -> auto-hide
      const first = engine.roll();
      assert.equal(first.ok, true);
      await delay(35);
      assert.equal(engine.getState().phase, 'waiting_reply');
      engine.handleChatMessage(makeMsg(first.winner.userId, first.winner.login, 'тут!', first.winner.displayName));
      assert.equal(engine.getState().phase, 'winner_replied');
      assert.ok(engine.getState().autoHideAt);

      await delay(120);
      assert.equal(engine.getState().phase, 'idle');
      assert.equal(engine.getState().winner, null);
      assert.equal(engine.getState().lastWinnerKey, first.winner.userId);

      // Reroll after auto-hide excludes lastWinnerKey
      const second = engine.roll({ excludeCurrentWinner: true });
      assert.equal(second.ok, true);
      assert.notEqual(second.winner.login, first.winner.login);

      // winner_timeout -> auto-hide
      await delay(140);
      assert.equal(engine.getState().phase, 'winner_timeout');
      await delay(120);
      assert.equal(engine.getState().phase, 'idle');
      assert.equal(engine.getState().winner, null);
      assert.equal(engine.getState().lastWinnerKey, second.winner.userId);

      // No more eligible participants -> reroll fails cleanly without mutating excludedUserIds
      const prevExcluded = [...engine.getState().excludedUserIds];
      const third = engine.roll({ excludeCurrentWinner: true });
      assert.equal(third.ok, false);
      assert.deepEqual(engine.getState().excludedUserIds, prevExcluded);
    } finally {
      engine.dispose();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('does not exclude sole participant when reroll fails', () => {
    const { store, dir } = createTempStore({ rollDurationMs: 20, responseTimeoutSec: 1 });
    const engine = new GiveawayEngine(store);
    try {
      engine.startCollecting();
      engine.handleChatMessage(makeMsg('1', 'solo', '!участвую', 'Solo'));
      const first = engine.roll();
      assert.equal(first.ok, true);
      const reroll = engine.roll({ excludeCurrentWinner: true });
      assert.equal(reroll.ok, false);
      assert.equal(engine.getState().excludedUserIds.length, 0);
      assert.equal(engine.getState().eligibleCount, 1);
    } finally {
      engine.dispose();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('HTTP & SSE server smoke test', () => {
  it('serves panel, overlay, state without leaking oauthToken, and overlay test event', async () => {
    const { store, dir } = createTempStore({ oauthToken: 'super_secret_token' });
    const engine = new GiveawayEngine(store);
    const ircClient = new TwitchIrcClient();
    const publicDir = path.resolve(import.meta.dirname, '..', 'public');
    const httpSrv = createHttpServer({ configStore: store, engine, ircClient, publicDir });

    try {
      const addr = await httpSrv.start(0);
      const base = `http://127.0.0.1:${addr.port}`;

      const indexRes = await fetch(`${base}/`);
      assert.equal(indexRes.status, 200);
      const indexHtml = await indexRes.text();
      assert.match(indexHtml, /Розыгрыш Twitch/);

      const overlayRes = await fetch(`${base}/overlay`);
      assert.equal(overlayRes.status, 200);
      const overlayHtml = await overlayRes.text();
      assert.match(overlayHtml, /reelTrack/);

      const themesRes = await fetch(`${base}/themes`);
      assert.equal(themesRes.status, 200);
      assert.match(themesRes.headers.get('content-type') || '', /text\/html/);
      const themesHtml = await themesRes.text();
      assert.match(themesHtml, /themesGrid/);
      for (const theme of OVERLAY_THEMES) {
        assert.ok(themesHtml.includes(theme), `Missing theme ${theme} on /themes`);
      }

      const stateRes = await fetch(`${base}/api/state`);
      assert.equal(stateRes.status, 200);
      const stateText = await stateRes.text();
      assert.ok(!stateText.includes('super_secret_token'));
      const stateJson = JSON.parse(stateText);
      assert.equal(stateJson.config.hasOAuthToken, true);
      assert.equal('oauthToken' in stateJson.config, false);

      const testRes = await fetch(`${base}/api/overlay/test`, { method: 'POST' });
      assert.equal(testRes.status, 200);
      const testJson = await testRes.json();
      assert.equal(testJson.ok, true);
      assert.equal(testJson.test.reelItems.length, 30);
      assert.ok(ROLL_ANIMATIONS.includes(testJson.test.rollAnimation));

      const testAnimRes = await fetch(`${base}/api/overlay/test`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ animation: 'case_strip', theme: 'studio_light' }),
      });
      assert.equal(testAnimRes.status, 200);
      const testAnimJson = await testAnimRes.json();
      assert.equal(testAnimJson.ok, true);
      assert.equal(testAnimJson.test.rollAnimation, 'case_strip');
      assert.equal(testAnimJson.test.overlayTheme, 'studio_light');

      assert.match(overlayHtml, /idleSection/);

      const bannerPatchRes = await fetch(`${base}/api/config`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          idleBannerEnabled: false,
          idleBannerText: 'ПИШИ КУ\nРОЗЫГРЫШ 500К',
          idleBannerIntervalSec: 45,
          idleBannerLastDurationSec: 8,
          idleBannerShowLast: false,
          overlayScale: 135,
          overlayTextScale: 120,
          rollDurationMs: 25000,
        }),
      });
      assert.equal(bannerPatchRes.status, 200);
      const updatedStateRes = await fetch(`${base}/api/state`);
      const updatedState = await updatedStateRes.json();
      assert.equal(updatedState.config.idleBannerEnabled, false);
      assert.equal(updatedState.config.idleBannerText, 'ПИШИ КУ\nРОЗЫГРЫШ 500К');
      assert.equal(updatedState.config.idleBannerIntervalSec, 45);
      assert.equal(updatedState.config.idleBannerLastDurationSec, 8);
      assert.equal(updatedState.config.idleBannerShowLast, false);
      assert.equal(updatedState.config.overlayScale, 135);
      assert.equal(updatedState.config.overlayTextScale, 120);
      assert.equal(updatedState.config.rollDurationMs, 25000);

      const scaledTestRes = await fetch(`${base}/api/overlay/test`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ animation: 'drum' }),
      });
      assert.equal(scaledTestRes.status, 200);
      const scaledTestJson = await scaledTestRes.json();
      assert.equal(scaledTestJson.test.overlayScale, 135);
      assert.equal(scaledTestJson.test.overlayTextScale, 120);
      assert.equal(scaledTestJson.test.rollDurationMs, 25000);
    } finally {
      ircClient.disconnect();
      engine.dispose();
      await httpSrv.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('Idle banner config and lastParticipant tracking', () => {
  it('provides defaults, normalizes CRLF, clamps timings, preserves empty text, and persists', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gwb-cfg-'));
    const filePath = path.join(dir, 'config.json');
    try {
      const store = new ConfigStore(filePath);
      const defaults = store.load();
      assert.equal(defaults.idleBannerEnabled, true);
      assert.equal(defaults.idleBannerText, 'РОЗЫГРЫШ\nПИШИ {keyword}\nУЧАСТНИКОВ: {count}');
      assert.equal(defaults.idleBannerIntervalSec, 30);
      assert.equal(defaults.idleBannerLastDurationSec, 6);
      assert.equal(defaults.idleBannerShowLast, true);
      assert.equal(defaults.idleBannerAlign, 'left');
      assert.equal(defaults.resultDisplaySec, 30);
      assert.equal(defaults.autoStartCollecting, true);
      assert.equal(defaults.rollAnimation, 'drum');
      assert.equal(defaults.overlayTheme, DEFAULT_OVERLAY_THEME);
      assert.equal(defaults.overlayScale, 100);
      assert.equal(defaults.overlayTextScale, 100);

      const pub = store.update({
        idleBannerText: 'Строка 1\r\nСтрока 2\r\nСтрока 3',
        idleBannerIntervalSec: 1,
        idleBannerLastDurationSec: 999,
        idleBannerShowLast: false,
        idleBannerAlign: 'right',
        resultDisplaySec: 1,
        autoStartCollecting: false,
        rollDurationMs: 25000,
        overlayScale: 10,
        overlayTextScale: 999,
      });
      assert.equal(pub.idleBannerText, 'Строка 1\nСтрока 2\nСтрока 3');
      assert.equal(pub.idleBannerIntervalSec, 3);
      assert.equal(pub.idleBannerLastDurationSec, 60);
      assert.equal(pub.idleBannerShowLast, false);
      assert.equal(pub.idleBannerAlign, 'right');
      assert.equal(pub.resultDisplaySec, 5);
      assert.equal(pub.autoStartCollecting, false);
      assert.equal(pub.rollDurationMs, 25000);
      assert.equal(pub.overlayScale, 40);
      assert.equal(pub.overlayTextScale, 200);

      store.update({
        idleBannerText: '',
        idleBannerIntervalSec: 999,
        idleBannerLastDurationSec: 0,
        idleBannerAlign: 'invalid_value',
        resultDisplaySec: 999,
        rollDurationMs: 999999,
        overlayScale: 999,
        overlayTextScale: 10,
      });
      const reloaded = new ConfigStore(filePath);
      const loaded = reloaded.load();
      assert.equal(loaded.idleBannerText, '');
      assert.equal(loaded.idleBannerIntervalSec, 300);
      assert.equal(loaded.idleBannerLastDurationSec, 2);
      assert.equal(loaded.idleBannerShowLast, false);
      assert.equal(loaded.idleBannerAlign, 'left');
      assert.equal(loaded.resultDisplaySec, 300);
      assert.equal(loaded.autoStartCollecting, false);
      assert.equal(loaded.rollDurationMs, 120000);
      assert.equal(loaded.overlayScale, 250);
      assert.equal(loaded.overlayTextScale, 50);

      store.update({ rollDurationMs: 200 });
      assert.equal(new ConfigStore(filePath).load().rollDurationMs, 1000);

      // Colored markup persistence and length limit up to 2000 chars
      const coloredBanner = 'РОЗЫГРЫШ\n[#22c55e]1000[/] ПРИЗ\n19:00';
      store.update({ idleBannerText: coloredBanner });
      const reloadedColored = new ConfigStore(filePath).load();
      assert.equal(reloadedColored.idleBannerText, coloredBanner);

      const longBanner = `${'[#22c55e]A[/]'.repeat(60)}`.slice(0, 750);
      assert.ok(longBanner.length > 500);
      store.update({ idleBannerText: longBanner });
      const reloadedLong = new ConfigStore(filePath).load();
      assert.equal(reloadedLong.idleBannerText, longBanner);

      const overLimitBanner = 'X'.repeat(2500);
      store.update({ idleBannerText: overLimitBanner });
      const reloadedOver = new ConfigStore(filePath).load();
      assert.equal(reloadedOver.idleBannerText.length, 2000);
      // Roll animation config validation & persistence
      for (const anim of [...ROLL_ANIMATIONS, 'random']) {
        store.update({ rollAnimation: anim });
        assert.equal(new ConfigStore(filePath).load().rollAnimation, anim);
      }
      store.update({ rollAnimation: 'invalid_anim' });
      assert.equal(new ConfigStore(filePath).load().rollAnimation, 'drum');

      // Overlay theme config validation & persistence
      for (const theme of OVERLAY_THEMES) {
        store.update({ overlayTheme: theme });
        assert.equal(new ConfigStore(filePath).load().overlayTheme, theme);
      }
      store.update({ overlayTheme: 'invalid_theme' });
      assert.equal(new ConfigStore(filePath).load().overlayTheme, DEFAULT_OVERLAY_THEME);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('resolves concrete and random rollAnimation in GiveawayEngine.roll()', () => {
    const { store, dir } = createTempStore({ rollDurationMs: 30, rollAnimation: 'split_flap' });
    const engine = new GiveawayEngine(store);
    try {
      engine.startCollecting();
      engine.handleChatMessage(makeMsg('1', 'alice', '!участвую', 'Alice'));

      const first = engine.roll();
      assert.equal(first.ok, true);
      assert.equal(engine.getState().rollAnimation, 'split_flap');

      store.update({ rollAnimation: 'random' });
      const second = engine.roll();
      assert.equal(second.ok, true);
      assert.ok(ROLL_ANIMATIONS.includes(engine.getState().rollAnimation));

      engine.hideOverlay();
      assert.equal(engine.getState().rollAnimation, null);
    } finally {
      engine.dispose();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('tracks lastParticipant across joins, removal fallback, and clear', () => {
    const { store, dir } = createTempStore({ matchMode: 'exact', keyword: '!участвую' });
    const engine = new GiveawayEngine(store);
    try {
      assert.equal(engine.getState().lastParticipant, null);
      engine.startCollecting();

      engine.handleChatMessage(makeMsg('1', 'alice', '!участвую', 'Alice'));
      assert.equal(engine.getState().lastParticipant.login, 'alice');

      engine.handleChatMessage(makeMsg('2', 'bob', '!участвую', 'Bob'));
      assert.equal(engine.getState().lastParticipant.login, 'bob');

      // Duplicate message from Alice should not change insertion order
      engine.handleChatMessage(makeMsg('1', 'alice', '!участвую', 'Alice'));
      assert.equal(engine.getState().lastParticipant.login, 'bob');

      // Removing latest participant falls back to previous one
      engine.removeParticipant('2');
      assert.equal(engine.getState().lastParticipant.login, 'alice');

      engine.clearParticipants();
      assert.equal(engine.getState().lastParticipant, null);
    } finally {
      engine.dispose();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
