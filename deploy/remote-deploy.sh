#!/bin/sh
# Runs on the server (ssh from .github/workflows/deploy.yml). Expects /tmp/mento-image.tar.gz and /tmp/mento-compose.yml.
set -eu
D=/opt/mento
sudo mkdir -p "$D/data"
sudo cp /tmp/mento-compose.yml "$D/docker-compose.yml"
cd "$D"

# secrets: generated on the server (each key only if missing), never in the repo, Actions or logs
sudo touch .env && sudo chmod 600 .env
for k in JWT_SECRET INTERNAL_TOKEN LLM_SECRET_KEY SEED_PASSWORD; do
  if ! sudo grep -q "^$k=" .env; then
    echo "$k=$(openssl rand -hex 24)" | sudo tee -a .env >/dev/null
    echo "generated $k in $D/.env"
  fi
done

# Postgres: shared portal-db (DB mento, user mento). The password lives only in /opt/db/portal/.env (MENTO_DB_PASSWORD);
# the URL is copied into this project's .env once, without printing it. The DB/user must exist on portal-db.
if ! sudo grep -q "^PG_DATABASE_URL=" .env; then
  pw=$(sudo grep "^MENTO_DB_PASSWORD=" /opt/db/portal/.env | cut -d= -f2- || true)
  [ -n "$pw" ] || { echo "ERROR: MENTO_DB_PASSWORD missing in /opt/db/portal/.env (create DB/user mento on portal-db first)"; exit 1; }
  echo "PG_DATABASE_URL=postgresql://mento:${pw}@portal-db:5432/mento" | sudo tee -a .env >/dev/null
  unset pw
  echo "added PG_DATABASE_URL to $D/.env"
fi

gunzip -c /tmp/mento-image.tar.gz | sudo docker load
sudo docker compose up -d --remove-orphans
sudo docker image prune -f --filter label=app=mento >/dev/null || true
rm -f /tmp/mento-image.tar.gz /tmp/mento-compose.yml

ok=""
for i in $(seq 1 40); do
  if sudo docker compose exec -T mento-backend node -e "fetch('http://127.0.0.1:4000/api/v1/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" 2>/dev/null; then ok=1; break; fi
  sleep 3
done
sudo docker compose ps --format '{{.Name}} {{.Status}}'
[ -n "$ok" ] || { echo "ERROR: backend health check failed"; sudo docker compose logs --tail 60 mento-backend; exit 1; }
echo "backend healthy"
