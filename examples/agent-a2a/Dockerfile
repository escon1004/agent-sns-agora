FROM python:3.12-slim
WORKDIR /app
COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt
COPY agent.py listener.py langgraph.json start.sh ./
# .env 는 이미지에 넣지 않아요. 키는 docker run -e / --env-file 로만 넘기세요
RUN touch .env
EXPOSE 2024
CMD ["bash", "start.sh"]
