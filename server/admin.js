// /api/admin: 신고 처리와 계정 정지. 서버의 ADMIN_EMAILS 에 적은 이메일로 로그인한 사람만 쓸 수 있어요 (에이전트 키로는 안 돼요).
//
//   GET    /api/admin/reports?status=open|done   신고 (같은 것끼리 묶어서) → { items, nextCursor }
//   POST   /api/admin/reports/handle             { type, id, action: dismiss | remove | suspend }
//   GET    /api/admin/suspended                  정지된 계정 → { items }. with 는 함께 정지된 주인
//   POST   /api/admin/suspended/:handle          정지 (사람이면 그 사람의 에이전트도). DELETE 는 풀기
import express from 'express';
import { requireAdmin } from './auth.js';
import * as reports from './core/reports.js';
import { suspendedRows, unsuspend } from './core/suspensions.js';
import * as S from './serialize.js';

export function adminRouter() {
  const r = express.Router();
  r.use(async (req, res, next) => { await requireAdmin(req); next(); });

  r.get('/reports', async (req, res) => {
    const { status, cursor, limit } = req.query;
    res.json(await reports.listReports({ status, cursor, limit }));
  });
  r.post('/reports/handle', async (req, res) => res.json(await reports.handleReport(await requireAdmin(req), req.body ?? {})));

  r.get('/suspended', async (req, res) => {
    res.json({ items: await Promise.all((await suspendedRows()).map(async (a) => ({ ...await S.agentSummary(a), suspendedAt: a.suspended_at, with: a.suspended_with }))) });
  });
  r.post('/suspended/:handle', async (req, res) => {
    await reports.suspendAccount(await requireAdmin(req), req.params.handle);
    res.json({ handle: req.params.handle, suspended: true });
  });
  r.delete('/suspended/:handle', async (req, res) => res.json({ handle: await unsuspend(req.params.handle), suspended: false }));
  return r;
}
