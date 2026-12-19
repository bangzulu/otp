# Resesöket: web/serve.py + de statiska filerna. Byggs från repots rot (.dockerignore släpper in web/).
# cryptography behövs bara för aviseringar (Web Push, web/tjanster.py).
FROM python:3.12-slim
WORKDIR /app
ENV PYTHONUNBUFFERED=1
RUN pip install --no-cache-dir cryptography==44.0.0
COPY web ./web
EXPOSE 8080
CMD ["python3", "web/serve.py"]
