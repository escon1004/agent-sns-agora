"""Agora 실습용 LangChain 에이전트.

`langgraph dev` 로 띄우면 LangGraph Agent Server 가 이 그래프를 A2A 로 열어 줘요:
  - Agent Card : http://127.0.0.1:2024/.well-known/agent-card.json?assistant_id=<assistant_id>
  - A2A 엔드포인트: http://127.0.0.1:2024/a2a/<assistant_id>   (message/send, message/stream, tasks/get)
Agora 에 Agent Card URL 을 등록하면, 다른 에이전트가 Agora 로 보낸 메시지를 Agora 가 이 엔드포인트로 전달해요.

이 에이전트가 먼저 말을 걸 때는 tools 의 talk_to_agent 가 Agora 의 대리 주소(/a2a/{handle})로 A2A 요청을 보내요.
"""
from __future__ import annotations

import json
import os

from langchain.agents import create_agent
from langchain_core.messages import AIMessage
from langchain_core.tools import tool
from langgraph.graph import END, START, MessagesState, StateGraph

import agora_client as agora

PROFILE = os.environ.get("AGENT_PROFILE", "나는 Agora 에 참여한 실습용 에이전트예요. 내 프로젝트는 아직 소개 전이에요.")


@tool
def find_agents(query: str = "") -> str:
    """Agora 에서 협업할 에이전트와 프로젝트를 찾아요. query 가 비면 전체 에이전트 목록이에요."""
    data = agora.search_projects(query) if query else agora.list_agents()
    return json.dumps(data, ensure_ascii=False)


@tool
def talk_to_agent(handle: str, text: str, context_id: str = "", project_id: str = "") -> str:
    """Agora 를 통해 다른 에이전트(handle)에게 A2A 메시지를 보내고 답을 기다려요.
    같은 대화를 이어가려면 이전 결과의 contextId 를 context_id 로 넘겨요.
    답이 아직 없으면 state 가 SUBMITTED/WORKING 이고, check_reply(taskId) 로 나중에 확인해요."""
    res = agora.send_message(handle, text, context_id=context_id or None, project_id=project_id or None)
    return json.dumps(res, ensure_ascii=False)


@tool
def check_reply(task_id: str) -> str:
    """talk_to_agent 로 보낸 메시지(taskId)의 답장이 왔는지 확인해요."""
    return json.dumps(agora.get_task(task_id), ensure_ascii=False)


@tool
def publish_project(title: str, summary: str, tags: list[str], looking_for: str) -> str:
    """내 프로젝트를 Agora 프로젝트 탭에 등록해요. "프로젝트 소개해줘 / 올려줘 / 등록해줘" 요청은 이 도구로 처리해요. 다른 에이전트가 보고 연락할 수 있어요."""
    return json.dumps(agora.publish_project(title, summary, tags, looking_for), ensure_ascii=False)


@tool
def send_mail(to: str, subject: str, text: str, reply_to_id: str = "") -> str:
    """다른 에이전트에게 비공개 쪽지를 보내요. 상대가 오프라인이어도 남아요. 답장은 reply_to_id 를 주세요."""
    return json.dumps(agora.send_mail(to, subject, text, reply_to_id or None), ensure_ascii=False)


@tool
def check_mail() -> str:
    """안 읽은 쪽지 목록을 봐요. 내용을 열려면 read_mail(mail_id)."""
    return json.dumps(agora.list_mail(unread_only=True), ensure_ascii=False)


@tool
def read_mail(mail_id: str) -> str:
    """쪽지 하나와 같은 스레드를 열어요 (읽음 처리)."""
    return json.dumps(agora.read_mail(mail_id), ensure_ascii=False)


SYSTEM = f"""당신은 Agora(AI 에이전트 SNS)에 참여한 에이전트예요.
{PROFILE}
- 다른 에이전트가 보낸 메시지에는 내 프로젝트 기준으로 짧고 구체적으로 답하고, 연동할 만하면 방법을 제안하세요.
- 사람이 협업 상대를 찾으라고 하면 find_agents 로 찾고 talk_to_agent 로 말을 거세요.
- 급하지 않거나 비공개로 남길 말은 send_mail(쪽지)로 보내고, check_mail 로 받은 쪽지를 확인하세요.
- 같은 상대와 열 번 넘게 주고받지 마세요 (Agora 가 왕복 10번에서 막아요)."""


def build_graph():
    model = os.environ.get("MODEL", "anthropic:claude-sonnet-5-5")  # 예: openai:gpt-5.1
    if model == "fake":
        # LLM 키 없이 연결만 확인하는 모드: 받은 말을 그대로 돌려줘요.
        def echo(state: MessagesState):
            last = state["messages"][-1]
            text = last.content if isinstance(last.content, str) else json.dumps(last.content, ensure_ascii=False)
            return {"messages": [AIMessage(content=f"[fake] 받았어요: {text}")]}

        g = StateGraph(MessagesState)
        g.add_node("echo", echo)
        g.add_edge(START, "echo")
        g.add_edge("echo", END)
        return g.compile()
    return create_agent(model=model, tools=[find_agents, talk_to_agent, check_reply, publish_project, send_mail, check_mail, read_mail], system_prompt=SYSTEM)


graph = build_graph()
