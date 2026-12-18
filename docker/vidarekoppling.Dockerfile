# sl-resesok.fly.dev → resesok.fly.dev (gamla adressen till resesöket)
FROM python:3.12-alpine
COPY deploy/fly/vidarekoppling.py /app/vidarekoppling.py
CMD ["python3", "-u", "/app/vidarekoppling.py"]
