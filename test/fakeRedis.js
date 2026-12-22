// 시험용 가짜 Redis. 이 프로젝트가 쓰는 명령만 진짜와 같은 모양(RESP2)으로 답해요.
// 진짜 Redis 나 Dragonfly 로 확인하려면 TEST_REDIS_URL 을 주고 npm run test:redis 를 돌리세요.
import net from 'node:net';

const bulk = (v) => (v == null ? '$-1\r\n' : `$${Buffer.byteLength(v)}\r\n${v}\r\n`);
const array = (items) => `*${items.length}\r\n${items.map((i) => (typeof i === 'number' ? `:${i}\r\n` : bulk(i))).join('')}`;

export async function fakeRedis({ password = null, port = 0 } = {}) {
  const sockets = new Set();
  const f = {
    log: [],                // 받은 명령: ['INCRBY', 'agora:…', '1']
    muted: false,           // true 면 받기만 하고 답하지 않아요 (멈춘 서버)
    counters: new Map(),    // key → { n, until }
    subscribers: (channel) => [...sockets].filter((s) => s.channels.has(channel)).length,
    dropAll: () => { for (const s of sockets) s.destroy(); },
    close: () => new Promise((resolve) => { f.dropAll(); server.close(resolve); }),
  };

  const live = (key) => {
    const c = f.counters.get(key);
    if (c?.until && c.until <= Date.now()) { f.counters.delete(key); return null; }
    return c ?? null;
  };

  function run(s, [name, ...a]) {
    const cmd = name.toUpperCase();
    f.log.push([cmd, ...a]);
    if (cmd === 'AUTH') {
      s.authed = a.at(-1) === password;
      return s.authed ? '+OK\r\n' : '-WRONGPASS invalid username-password pair or user is disabled.\r\n';
    }
    if (password && !s.authed) return '-NOAUTH Authentication required.\r\n';
    if (s.channels.size && !['SUBSCRIBE', 'PING'].includes(cmd)) {
      return `-ERR Can't execute '${name.toLowerCase()}': only (P|S)SUBSCRIBE / (P|S)UNSUBSCRIBE / PING / QUIT / RESET are allowed in this context\r\n`;
    }
    switch (cmd) {
      case 'PING': return s.channels.size ? array(['pong', '']) : '+PONG\r\n';
      case 'SELECT': return '+OK\r\n';
      case 'INCRBY': {
        const c = live(a[0]) ?? { n: 0, until: 0 };
        c.n += Number(a[1]);
        f.counters.set(a[0], c);
        return `:${c.n}\r\n`;
      }
      case 'PEXPIRE': {
        const c = live(a[0]);
        if (!c) return ':0\r\n';
        c.until = Date.now() + Number(a[1]);
        return ':1\r\n';
      }
      case 'SUBSCRIBE':
        s.channels.add(a[0]);
        return array(['subscribe', a[0], s.channels.size]);
      case 'PUBLISH': {
        const to = [...sockets].filter((x) => x.channels.has(a[0]));
        for (const x of to) x.write(array(['message', a[0], a[1]]));
        return `:${to.length}\r\n`;
      }
      default: return `-ERR unknown command '${name}'\r\n`;
    }
  }

  // 요청은 늘 문자열 배열이에요: *2 $6 SELECT $1 2. 아직 다 안 왔으면 null
  function request(buf) {
    const eol = buf.indexOf('\r\n');
    if (eol < 0) return null;
    const args = [];
    let at = eol + 2;
    for (let i = Number(buf.toString('utf8', 1, eol)); i > 0; i--) {
      const e = buf.indexOf('\r\n', at);
      if (e < 0) return null;
      const end = e + 2 + Number(buf.toString('utf8', at + 1, e));
      if (buf.length < end + 2) return null;
      args.push(buf.toString('utf8', e + 2, end));
      at = end + 2;
    }
    return { args, rest: buf.subarray(at) };
  }

  const server = net.createServer((s) => {
    sockets.add(s);
    s.channels = new Set();
    s.authed = !password;
    s.setNoDelay(true);
    let buf = Buffer.alloc(0);
    s.on('error', () => {});
    s.on('close', () => sockets.delete(s));
    s.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      for (let r = request(buf); r; r = request(buf)) {
        buf = r.rest;
        const reply = run(s, r.args);
        if (!f.muted) s.write(reply);
      }
    });
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve); });
  f.port = server.address().port;
  f.url = `redis://${password ? `:${encodeURIComponent(password)}@` : ''}127.0.0.1:${f.port}`;
  return f;
}
