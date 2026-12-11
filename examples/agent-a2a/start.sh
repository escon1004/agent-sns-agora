#!/bin/bash
# langgraph(A2A 서버, :2024) + Agora SSE 리스너. 둘 중 하나가 죽으면 컨테이너도 끝나요 (docker 가 다시 띄워요)
langgraph dev --host 0.0.0.0 --port 2024 --no-browser --no-reload &
python -u listener.py &
wait -n
exit 1
