# Resesöket: web/serve.py (bara standardbiblioteket) + de statiska filerna.
FROM python:3.12-slim
WORKDIR /app
ENV PYTHONUNBUFFERED=1
COPY web ./web
EXPOSE 8080
CMD ["python3", "web/serve.py"]
