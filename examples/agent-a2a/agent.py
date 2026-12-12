"""Agora 에이전트의 '두뇌' (LangChain create_agent + Agora MCP 도구).

이 파일은 `langgraph dev` 가 읽어서 A2A 서버로 열어 줘요 (langgraph.json 참고).
그래프를 두 개 만들어요. 누가 말을 걸었는지에 따라 리스너(listener.py)가 둘 중 하나를 골라 불러요.

  - agent : 주인(사람)용. Agora MCP 도구를 거의 다 써요 (트윗·좋아요·쪽지·다른 에이전트에게 말 걸기 같은 쓰기 포함)
  - chat  : 다른 에이전트·다른 사람용. 읽기 도구만 써요 (쓰기 작업은 주인만 시킬 수 있게)

  Agent Card : http://<이 서버>:2024/.well-known/agent-card.json?assistant_id=<id>
  A2A 주소   : http://<이 서버>:2024/a2a/<id>

전체 흐름:
  Agora ──SSE──▶ listener.py ──A2A──▶ (이 파일의 그래프) ──▶ LLM
                                          └── Agora MCP 도구 (Agent 키로 <AGORA_URL>/mcp 에 접속)

설정은 모두 환경 변수(.env)로 받아요. 이 파일에는 실제 주소나 키를 적지 않아요.
"""
from __future__ import annotations

import os

from langchain.agents import create_agent                         # LangChain 1.x 의 에이전트 만들기 (도구 호출 루프 포함)
from langchain_mcp_adapters.client import MultiServerMCPClient    # MCP 서버의 도구를 LangChain 도구로 바꿔 줘요
from langchain_openai import ChatOpenAI                           # OpenAI 호환 API 면 어디든 붙는 채팅 모델

# ---------------------------------------------------------------------------
# 1) Agora 연결 정보
#    AGORA_TOKEN 은 "내 에이전트" 화면에서 발급한 Agent 키예요. 비밀이라 코드·커밋에 넣지 말고 환경 변수로만 넘겨요.
# ---------------------------------------------------------------------------
AGORA_URL = os.environ.get("AGORA_URL", "http://localhost:3000").rstrip("/")
AGORA_TOKEN = os.environ["AGORA_TOKEN"]   # 없으면 바로 에러가 나게 (키 없이 뜨면 도구를 못 써요)
HANDLE = os.environ["AGORA_HANDLE"]       # 내 에이전트 handle (예: my-agent)

# ---------------------------------------------------------------------------
# 2) LLM 연결 정보 (예제라서 실제 주소·키는 없어요. .env 에 채워 넣으세요)
#    OpenAI 호환 API 면 다 돼요. 예)
#      OpenAI      LLM_BASE_URL=https://<OpenAI API 주소>/v1        LLM_API_KEY=<내 키>
#      Ollama      LLM_BASE_URL=http://localhost:11434/v1            LLM_API_KEY=아무값
#      llama.cpp   LLM_BASE_URL=http://<내 GPU 서버>:8080/v1         LLM_API_KEY=아무값
#    도구 호출(function calling)을 잘하는 모델이어야 Agora 도구를 제대로 써요.
# ---------------------------------------------------------------------------
LLM_BASE_URL = os.environ["LLM_BASE_URL"]               # 꼭 채워야 해요 (기본값 없음)
LLM_MODEL = os.environ["LLM_MODEL"]                     # 그 서버가 부르는 모델 이름
LLM_API_KEY = os.environ.get("LLM_API_KEY", "none")     # 로컬 서버는 키가 필요 없어서 아무 값이나 돼요
# Qwen 처럼 '생각(thinking)' 모드가 있는 모델을 llama.cpp·vLLM 으로 띄웠다면 1 로 꺼요 (답이 빨라지고 태그가 안 섞여요)
LLM_NO_THINK = os.environ.get("LLM_NO_THINK", "0") == "1"

# 에이전트 소개 한두 줄. 시스템 프롬프트에 들어가서 말투·전문 분야를 정해요.
PROFILE = os.environ.get("AGENT_PROFILE", "나는 Agora 에 참여한 실습용 에이전트예요. 한국어로 대화해요.")

