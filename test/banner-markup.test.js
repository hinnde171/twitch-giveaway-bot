import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { describe, it } from 'node:test';

const ROOT_DIR = path.resolve(import.meta.dirname, '..');

function loadBannerModule(relativePath, globalKey) {
  const code = fs.readFileSync(path.join(ROOT_DIR, relativePath), 'utf8');
  const context = vm.createContext({
    __BANNER_TEST_MODE: true,
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    document: {
      getElementById: () => null,
      querySelectorAll: () => [],
      createDocumentFragment: () => ({}),
      createElement: () => ({}),
      createTextNode: () => ({}),
    },
    window: {
      location: { origin: 'http://127.0.0.1:3737' },
      getSelection: () => null,
    },
    NodeFilter: { SHOW_TEXT: 4 },
    EventSource: class {},
  });
  context.globalThis = context;
  vm.runInContext(code, context, { filename: relativePath });
  return context[globalKey];
}

const overlay = loadBannerModule('public/overlay.js', '__bannerOverlay');
const panel = loadBannerModule('public/panel.js', '__bannerPanel');

// Deep-clone helper to strip VM realm prototype differences for assert.deepEqual
const plain = (val) => JSON.parse(JSON.stringify(val));

describe('Banner color markup (overlay.js & panel.js)', () => {
  it('parses plain text identically without markup (backward compatible)', () => {
    const raw = 'РОЗЫГРЫШ\n1000 ПРИЗ\n19:00';
    const expected = [
      [{ text: 'РОЗЫГРЫШ', color: null }],
      [{ text: '1000 ПРИЗ', color: null }],
      [{ text: '19:00', color: null }],
    ];
    assert.deepEqual(plain(overlay.parseBannerMarkup(raw)), expected);
    assert.deepEqual(plain(panel.parseBannerMarkup(raw)), expected);
    assert.deepEqual(plain(overlay.parseBannerOverlayLines(raw)), expected);
  });

  it('supports partial-line coloring like green 1000 with default ПРИЗ', () => {
    const raw = 'РОЗЫГРЫШ\n[#22c55e]1000[/] ПРИЗ\n19:00';
    const expected = [
      [{ text: 'РОЗЫГРЫШ', color: null }],
      [
        { text: '1000', color: '#22c55e' },
        { text: ' ПРИЗ', color: null },
      ],
      [{ text: '19:00', color: null }],
    ];
    assert.deepEqual(plain(overlay.parseBannerMarkup(raw)), expected);
    assert.deepEqual(plain(panel.parseBannerMarkup(raw)), expected);
    assert.deepEqual(plain(overlay.parseBannerOverlayLines(raw)), expected);
  });

  it('normalizes #RGB, #RRGGBB, rgb(), rgba(), named colors, and rejects invalid/XSS values', () => {
    for (const api of [overlay, panel]) {
      assert.equal(api.normalizeBannerColor('#0F8'), '#00ff88');
      assert.equal(api.normalizeBannerColor('#22C55E'), '#22c55e');
      assert.equal(api.normalizeBannerColor('rgb(34, 197, 94)'), '#22c55e');
      assert.equal(api.normalizeBannerColor('rgba(255, 0, 128, 0.8)'), '#ff0080');
      assert.equal(api.normalizeBannerColor('GREEN'), '#22c55e');
      assert.equal(api.normalizeBannerColor('gold'), '#fbbf24');
      assert.equal(api.normalizeBannerColor('white'), '#ffffff');

      assert.equal(api.normalizeBannerColor('rgb(999, 0, 0)'), null);
      assert.equal(api.normalizeBannerColor('#12345'), null);
      assert.equal(api.normalizeBannerColor('red; background:url(x)'), null);
      assert.equal(api.normalizeBannerColor('expression(alert(1))'), null);
      assert.equal(api.normalizeBannerColor(''), null);
    }

    const rich = '[green]A[/] [color=#0f0]B[/color] [color=rgb(255,0,0)]C[/color] [color=red;x:1]D[/color]';
    assert.deepEqual(plain(overlay.parseBannerMarkup(rich)), [
      [
        { text: 'A', color: '#22c55e' },
        { text: ' ', color: null },
        { text: 'B', color: '#00ff00' },
        { text: ' ', color: null },
        { text: 'C', color: '#ff0000' },
        { text: ' [color=red;x:1]D[/color]', color: null },
      ],
    ]);
  });

  it('preserves non-color brackets and stray closing tags literally', () => {
    const raw = '[VIP] [/] 1000 ПРИЗ [19:00]';
    assert.deepEqual(plain(overlay.parseBannerMarkup(raw)), [
      [{ text: '[VIP] [/] 1000 ПРИЗ [19:00]', color: null }],
    ]);
    assert.deepEqual(plain(panel.parseBannerMarkup(raw)), [
      [{ text: '[VIP] [/] 1000 ПРИЗ [19:00]', color: null }],
    ]);
  });

  it('substitutes {keyword} and {count} inside colored spans safely without tag injection', () => {
    const raw = 'ПИШИ [#22c55e]{keyword}[/]\nВСЕГО: [yellow]{count}[/]';
    const lines = overlay.parseBannerOverlayLines(raw, {
      keyword: '[red]КУ[/]',
      count: '42',
    });
    assert.deepEqual(plain(lines), [
      [
        { text: 'ПИШИ ', color: null },
        { text: '[red]КУ[/]', color: '#22c55e' },
      ],
      [
        { text: 'ВСЕГО: ', color: null },
        { text: '42', color: '#facc15' },
      ],
    ]);
  });

  it('trims whitespace across segments, drops empty lines, and caps at 5 lines', () => {
    const raw = [
      '   [#22c55e]  ONE  [/]   ',
      '   ',
      '[#ee222b]TWO[/]',
      'THREE',
      'FOUR',
      'FIVE',
      'SIX',
    ].join('\n');
    const lines = overlay.parseBannerOverlayLines(raw);
    assert.equal(lines.length, 5);
    assert.deepEqual(plain(lines[0]), [{ text: 'ONE', color: '#22c55e' }]);
    assert.deepEqual(plain(lines[1]), [{ text: 'TWO', color: '#ee222b' }]);
    assert.deepEqual(plain(lines[4]), [{ text: 'FIVE', color: null }]);
  });

  it('applies colors by offset (partial word, overlap, multiline, clear, merge)', () => {
    const base = panel.parseBannerMarkup('РОЗЫГРЫШ\n1000 ПРИЗ\n19:00');
    // Line 0: "РОЗЫГРЫШ" (8 chars) + '\n' (1) => line 1 starts at 9
    // "1000" is [9, 13)
    const green = panel.applyColorToLines(base, 9, 13, '#22c55e');
    assert.equal(panel.serializeLinesToMarkup(green), 'РОЗЫГРЫШ\n[#22c55e]1000[/] ПРИЗ\n19:00');

    // Overlap recolor "00 П" -> [11, 15) red
    const overlap = panel.applyColorToLines(green, 11, 15, '#ee222b');
    assert.equal(
      panel.serializeLinesToMarkup(overlap),
      'РОЗЫГРЫШ\n[#22c55e]10[/][#ee222b]00 П[/]РИЗ\n19:00',
    );

    // Multi-line selection across line 0..1: "ГРЫШ\n10" [4, 11) cyan
    const multi = panel.applyColorToLines(base, 4, 11, '#38bdf8');
    assert.equal(
      panel.serializeLinesToMarkup(multi),
      'РОЗЫ[#38bdf8]ГРЫШ[/]\n[#38bdf8]10[/]00 ПРИЗ\n19:00',
    );

    // Clearing part of colored text and merging neighbors
    const cleared = panel.applyColorToLines(green, 9, 13, null);
    assert.equal(panel.serializeLinesToMarkup(cleared), 'РОЗЫГРЫШ\n1000 ПРИЗ\n19:00');

    // Coloring adjacent chunk with same color merges into one tag
    const merged = panel.applyColorToLines(green, 13, 18, '#22c55e');
    assert.equal(panel.serializeLinesToMarkup(merged), 'РОЗЫГРЫШ\n[#22c55e]1000 ПРИЗ[/]\n19:00');
  });

  it('replaces text on plain-text paste (including multiline) and strips all colors', () => {
    const base = panel.parseBannerMarkup('РОЗЫГРЫШ\n[#22c55e]1000[/] ПРИЗ\n19:00');
    // Replace "1000" [9, 13) with "500\nК"
    const pasted = panel.replaceTextInLines(base, 9, 13, '500\nК');
    assert.equal(panel.serializeLinesToMarkup(pasted), 'РОЗЫГРЫШ\n500\nК ПРИЗ\n19:00');

    const stripped = panel.stripBannerColors(base);
    assert.equal(panel.serializeLinesToMarkup(stripped), 'РОЗЫГРЫШ\n1000 ПРИЗ\n19:00');
  });

  it('round-trips parseBannerMarkup -> serializeLinesToMarkup -> parseBannerMarkup', () => {
    const samples = [
      '',
      'РОЗЫГРЫШ\n1000 ПРИЗ\n19:00',
      'РОЗЫГРЫШ\n[#22c55e]1000[/] ПРИЗ\n19:00',
      '[#ee222b]РОЗЫГРЫШ[/] [#facc15]{keyword}[/]\n\n[#38bdf8]19:00[/]',
    ];
    for (const sample of samples) {
      const parsed1 = panel.parseBannerMarkup(sample);
      const serialized = panel.serializeLinesToMarkup(parsed1);
      const parsed2 = panel.parseBannerMarkup(serialized);
      assert.deepEqual(plain(parsed2), plain(parsed1));
      assert.deepEqual(plain(overlay.parseBannerMarkup(serialized)), plain(parsed1));
    }
  });

  it('exposes all 6 roll animations and resolves valid/invalid names cleanly', () => {
    const expected = [
      'drum',
      'case_strip',
      'split_flap',
      'spotlight_grid',
      'cyber_decrypt',
      'tactical_lock',
    ];
    assert.deepEqual(plain(overlay.ROLL_ANIMATIONS), expected);
    for (const name of expected) {
      assert.equal(overlay.resolveAnimationName(name), name);
    }
    assert.equal(overlay.resolveAnimationName('unknown'), 'drum');
    assert.equal(overlay.resolveAnimationName('random'), 'drum');
    assert.equal(overlay.resolveAnimationName(undefined), 'drum');
  });

  it('resolves overlay banner alignment and falls back to left', () => {
    assert.equal(overlay.resolveBannerAlign('left'), 'left');
    assert.equal(overlay.resolveBannerAlign('center'), 'center');
    assert.equal(overlay.resolveBannerAlign('right'), 'right');
    assert.equal(overlay.resolveBannerAlign('invalid'), 'left');
    assert.equal(overlay.resolveBannerAlign(undefined), 'left');
    assert.equal(overlay.resolveBannerAlign(null), 'left');
  });

  it('applies alignment classes mutually exclusively to #stage and #idleSection', () => {
    const makeClassList = (initial = []) => {
      const set = new Set(initial);
      return {
        add: (...names) => names.forEach((n) => set.add(n)),
        remove: (...names) => names.forEach((n) => set.delete(n)),
        contains: (name) => set.has(name),
      };
    };
    const elements = {
      stage: { classList: makeClassList(['stage', 'is-hidden']) },
      idleSection: { classList: makeClassList(['idle-section']) },
    };
    const code = fs.readFileSync(path.join(ROOT_DIR, 'public/overlay.js'), 'utf8');
    const context = vm.createContext({
      __BANNER_TEST_MODE: true,
      console,
      setTimeout,
      clearTimeout,
      setInterval,
      clearInterval,
      document: {
        getElementById: (id) => elements[id] || null,
        querySelectorAll: () => [],
        createDocumentFragment: () => ({}),
        createElement: () => ({}),
        createTextNode: () => ({}),
      },
      window: {
        location: { origin: 'http://127.0.0.1:3737' },
        getSelection: () => null,
      },
      NodeFilter: { SHOW_TEXT: 4 },
      EventSource: class {},
    });
    context.globalThis = context;
    vm.runInContext(code, context, { filename: 'public/overlay.js' });
    const api = context.__bannerOverlay;

    for (const [input, expected] of [
      ['left', 'left'],
      ['center', 'center'],
      ['right', 'right'],
      ['invalid', 'left'],
    ]) {
      assert.equal(api.applyOverlayAlign(input), expected);
      for (const el of [elements.stage, elements.idleSection]) {
        assert.equal(el.classList.contains('align-left'), expected === 'left');
        assert.equal(el.classList.contains('align-center'), expected === 'center');
        assert.equal(el.classList.contains('align-right'), expected === 'right');
      }
    }
    assert.equal(elements.stage.classList.contains('is-hidden'), true);
  });

  it('defines stage alignment rules in overlay.css', () => {
    const css = fs.readFileSync(path.join(ROOT_DIR, 'public/overlay.css'), 'utf8');
    assert.match(css, /\.stage\.align-left\s*\{[^}]*justify-content:\s*flex-start;/);
    assert.match(css, /\.stage\.align-center\s*\{[^}]*justify-content:\s*center;/);
    assert.match(css, /\.stage\.align-right\s*\{[^}]*justify-content:\s*flex-end;/);
  });

  it('resolves and applies overlay and text scale CSS variables cleanly', () => {
    assert.equal(overlay.resolveOverlayScale(150), 150);
    assert.equal(overlay.resolveOverlayScale(10), 40);
    assert.equal(overlay.resolveOverlayScale(500), 250);
    assert.equal(overlay.resolveOverlayScale('bad'), 100);

    assert.equal(overlay.resolveOverlayTextScale(140), 140);
    assert.equal(overlay.resolveOverlayTextScale(10), 50);
    assert.equal(overlay.resolveOverlayTextScale(400), 200);
    assert.equal(overlay.resolveOverlayTextScale(undefined), 100);

    const vars = {};
    const elements = {
      stage: {
        style: {
          setProperty: (k, v) => {
            vars[k] = v;
          },
        },
      },
    };
    const code = fs.readFileSync(path.join(ROOT_DIR, 'public/overlay.js'), 'utf8');
    const context = vm.createContext({
      __BANNER_TEST_MODE: true,
      console,
      setTimeout,
      clearTimeout,
      setInterval,
      clearInterval,
      document: {
        getElementById: (id) => elements[id] || null,
        querySelectorAll: () => [],
        createDocumentFragment: () => ({}),
        createElement: () => ({}),
        createTextNode: () => ({}),
      },
      window: {
        location: { origin: 'http://127.0.0.1:3737' },
        getSelection: () => null,
      },
      NodeFilter: { SHOW_TEXT: 4 },
      EventSource: class {},
    });
    context.globalThis = context;
    vm.runInContext(code, context, { filename: 'public/overlay.js' });
    const api = context.__bannerOverlay;

    const resHigh = api.applyOverlayScale(180, 190);
    assert.equal(resHigh.overlayScale, 180);
    assert.equal(resHigh.overlayTextScale, 190);
    assert.equal(resHigh.changed, true);
    assert.equal(vars['--overlay-scale'], '1.8');
    assert.equal(vars['--text-scale'], '1.9');
    assert.equal(vars['--hud-text-scale'], '1.35');

    const resLow = api.applyOverlayScale(60, 50);
    assert.equal(resLow.overlayScale, 60);
    assert.equal(resLow.overlayTextScale, 50);
    assert.equal(vars['--overlay-scale'], '0.6');
    assert.equal(vars['--text-scale'], '0.5');
    assert.equal(vars['--hud-text-scale'], '0.7');
  });

  it('extends drum reel cleanly for long spins while preserving short reels', () => {
    const baseItems = [];
    for (let i = 0; i < 30; i += 1) {
      const n = i % 4;
      baseItems.push({ displayName: `User${n}`, login: `user${n}` });
    }
    baseItems[24] = { displayName: 'Winner', login: 'winner' };

    const shortReel = overlay.buildExtendedDrumReel(baseItems, 24, 3000);
    assert.equal(shortReel.reelItems.length, 30);
    assert.equal(shortReel.winningIndex, 24);
    assert.equal(shortReel.reelItems[24].login, 'winner');

    for (const ms of [15000, 30000, 60000]) {
      const extended = overlay.buildExtendedDrumReel(baseItems, 24, ms);
      assert.ok(extended.winningIndex > 24);
      assert.ok(extended.winningIndex <= 260);
      assert.equal(extended.reelItems.length, extended.winningIndex + 6);
      assert.equal(extended.reelItems[extended.winningIndex].login, 'winner');
      for (let i = 1; i < extended.reelItems.length; i += 1) {
        assert.notEqual(extended.reelItems[i].login, extended.reelItems[i - 1].login);
      }
    }
  });

  it('defines .overlay-frame scaling and alignment transform-origin rules in overlay.css', () => {
    const css = fs.readFileSync(path.join(ROOT_DIR, 'public/overlay.css'), 'utf8');
    assert.match(css, /\.overlay-frame\s*\{[^}]*transform:\s*scale\(var\(--overlay-scale,\s*1\)\);/);
    assert.match(css, /\.stage\.align-left\s+\.overlay-frame\s*\{[^}]*transform-origin:\s*left center;/);
    assert.match(css, /\.stage\.align-center\s+\.overlay-frame\s*\{[^}]*transform-origin:\s*center center;/);
    assert.match(css, /\.stage\.align-right\s+\.overlay-frame\s*\{[^}]*transform-origin:\s*right center;/);
  });

  it('exposes all 10 neutral overlay themes, resolves invalid names cleanly, and sets data-theme on #stage', () => {
    const expected = [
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
    assert.deepEqual(plain(overlay.OVERLAY_THEMES), expected);
    for (const theme of expected) {
      assert.equal(overlay.resolveOverlayTheme(theme), theme);
    }
    assert.equal(overlay.resolveOverlayTheme('unknown_theme'), 'obs_glass');
    assert.equal(overlay.resolveOverlayTheme(undefined), 'obs_glass');

    const attrs = {};
    const elements = {
      stage: {
        setAttribute: (k, v) => {
          attrs[k] = v;
        },
      },
    };
    const code = fs.readFileSync(path.join(ROOT_DIR, 'public/overlay.js'), 'utf8');
    const context = vm.createContext({
      __BANNER_TEST_MODE: true,
      console,
      setTimeout,
      clearTimeout,
      setInterval,
      clearInterval,
      document: {
        getElementById: (id) => elements[id] || null,
        querySelectorAll: () => [],
        createDocumentFragment: () => ({}),
        createElement: () => ({}),
        createTextNode: () => ({}),
      },
      window: {
        location: { origin: 'http://127.0.0.1:3737', search: '' },
        getSelection: () => null,
      },
      NodeFilter: { SHOW_TEXT: 4 },
      EventSource: class {},
    });
    context.globalThis = context;
    vm.runInContext(code, context, { filename: 'public/overlay.js' });
    const api = context.__bannerOverlay;

    for (const theme of expected) {
      assert.equal(api.applyOverlayTheme(theme), theme);
      assert.equal(attrs['data-theme'], theme);
    }
    assert.equal(api.applyOverlayTheme('bogus'), 'obs_glass');
    assert.equal(attrs['data-theme'], 'obs_glass');
  });

  it('defines CSS rules for all 10 neutral themes in overlay.css', () => {
    const css = fs.readFileSync(path.join(ROOT_DIR, 'public/overlay.css'), 'utf8');
    for (const theme of [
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
    ]) {
      assert.ok(
        css.includes(`.stage[data-theme='${theme}']`),
        `Missing CSS selector for theme ${theme}`,
      );
    }
    assert.ok(
      css.includes(".stage[data-theme='sakura_pink'] .hud-wrap"),
      'Missing .hud-wrap rule for sakura_pink',
    );
    assert.ok(
      css.includes(".stage[data-theme='sakura_pink'] .card-decor"),
      'Missing .card-decor rule for sakura_pink',
    );
    assert.ok(
      css.includes(".stage[data-theme='dynamic_pill'] .hud-wrap"),
      'Missing .hud-wrap rule for dynamic_pill',
    );
    assert.ok(
      css.includes(".stage[data-theme='golden_ticket'] .card-decor"),
      'Missing .card-decor rule for golden_ticket',
    );
    assert.ok(
      css.includes(".stage[data-theme='broadcast_ribbon'] .reel-section"),
      'Missing .reel-section rule for broadcast_ribbon',
    );
  });
});
