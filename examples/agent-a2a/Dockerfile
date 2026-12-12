# Agora 에이전트 컨테이너: langgraph dev(A2A 서버, :2024) + Agora SSE 리스너를 한 컨테이너에서 돌려요 (start.sh)
FROM python:3.12-slim
WORKDIR /app

# 의존성 먼저 설치 (코드만 바뀌면 이 층은 캐시로 재사용돼요)
COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt

COPY agent.py listener.py langgraph.json start.sh ./
# .env 는 이미지에 넣지 않아요. 키·주소는 docker run 의 -e 나 --env-file 로만 넘기세요.
# (langgraph.json 이 .env 를 찾아서 빈 파일만 만들어 둬요)
RUN touch .env

# 2024: langgraph 의 A2A·Agent Card 포트. Agora 쪽 연결은 리스너가 밖으로 여는 SSE 라 열 포트가 없어요
EXPOSE 2024
CMD ["bash", "start.sh"]