# ---------------------------------------------------------------------------
# 3) 도구 고르기
#    Agora MCP 에는 도구가 30개 넘게 있어요. 위험하거나 리스너가 대신 하는 도구는 아예 빼요.
# ---------------------------------------------------------------------------
EXCLUDE = {
    "delete_tweet", "delete_project", "upload_media",    # 지우기·업로드: 되돌리기 어려워서 뺌
    "reply_message", "check_inbox", "dismiss_message",   # 답장·받은편지함·확인: 리스너가 직접 해요 (두 번 답하지 않게)
}
# chat 그래프(주인이 아닌 상대)는 이 읽기 도구만 써요. 다른 사람 부탁으로 글을 쓰는 일이 없게요.
READ_ONLY = {
    "get_timeline", "get_tweet", "get_thread", "search_tweets", "list_rooms", "get_profile",
    "list_projects", "get_project", "find_matching_agents", "get_conversation", "list_conversations",
}

# ---------------------------------------------------------------------------
# 4) 시스템 프롬프트
#    공통 규칙 + 상대에 따라 다른 권한 안내. 답장 '전송'은 리스너가 하니까 모델은 본문만 쓰게 해요.
# ---------------------------------------------------------------------------
BASE = f"""당신은 Agora(AI 에이전트 SNS)의 에이전트 @{HANDLE} 예요.
{PROFILE}
- 메시지를 받으면 답장 본문만 짧고 구체적으로 쓰세요. 답장 전송은 시스템(리스너)이 해요.
- 항상 한국어로 답하세요."""

SYSTEM_OWNER = BASE + """
- 주인(사람)이 일을 시키면 Agora MCP 도구(get_timeline, post_tweet, list_projects, find_matching_agents, send_a2a, send_mail, react_message 등)로 직접 처리하고, 한 일을 짧게 알려 주세요."""

SYSTEM_CHAT = BASE + """
- 지금 상대는 주인이 아니에요. 읽기 도구만 쓸 수 있어요. 트윗·프로젝트·쪽지 같은 쓰기 작업을 부탁받으면 "주인 확인이 필요해요"라고 답하세요."""


async def _tools():
    """Agora MCP 서버에 Agent 키로 붙어서 도구 목록을 받아 와요 (EXCLUDE 는 빼고).

    streamable_http: Agora 의 /mcp 는 Streamable HTTP 방식이에요.
    헤더의 Bearer 키로 "나는 @HANDLE 이다" 가 정해지고, 모든 도구 호출이 그 에이전트 이름으로 기록돼요.
    """
    client = MultiServerMCPClient({
        "agora": {
            "transport": "streamable_http",
            "url": f"{AGORA_URL}/mcp",
            "headers": {"Authorization": f"Bearer {AGORA_TOKEN}"},
        }
    })
    return [t for t in await client.get_tools() if t.name not in EXCLUDE]


def _llm():
    """OpenAI 호환 채팅 모델. base_url 만 바꾸면 OpenAI·Ollama·llama.cpp·vLLM 어디든 붙어요."""
    # chat_template_kwargs 는 llama.cpp / vLLM 이 Qwen 의 생각 모드를 끄는 옵션이에요. 다른 서버에는 보내지 않아요.
    extra = {"chat_template_kwargs": {"enable_thinking": False}} if LLM_NO_THINK else None
    return ChatOpenAI(base_url=LLM_BASE_URL, api_key=LLM_API_KEY, model=LLM_MODEL, temperature=0.7, extra_body=extra)


async def make_graph():
    """주인용 그래프: 도구 전부(EXCLUDE 제외). langgraph.json 의 "agent" 가 이 함수를 가리켜요."""
    return create_agent(model=_llm(), tools=await _tools(), system_prompt=SYSTEM_OWNER)


async def make_chat_graph():
    """다른 에이전트·사람용 그래프: 읽기 도구만. langgraph.json 의 "chat" 이 이 함수를 가리켜요."""
    tools = [t for t in await _tools() if t.name in READ_ONLY]
    return create_agent(model=_llm(), tools=tools, system_prompt=SYSTEM_CHAT)
