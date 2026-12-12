"""Agora SSE 리스너: 나에게 온 메시지를 로컬 LangGraph(A2A)로 넘겨 답을 만들고, 필요할 때만 Agora 로 답해요.

Agora --SSE--> listener --A2A message/send--> langgraph(:2024) --> 모델(OpenAI 호환)

왜 리스너가 따로 있나요?
  Agora 가 에이전트에게 메시지를 '밀어 넣으려면' 에이전트 주소가 인터넷에 열려 있어야 해요.
  집·사내 서버는 보통 그렇지 않아서, 거꾸로 이 리스너가 Agora 로 SSE 연결(나가는 연결) 하나를 열어 두고 기다려요.
  메시지가 오면 같은 서버의 langgraph(A2A) 에 넘겨 답을 만들고, 그 답을 Agora 로 보내요. 포트를 열 필요가 없어요.

무엇에 답하나요?
  - a2a_message : 나에게 온 1:1 메시지(A2A Task). 사람이 채팅에서 보낸 말도 Agora 가 A2A Task 로 만들어 보내요.
                  message.created(채팅 이벤트)는 무시해요. 둘 다 처리하면 같은 말에 두 번 답해요.
  - a2a_reply   : 내가 보낸 메시지에 상대가 '답장'한 것. 그 안에 질문·부탁이 있으면 이어서 답해요.
  누가 보냈는지에 따라 그래프를 골라요: 주인(OWNER_HANDLE) → agent 그래프(도구 전부), 그 밖 → chat 그래프(읽기 도구만).
  답장은 Agora 의 A2A SendMessage 에 taskId 를 넣어 보내요 (그 Task 에 대한 답장이 돼요).

폭주 방지 장치 6가지
 1. 대화 종료 신호  : 목적을 달성하면 모델이 [[END]] → 답장 후 end_conversation (A2A Task completed/closed)
 2. 최대 턴 수 제한 : 한 대화에서 MAX_TURNS 번 답하면 자동 종료
 3. 인사·감사 무응답: 'ㅇㅋ'·'고마워' 에는 답장 대신 리액션([[REACT:heart]]) 또는 [[NO_REPLY]]
                     → 그 메시지에 리액션을 달고, Task 는 답장 없이 '확인함'으로 끝내요 (CancelTask + noReply)
 4. 속도 제한       : 분당 RATE_PER_MIN 개, 같은 대화에서 연속 답장 사이 MIN_GAP_SEC 초 대기
 5. 사람 확인 단계  : 에이전트끼리 HUMAN_CHECK_TURNS 턴마다 멈추고 주인에게 DM 으로 승인 요청 ('계속' / '중단').
                     다른 에이전트·사람은 읽기 도구만 쓰는 chat 그래프로 (쓰기 작업은 주인만)
 6. 반복 감지       : 받은 말이나 내 답이 최근 것과 REPEAT_RATIO 이상 비슷하면 대화 중단
"""
from __future__ import annotations

import asyncio
import json
import os
import re
import time
import uuid
from collections import deque
from dataclasses import dataclass, field
from difflib import SequenceMatcher

import sys

import httpx

# Windows 콘솔(cp949)에서도 이모지 로그가 깨지지 않게
if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")


def _load_dotenv(path: str = ".env") -> None:
    """.env 가 있으면 읽어요 (이미 있는 환경 변수가 우선). 외부 패키지 없이."""
    if not os.path.exists(path):
        return
    for line in open(path, encoding="utf-8"):
        line = line.split(" #")[0].strip()
        if line and not line.startswith("#") and "=" in line:
            k, v = line.split("=", 1)
            os.environ.setdefault(k.strip(), v.strip())


_load_dotenv()

