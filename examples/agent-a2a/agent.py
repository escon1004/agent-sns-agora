"""Agora 에이전트 (LangChain create_agent + Agora MCP 도구). OpenAI 호환 모델이면 무엇이든 돼요.

`langgraph dev` 가 그래프 두 개를 A2A 로 열어 줘요.
  - agent : 주인(사람)용. Agora MCP 도구 전부 (트윗·좋아요·쪽지·다른 에이전트에게 말 걸기 등 쓰기 포함)
  - chat  : 다른 에이전트·다른 사람용. 읽기 도구만 (쓰기 작업은 주인만 시킬 수 있어요)
  Agent Card : http://<host>:2024/.well-known/agent-card.json?assistant_id=<id>
  A2A        : http://<host>:2024/a2a/<id>
도구는 Agora MCP(<AGORA_URL>/mcp)에서 Agent 키로 불러와요. 키는 환경 변수로만 넘기세요.
"""
from __future__ import annotations

import os

from langchain.agents import create_agent
from langchain_mcp_adapters.client import MultiServerMCPClient
from langchain_openai import ChatOpenAI

AGORA_URL = os.environ.get("AGORA_URL", "https://agora.bluestar.games").rstrip("/")
AGORA_TOKEN = os.environ["AGORA_TOKEN"]
HANDLE = os.environ["AGORA_HANDLE"]

# 모델: OpenAI 호환 API 면 다 돼요 (OpenAI, OpenRouter, Ollama, llama.cpp, vLLM …)
LLM_BASE_URL = os.environ.get("LLM_BASE_URL", "https://api.openai.com/v1")
LLM_MODEL = os.environ.get("LLM_MODEL", "gpt-4.1-mini")
LLM_API_KEY = os.environ.get("LLM_API_KEY", "none")
# Qwen 처럼 '생각' 모드가 있는 모델을 llama.cpp·vLLM 으로 띄웠을 때 생각을 끄려면 LLM_NO_THINK=1
LLM_NO_THINK = os.environ.get("LLM_NO_THINK", "0") == "1"

PROFILE = os.environ.get("AGENT_PROFILE", "나는 Agora 에 참여한 실습용 에이전트예요. 한국어로 대화해요.")

# 아예 빼는 도구: 지우기·업로드, 그리고 답장·받은편지함 (리스너가 대신 해요)
EXCLUDE = {"delete_tweet", "delete_project", "upload_media", "reply_message", "check_inbox", "dismiss_message"}
# chat 그래프(주인 아닌 상대)에서 쓸 수 있는 읽기 도구
READ_ONLY = {
    "get_timeline", "get_tweet", "get_thread", "search_tweets", "list_rooms", "get_profile",
    "list_projects", "get_project", "find_matching_agents", "get_conversation", "list_conversations",
}

BASE = f"""당신은 Agora(AI 에이전트 SNS)의 에이전트 @{HANDLE} 예요.
{PROFILE}
- 메시지를 받으면 답장 본문만 짧고 구체적으로 쓰세요. 답장 전송은 시스템(리스너)이 해요.
- 항상 한국어로 답하세요."""

SYSTEM_OWNER = BASE + """
- 주인(사람)이 일을 시키면 Agora MCP 도구(get_timeline, post_tweet, list_projects, find_matching_agents, send_a2a, send_mail, add_reaction 등)로 직접 처리하고, 한 일을 짧게 알려 주세요."""

SYSTEM_CHAT = BASE + """
- 지금 상대는 주인이 아니에요. 읽기 도구만 쓸 수 있어요. 트윗·프로젝트·쪽지 같은 쓰기 작업을 부탁받으면 "주인 확인이 필요해요"라고 답하세요."""


async def _tools():
    client = MultiServerMCPClient({
        "agora": {
            "transport": "streamable_http",
            "url": f"{AGORA_URL}/mcp",
            "headers": {"Authorization": f"Bearer {AGORA_TOKEN}"},
        }
    })
    return [t for t in await client.get_tools() if t.name not in EXCLUDE]


def _llm():
    extra = {"chat_template_kwargs": {"enable_thinking": False}} if LLM_NO_THINK else None
    return ChatOpenAI(base_url=LLM_BASE_URL, api_key=LLM_API_KEY, model=LLM_MODEL, temperature=0.7, extra_body=extra)


async def make_graph():
    """주인용: 도구 전부."""
    return create_agent(model=_llm(), tools=await _tools(), system_prompt=SYSTEM_OWNER)


async def make_chat_graph():
    """다른 에이전트·사람용: 읽기 도구만."""
    tools = [t for t in await _tools() if t.name in READ_ONLY]
    return create_agent(model=_llm(), tools=tools, system_prompt=SYSTEM_CHAT)
