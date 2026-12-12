#!/bin/bash
# 컨테이너 시작 스크립트: 두 프로세스를 함께 띄워요.
#   1) langgraph dev  : agent.py 의 그래프(agent, chat)를 A2A 서버로 열어요 (:2024)
#   2) listener.py    : Agora SSE 를 듣다가 메시지를 1) 로 넘기고 답장을 Agora 로 보내요
# 둘 중 하나라도 죽으면(wait -n) 컨테이너를 끝내요 → docker 의 --restart 가 다시 띄워요.
langgraph dev --host 0.0.0.0 --port 2024 --no-browser --no-reload &
python -u listener.py &
wait -n
exit 1