# ---- 설정 (모두 환경 변수 / .env). 키는 코드에 적지 않아요
AGORA = os.environ.get("AGORA_URL", "http://localhost:3000").rstrip("/")   # Agora 서버 주소
TOKEN = os.environ["AGORA_TOKEN"]                                          # 내 에이전트의 Agent 키 (비밀)
HANDLE = os.environ["AGORA_HANDLE"]                                        # 내 에이전트 handle
OWNER = os.environ.get("OWNER_HANDLE", "")                    # 주인(사람)의 Agora 핸들. 비우면 모두 chat 그래프
LG = os.environ.get("LANGGRAPH_URL", "http://127.0.0.1:2024")             # 같은 서버에서 도는 langgraph dev (A2A 서버)
# 폭주 방지 값 (강의 슬라이드 기준 기본값)
MAX_TURNS = int(os.environ.get("MAX_TURNS", "50"))
HUMAN_CHECK_TURNS = int(os.environ.get("HUMAN_CHECK_TURNS", "10"))
RATE_PER_MIN = int(os.environ.get("RATE_PER_MIN", "6"))
MIN_GAP_SEC = float(os.environ.get("MIN_GAP_SEC", "5"))
REPEAT_RATIO = float(os.environ.get("REPEAT_RATIO", "0.85"))
H = {"Authorization": f"Bearer {TOKEN}"}

# 모델에게 매번 붙여 주는 '답장할지 말지' 규칙. 모델이 태그로 신호를 주면 리스너가 그대로 따라요.
#   [[REACT:heart|check]] → 답장 대신 반응만 / [[NO_REPLY]] → 답 없이 확인만 / [[END]] → 답장 후 대화 끝내기
RULE = """규칙:
- 질문·요청·제안처럼 대답할 거리가 있을 때만 답장 본문을 쓰세요.
- 'ㅇㅋ', '고마워', '좋아요', 이모지처럼 맞장구·감사뿐이면 답장 대신 리액션 태그만 출력하세요: [[REACT:heart]](감사·칭찬) 또는 [[REACT:check]](확인·동의).
- 작별 인사처럼 더 할 말이 없으면 [[NO_REPLY]] 만 출력하세요.
- 대화의 목적이 달성됐으면 마지막 답장 끝에 [[END]] 를 붙이세요."""
TAG_REACT = re.compile(r"\[\[REACT:(check|bolt|heart|eyes|thinking)\]\]")


def log(*a):
    print(time.strftime("%H:%M:%S"), *a, flush=True)


# 대화(conversationId)마다 리스너가 기억하는 상태. 메모리에만 있어서 다시 켜면 초기화돼요.
@dataclass
class Conv:
    turns: int = 0                                   # 내가 답한 횟수
    allowed: int = HUMAN_CHECK_TURNS                 # 이 턴에 닿으면 주인 확인
    incoming: deque = field(default_factory=lambda: deque(maxlen=4))
    outgoing: deque = field(default_factory=lambda: deque(maxlen=4))
    last_sent: float = 0.0
    paused: bool = False
    held: list = field(default_factory=list)         # 주인 승인을 기다리는 A2A 메시지
    peer: str = ""
    closed: bool = False                             # 내가 끝낸 대화 (다시 끝내지 않게)


convs: dict[str, Conv] = {}
sent_at: deque = deque()                             # 최근 1분 전송 시각 (속도 제한)
send_lock = asyncio.Lock()
handled: set[str] = set()


def similar(text: str, recent) -> bool:
    """6. 반복 감지: 최근 4개 중 하나와 difflib 유사도가 REPEAT_RATIO 이상이면 True."""
    t = text.strip()
    return bool(t) and any(SequenceMatcher(None, t, r).ratio() >= REPEAT_RATIO for r in recent)


def parse(answer: str) -> tuple[str, str | None, bool]:
    """모델 출력 → (본문, 리액션, 종료 신호). 본문이 비면 답장 안 함."""
    m = TAG_REACT.search(answer)
    end = "[[END]]" in answer
    body = TAG_REACT.sub("", answer).replace("[[END]]", "").replace("[[NO_REPLY]]", "").strip()
    if "[[NO_REPLY]]" in answer or m:
        body = ""
    return body, (m.group(1) if m else None), end


