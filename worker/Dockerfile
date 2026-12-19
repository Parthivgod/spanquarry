FROM python:3.11-slim@sha256:1042b61448fef4ba92d16a8c7eb4996d027568ce64792a7877fd88511e0af7c6

WORKDIR /app

COPY sdk/pyproject.toml /app/sdk/
COPY sdk/spanquarry /app/sdk/spanquarry
COPY constraints/evaluation.txt /app/constraints/
COPY worker/requirements.txt /app/worker-requirements.txt
RUN pip install --no-cache-dir -c /app/constraints/evaluation.txt -e /app/sdk -r /app/worker-requirements.txt

COPY worker/*.py /app/worker/
COPY worker/rules /app/worker/rules
COPY LICENSE /usr/share/doc/spanquarry/LICENSE
WORKDIR /app/worker
ENV PYTHONPATH=/app/worker

CMD ["python", "main.py"]
