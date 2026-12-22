// 시험용: 서버 하나를 빈 포트에 따로 띄우고 주소를 알려 줘요 (redis.test.js 가 서버 두 대를 띄울 때 써요).
import { start } from '../server/index.js';

const server = await start(0);
const ready = () => process.send({ port: server.address().port });
if (server.listening) ready(); else server.once('listening', ready);
process.on('disconnect', () => process.exit(0)); // 시험이 끝나거나 죽으면 같이 끝나요