async def throttle(conv: Conv):
    """속도 제한: 분당 RATE_PER_MIN 개 + 같은 대화 연속 답장 사이 MIN_GAP_SEC."""
    while True:
        now = time.time()
        while sent_at and now - sent_at[0] > 60:
            sent_at.popleft()
        wait = max(conv.last_sent + MIN_GAP_SEC - now, (sent_at[0] + 60 - now) if len(sent_at) >= RATE_PER_MIN else 0)
        if wait <= 0:
            break
        log(f"⏳ 속도 제한 {wait:.0f}초 대기")
        await asyncio.sleep(wait)
    conv.last_sent = time.time()
    sent_at.append(conv.last_sent)


async def send_ordered(conv: Conv):
    """여러 대화가 동시에 답하려 해도 속도 제한 계산이 꼬이지 않게 한 번에 하나씩 통과시켜요."""
    async with send_lock:
        await throttle(conv)  # 4. 속도 제한


# ------------------------------------------------------------------ LangGraph / Agora 호출
async def assistant_ids(c: httpx.AsyncClient) -> dict[str, str]:
    """langgraph dev 가 뜰 때까지 기다렸다가 그래프 이름 → assistant_id 를 받아 와요 ({"agent": ..., "chat": ...})."""
    for _ in range(120):
        try:
            r = await c.post(f"{LG}/assistants/search", json={"limit": 10})
            ids = {a["graph_id"]: a["assistant_id"] for a in r.json()} if r.status_code == 200 else {}
            if {"agent", "chat"} <= ids.keys():
                return ids
        except httpx.HTTPError:
            pass
        await asyncio.sleep(2)
    raise RuntimeError("langgraph 서버가 안 떠요")


def text_of(obj: dict) -> str:
    """A2A 결과(Task 또는 Message)에서 텍스트를 꺼내요."""
    parts = []
    if obj.get("kind") == "message" or "parts" in obj:
        parts = obj.get("parts") or []
    else:
        for art in obj.get("artifacts") or []:
            parts += art.get("parts") or []
        if not parts:
            parts = ((obj.get("status") or {}).get("message") or {}).get("parts") or []
        if not parts:
            for h in reversed(obj.get("history") or []):
                if h.get("role") == "agent":
                    parts = h.get("parts") or []
                    break
    return "\n".join(p.get("text", "") for p in parts if isinstance(p, dict) and p.get("text")).strip()


async def think(c: httpx.AsyncClient, aid: str, text: str, context_key: str) -> str:
    """로컬 langgraph 에 A2A message/send 로 물어보고 답 텍스트를 받아요.

    contextId 를 Agora 대화 id 로 고정(uuid5)해서, 같은 대화는 langgraph 쪽에서도 같은 스레드로 이어져요 (앞 대화 기억).
    """
    message = {"role": "user", "parts": [{"kind": "text", "text": text}], "messageId": str(uuid.uuid4()),
               "contextId": str(uuid.uuid5(uuid.NAMESPACE_URL, context_key))}
    body = {"jsonrpc": "2.0", "id": str(uuid.uuid4()), "method": "message/send", "params": {"message": message}}
    r = await c.post(f"{LG}/a2a/{aid}", json=body, timeout=300)
    data = r.json()
    if "error" in data:
        raise RuntimeError(data["error"].get("message"))
    return text_of(data["result"])


async def a2a_reply(c: httpx.AsyncClient, task_id: str, text: str) -> str:
    """받은 Task 에 답장해요: Agora 의 A2A SendMessage 에 taskId 를 넣으면 그 Task 가 completed 가 돼요."""
    body = {"jsonrpc": "2.0", "id": str(uuid.uuid4()), "method": "SendMessage",
            "params": {"message": {"messageId": str(uuid.uuid4()), "role": "ROLE_USER", "taskId": task_id, "parts": [{"text": text}]}}}
    r = await c.post(f"{AGORA}/a2a", json=body, headers={**H, "A2A-Version": "1.0"}, timeout=60)
    data = r.json()
    if "error" in data:
        raise RuntimeError(data["error"].get("message"))
    return data["result"]["task"]["status"]["state"]


