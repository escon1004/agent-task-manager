#!/bin/sh
# Runs on the server (ssh from .github/workflows/deploy.yml). Expects /tmp/agent-task-image.tar.gz and /tmp/agent-task-compose.yml.
set -eu
D=/opt/agent-task
# checked before anything is stopped or changed: the shared Redis this service lives on
sudo docker network inspect crusader-back >/dev/null 2>&1 || { echo "ERROR: docker network crusader-back not found"; exit 1; }
[ -n "$(sudo docker ps -q --filter name=services-redis --filter network=crusader-back)" ] || { echo "ERROR: services-redis is not running on crusader-back"; exit 1; }
sudo mkdir -p "$D/data"

# one-time move from the project's previous name/folder: stop the old compose project, copy its data and secrets
# (the old folder is left in place as a backup), and keep answering on the old upstream name until Caddy is changed.
OLD=/opt/mento
if [ -f "$OLD/docker-compose.yml" ] && [ ! -f "$D/.moved" ]; then
  (cd "$OLD" && sudo docker compose down) || true
  [ -f "$D/.env" ] || sudo cp -p "$OLD/.env" "$D/.env"
  for f in "" -wal -shm; do
    [ -f "$OLD/data/mento.db$f" ] && [ ! -f "$D/data/agent-task.db$f" ] && sudo cp -p "$OLD/data/mento.db$f" "$D/data/agent-task.db$f"
  done
  sudo touch "$D/.env" && sudo chmod 600 "$D/.env"
  sudo grep -q "^WEB_ALIAS=" "$D/.env" || echo "WEB_ALIAS=mento-backend" | sudo tee -a "$D/.env" >/dev/null
  sudo touch "$D/.moved"
  echo "moved data and secrets from $OLD (old folder kept)"
fi
sudo cp /tmp/agent-task-compose.yml "$D/docker-compose.yml"
cd "$D"

# secrets: generated on the server (each key only if missing), never in the repo, Actions or logs
sudo touch .env && sudo chmod 600 .env
for k in JWT_SECRET INTERNAL_TOKEN LLM_SECRET_KEY SEED_PASSWORD; do
  if ! sudo grep -q "^$k=" .env; then
    echo "$k=$(openssl rand -hex 24)" | sudo tee -a .env >/dev/null
    echo "generated $k in $D/.env"
  fi
done

# Postgres: shared portal-db (DB agent_task, user agent_task). The password lives only in /opt/db/portal/.env
# (AGENT_TASK_DB_PASSWORD); the URL is copied into this project's .env once, without printing it. Until the DB/user
# exist the service runs on Redis alone; the next deploy after they exist attaches Postgres and copies everything.
if ! sudo grep -q "^PG_DATABASE_URL=" .env; then
  pw=$(sudo grep "^AGENT_TASK_DB_PASSWORD=" /opt/db/portal/.env 2>/dev/null | cut -d= -f2- || true)
  if [ -n "$pw" ]; then
    echo "PG_DATABASE_URL=postgresql://agent_task:${pw}@portal-db:5432/agent_task" | sudo tee -a .env >/dev/null
    echo "added PG_DATABASE_URL to $D/.env"
  else
    echo "WARNING: AGENT_TASK_DB_PASSWORD not in /opt/db/portal/.env: running on Redis only (no Postgres copy yet)"
  fi
  unset pw
fi
gunzip -c /tmp/agent-task-image.tar.gz | sudo docker load
sudo docker compose up -d --remove-orphans
sudo docker image prune -f --filter label=app=agent-task >/dev/null || true
rm -f /tmp/agent-task-image.tar.gz /tmp/agent-task-compose.yml

ok=""
for i in $(seq 1 40); do
  if sudo docker compose exec -T agent-task-backend node -e "fetch('http://127.0.0.1:4000/api/v1/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" 2>/dev/null; then ok=1; break; fi
  sleep 3
done
sudo docker compose ps --format '{{.Name}} {{.Status}}'
[ -n "$ok" ] || { echo "ERROR: backend health check failed"; sudo docker compose logs --tail 60 agent-task-backend; exit 1; }
echo "backend healthy"
