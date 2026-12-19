# Resesöket: web/serve.py + de statiska filerna. Byggs från repots rot (.dockerignore släpper in web/).
# cryptography och tzdata behövs för aviseringar (Web Push och klockslag, web/tjanster.py).
FROM python:3.12-slim
WORKDIR /app
ENV PYTHONUNBUFFERED=1
RUN pip install --no-cache-dir cryptography==44.0.0 tzdata
COPY web ./web
EXPOSE 8080
CMD ["python3", "web/serve.py"]