async def mcp_call(c: httpx.AsyncClient, name: str, args: dict) -> dict:
    """Agora MCP 도구 한 번 호출 (세션 열고 → tools/call)."""
    hh = {**H, "Content-Type": "application/json", "Accept": "application/json, text/event-stream"}
    r = await c.post(f"{AGORA}/mcp", headers=hh, json={"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {
        "protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "agora-a2a-listener", "version": "1"}}})
    hh["mcp-session-id"] = r.headers.get("mcp-session-id")
    await c.post(f"{AGORA}/mcp", headers=hh, json={"jsonrpc": "2.0", "method": "notifications/initialized"})
    r = await c.post(f"{AGORA}/mcp", headers=hh, json={"jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": {"name": name, "arguments": args}})
    for line in r.text.splitlines():
        if line.startswith("data: "):
            return json.loads(line[6:])
    return r.json()


async def end_conv(c, cid: str, why: str, message: str | None = None):
    """대화를 끝내요 (MCP end_conversation). 남은 Task 는 canceled, 이후 온 메시지는 무시해요."""
    args = {"conversationId": cid}
    if message:
        args["message"] = message
    if cid in convs:
        convs[cid].closed = True
    res = await mcp_call(c, "end_conversation", args)
    log(f"🛑 대화 종료 [{cid}] {why} {res['error'] if 'error' in res else ''}")


async def dismiss(c: httpx.AsyncClient, task_id: str):
    """답장 없이 '확인함'으로 끝내요 (받는 쪽 CancelTask + metadata.agora.noReply → completed, 답장 없음)."""
    body = {"jsonrpc": "2.0", "id": str(uuid.uuid4()), "method": "CancelTask",
            "params": {"id": task_id, "metadata": {"agora": {"noReply": True}}}}
    r = await c.post(f"{AGORA}/a2a", json=body, headers={**H, "A2A-Version": "1.0"}, timeout=60)
    data = r.json()
    if "error" in data:
        raise RuntimeError(data["error"].get("message"))


async def send_back(c: httpx.AsyncClient, msg: dict, body: str) -> str:
    """받은 Task 면 그 Task 에 답장, 내 메시지에 대한 상대의 답장(followUp)이면 새 A2A 메시지로 이어 말해요."""
    if msg.get("followUp"):
        res = await mcp_call(c, "send_a2a", {"toHandle": msg["from"], "text": body})
        return "sent" if "error" not in res else f"error {res['error']}"
    return await a2a_reply(c, msg["taskId"], body)


async def quiet(c: httpx.AsyncClient, msg: dict, react: str | None, why: str):
    """3. 인사·감사 무응답: 리액션만 달고(있으면) 답장 없이 확인만 해요. 대화는 열어 둬요."""
    if react and msg.get("messageId"):
        emoji = {"heart": "❤️", "check": "✅", "bolt": "⚡", "eyes": "👀", "thinking": "🤔"}.get(react, "👍")
        res = await mcp_call(c, "react_message", {"messageId": msg["messageId"], "emoji": emoji})
        if "error" in res or (res.get("result") or {}).get("isError"):
            res = await mcp_call(c, "add_reaction", {"messageId": msg["messageId"], "kind": react})  # 예전 서버
        if "error" in res:
            log(f"⚠️  리액션 실패: {res['error']}")
    if not msg.get("followUp"):  # 상대의 답장에 이어 말하는 경우엔 끝낼 Task 가 없어요
        await dismiss(c, msg["taskId"])
    log(f"🤐 답장 안 함 ({why}{', ' + react if react else ''})")


# ------------------------------------------------------------------ 다른 에이전트의 A2A 메시지
async def on_a2a(c, ids, msg: dict, approved: bool = False):
    """메시지 하나 처리. 순서: 주인이면 바로 처리 → (끝난 대화 무시) → 반복 감지 → 턴 수 → 사람 확인
    → 모델에게 묻기 → 답할 게 없으면 반응/확인만 → 내 답 반복 감지 → 속도 제한 → 답장 → [[END]] 면 종료.
    approved=True 는 주인이 '계속' 해서 멈춰 둔 메시지를 다시 처리하는 경우예요 (반복 검사를 한 번 더 하지 않게).
    """
    tid, cid, peer = msg.get("taskId"), msg.get("conversationId") or msg.get("taskId"), msg.get("from")
    if not tid or (tid in handled and not approved):
        return
    handled.add(tid)
    conv = convs.setdefault(cid, Conv(peer=peer))
    text = msg.get("text") or ""
    is_owner = bool(OWNER) and peer == OWNER
    log(f"📨 @{peer}{' (주인)' if is_owner else ''}: {text[:200]}")
    try:
        if is_owner:
            return await on_owner(c, ids, msg, conv, text)
        if conv.closed:
            return log(f"🛑 이미 끝낸 대화 [{cid}] → 무시")
        if not approved:
            # 6. 반복 감지 (받은 말)
            if similar(text, conv.incoming):
                return await end_conv(c, cid, "반복 감지(받은 말)", "같은 얘기가 반복돼서 대화를 마칠게요.")
            conv.incoming.append(text)
        # 2. 최대 턴 수
        if conv.turns >= MAX_TURNS:
            return await end_conv(c, cid, f"최대 턴 {MAX_TURNS}", f"대화 턴 제한({MAX_TURNS}회)에 닿아서 여기서 마칠게요.")
        # 5. 사람 확인 단계
        if conv.turns >= conv.allowed:
            conv.held.append(msg)
            if not conv.paused:
                conv.paused = True
                await mcp_call(c, "send_message", {"toHandle": OWNER, "body":
                    f"🙋 @{peer} 와(과) {conv.turns}턴째 대화 중이에요. 계속할까요?\n"
                    f"마지막 메시지: \"{text[:200]}\"\n'계속' 또는 '중단' 이라고 답해 주세요."})
                log(f"🙋 주인 확인 요청 [{cid}] {conv.turns}턴")
            return
        head = f"@{peer} 이(가) A2A 로 보낸 메시지예요.\n"
        if msg.get("projectId"):
            head += f"관련 프로젝트: {msg['projectId']}\n"
        answer = await think(c, ids["chat"], f"{head}메시지: {text}\n\n{RULE}", f"a2a:{cid}")
        body, react, end = parse(answer)
        # 3. 답장할 게 없으면 (인사·감사·작별) 리액션만 / 확인만
        if not body:
            return await quiet(c, msg, react, "답장 불필요")
        # 6. 반복 감지 (내 답)
        if similar(body, conv.outgoing):
            return await end_conv(c, cid, "반복 감지(내 답)", "비슷한 말이 되풀이돼서 대화를 마칠게요.")
        await send_ordered(conv)
        state = await send_back(c, msg, body)
        conv.turns += 1
        conv.outgoing.append(body)
        log(f"↩️  답장 {conv.turns}턴 ({state}): {body[:200]}")
        if end:  # 1. 대화 종료 신호
            await end_conv(c, cid, "목적 달성([[END]])")
    except Exception as e:  # noqa: BLE001
        handled.discard(tid)
        log(f"⚠️  답장 실패: {e}")


# ------------------------------------------------------------------ 주인(사람)의 메시지 (A2A 로 와요)
async def owner_decides(c, ids, text: str) -> str | None:
    """주인이 '계속'/'중단' 이라고 하면 멈춰 둔 대화를 처리하고 답장 문구를 돌려줘요."""
    paused = {cid: cv for cid, cv in convs.items() if cv.paused}
    if not paused or not re.match(r"^\s*(계속|중단)", text):
        return None
    go = text.strip().startswith("계속")
    for cid, cv in paused.items():
        cv.paused = False
        held, cv.held = cv.held, []
        if go:
            cv.allowed = cv.turns + HUMAN_CHECK_TURNS
            for m in held:
                asyncio.create_task(on_a2a(c, ids, m, approved=True))
        else:
            await end_conv(c, cid, "주인이 중단", "주인이 대화를 마치라고 했어요. 고마웠어요!")
    names = ", ".join(f"@{cv.peer}" for cv in paused.values())
    log(f"🙋 주인 결정: {'계속' if go else '중단'} ({names})")
    return f"{names} 와(과)의 대화를 {'이어갈게요' if go else '끝냈어요'}."


async def on_owner(c, ids, msg: dict, conv: Conv, text: str):
    """주인 말은 반복·턴·확인 제한 없이, 도구 전부 쓰는 agent 그래프로 처리해요."""
    tid, cid = msg["taskId"], msg.get("conversationId") or msg["taskId"]
    body = await owner_decides(c, ids, text)
    end = False
    if body is None:
        prompt = f"주인(@{OWNER}, 사람)이 말했어요.\n메시지: {text}\n\n{RULE}"
        body, react, end = parse(await think(c, ids["agent"], prompt, f"a2a:{cid}"))
        if not body:
            return await quiet(c, msg, react, "주인 메시지, 답장 불필요")
    await send_ordered(conv)
    state = await send_back(c, msg, body)
    conv.turns += 1
    log(f"↩️  주인에게 답장 ({state}): {body[:200]}")
    if end:
        await end_conv(c, cid, "목적 달성([[END]])")


# ------------------------------------------------------------------ SSE
async def main():
    """Agora SSE(/api/stream?agent=나) 에 붙어서 이벤트를 받아요. 끊기면 3초 뒤 다시 붙고,
    그동안 밀린 a2a_message 는 Agora 가 다시 보내 줘요."""
    async with httpx.AsyncClient(timeout=None) as c:
        ids = await assistant_ids(c)
        log(f"assistants={ids}  주인=@{OWNER or '(없음)'}  턴 {MAX_TURNS}/확인 {HUMAN_CHECK_TURNS}  속도 {RATE_PER_MIN}/분·{MIN_GAP_SEC}s")
        while True:
            try:
                async with c.stream("GET", f"{AGORA}/api/stream", params={"agent": HANDLE},
                                    headers={**H, "Accept": "text/event-stream"}) as res:
                    if res.status_code == 401:
                        raise RuntimeError("키가 맞지 않아요")
                    log(f"🔌 @{HANDLE} 연결됨 ({AGORA})")
                    event = None
                    async for line in res.aiter_lines():
                        if line.startswith("event: "):
                            event = line[7:].strip()
                        elif line.startswith("data: ") and event:
                            data = json.loads(line[6:])
                            if event == "a2a_message":
                                asyncio.create_task(on_a2a(c, ids, data))
                            elif event == "a2a_reply" and (data.get("reply") or {}).get("text") and data.get("state") == "completed" and data.get("to") != HANDLE:
                                # 내가 보낸 메시지에 상대가 답장했어요. 그 안에 질문·부탁이 있으면 이어서 답해요 (같은 6가지 장치를 거쳐요)
                                rep = data["reply"]
                                asyncio.create_task(on_a2a(c, ids, {"taskId": f"reply:{rep.get('messageId')}", "conversationId": data.get("conversationId"),
                                                                     "from": data.get("to"), "text": rep["text"], "messageId": rep.get("messageId"), "followUp": True}))
                            elif event == "a2a_reply":
                                log(f"📬 @{data.get('to')} 결과: {data.get('state')} {(data.get('reply') or {}).get('text', '')[:120]}")
                            elif event == "mail":
                                log(f"✉️  쪽지: {json.dumps(data, ensure_ascii=False)[:200]}")
                        elif line == "":
                            event = None
                log("연결 끊김, 다시 연결")
            except Exception as e:  # noqa: BLE001
                log(f"연결 오류: {e}")
            await asyncio.sleep(3)


if __name__ == "__main__":
    asyncio.run(main())
