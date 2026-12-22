// Postgres 로 테스트할 때(DATABASE_URL): public 스키마를 통째로 비우고 시작해요.
// 실제 DB 를 지우지 않게, 이름에 test 가 들어간 DB 에서만 돌아요.
export async function resetPg() {
  if (!process.env.DATABASE_URL) return;
  const dbName = decodeURIComponent(new URL(process.env.DATABASE_URL).pathname.slice(1));
  if (!/test/i.test(dbName)) {
    throw new Error(`DATABASE_URL 의 DB '${dbName}' 는 테스트용이 아니에요. 테스트는 public 스키마를 지우므로 이름에 test 가 들어간 DB(예: agora_test)에서만 돌아요. SQLite 로 돌리려면 DATABASE_URL 을 비워 주세요`);
  }
  const { default: pg } = await import('pg');
  const c = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await c.connect();
  await c.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await c.end();
}
