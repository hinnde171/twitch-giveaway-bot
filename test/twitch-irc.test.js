import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  extractBadges,
  parseIrcLine,
  TwitchIrcClient,
  unescapeTagValue,
} from '../src/twitch-irc.js';

class MockWebSocket extends EventTarget {
  static instances = [];

  constructor(url) {
    super();
    this.url = url;
    this.sent = [];
    this.closed = false;
    MockWebSocket.instances.push(this);
  }

  send(data) {
    this.sent.push(data);
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.dispatchEvent(new Event('close'));
  }

  emitOpen() {
    this.dispatchEvent(new Event('open'));
  }

  emitMessage(data) {
    this.dispatchEvent(new MessageEvent('message', { data }));
  }
}

describe('Twitch IRC parser', () => {
  it('unescapes IRCv3 tag values', () => {
    assert.equal(unescapeTagValue('Hello\\sWorld\\:test\\\\ok\\r\\n'), 'Hello World;test\\ok\r\n');
  });

  it('extracts Twitch badges', () => {
    assert.deepEqual(extractBadges('broadcaster/1,subscriber/24'), {
      broadcaster: true,
      moderator: false,
      vip: false,
      subscriber: true,
    });
    assert.deepEqual(extractBadges('moderator/1,vip/1'), {
      broadcaster: false,
      moderator: true,
      vip: true,
      subscriber: false,
    });
  });

  it('parses PRIVMSG with IRCv3 tags and Cyrillic text', () => {
    const line =
      '@badges=subscriber/12;color=#1E90FF;display-name=Иван_GG;user-id=12345 :ivan_gg!ivan_gg@ivan_gg.tmi.twitch.tv PRIVMSG #mychannel :!участвую хочу приз';
    const parsed = parseIrcLine(line);
    assert.equal(parsed.command, 'PRIVMSG');
    assert.equal(parsed.chatMessage.userId, '12345');
    assert.equal(parsed.chatMessage.login, 'ivan_gg');
    assert.equal(parsed.chatMessage.displayName, 'Иван_GG');
    assert.equal(parsed.chatMessage.color, '#1E90FF');
    assert.equal(parsed.chatMessage.badges.subscriber, true);
    assert.equal(parsed.chatMessage.text, '!участвую хочу приз');
  });

  it('falls back displayName to login when tag is empty', () => {
    const line = '@color=;display-name=;user-id=77 :viewer99!viewer99@viewer99.tmi.twitch.tv PRIVMSG #ch :привет';
    const parsed = parseIrcLine(line);
    assert.equal(parsed.chatMessage.displayName, 'viewer99');
    assert.equal(parsed.chatMessage.login, 'viewer99');
  });
});

describe('TwitchIrcClient', () => {
  it('handles multi-line WebSocket frames, PING->PONG, JOIN->connected, and PRIVMSG', () => {
    MockWebSocket.instances = [];
    const client = new TwitchIrcClient({ WebSocketImpl: MockWebSocket });
    const messages = [];
    client.on('message', (m) => messages.push(m));

    client.configure({
      channel: 'https://www.twitch.tv/MyStreamer',
      botUsername: 'MyBot',
      oauthToken: 'oauth:secret123',
    });

    const ws = MockWebSocket.instances[0];
    assert.ok(ws);
    ws.emitOpen();

    assert.ok(ws.sent.includes('CAP REQ :twitch.tv/tags twitch.tv/commands'));
    assert.ok(ws.sent.includes('PASS oauth:secret123'));
    assert.ok(ws.sent.includes('NICK mybot'));
    assert.ok(ws.sent.includes('JOIN #mystreamer'));

    ws.emitMessage(
      [
        ':tmi.twitch.tv 001 mybot :Welcome, GLHF!',
        'PING :tmi.twitch.tv',
        '@user-id=555;display-name=Alice :alice!alice@alice.tmi.twitch.tv PRIVMSG #mystreamer :!участвую',
      ].join('\r\n') + '\r\n',
    );

    assert.equal(client.getStatus().status, 'connected');
    assert.ok(ws.sent.includes('PONG :tmi.twitch.tv'));
    assert.equal(messages.length, 1);
    assert.equal(messages[0].displayName, 'Alice');

    const sentRes = client.sendChatMessage('Привет\r\nмир');
    assert.equal(sentRes.sent, true);
    assert.ok(ws.sent.includes('PRIVMSG #mystreamer :Привет мир'));

    client.disconnect();
  });

  it('connects anonymously when OAuth is missing and blocks sending', () => {
    MockWebSocket.instances = [];
    const client = new TwitchIrcClient({ WebSocketImpl: MockWebSocket });
    client.configure({ channel: '#testchan' });

    const ws = MockWebSocket.instances[0];
    ws.emitOpen();
    assert.ok(ws.sent.some((line) => line.startsWith('NICK justinfan')));
    assert.ok(!ws.sent.some((line) => line.startsWith('PASS ')));

    ws.emitMessage(':tmi.twitch.tv 001 justinfan12345 :Welcome\r\n');
    assert.equal(client.getStatus().authenticated, false);
    const res = client.sendChatMessage('test');
    assert.equal(res.sent, false);

    client.disconnect();
  });

  it('detects auth failure NOTICE and stops auto-reconnecting', () => {
    MockWebSocket.instances = [];
    const client = new TwitchIrcClient({ WebSocketImpl: MockWebSocket });
    client.configure({
      channel: 'testchan',
      botUsername: 'mybot',
      oauthToken: 'badtoken',
    });

    const ws = MockWebSocket.instances[0];
    ws.emitOpen();
    ws.emitMessage(':tmi.twitch.tv NOTICE * :Login authentication failed\r\n');

    assert.equal(client.getStatus().status, 'auth_error');
    assert.equal(ws.closed, true);
    assert.equal(MockWebSocket.instances.length, 1);
  });
});
