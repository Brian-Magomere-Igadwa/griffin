#!/usr/bin/env bash
set -euo pipefail
# Run once before enabling the Argo CD applications. Preserve these secrets.
kubectl create namespace authentik --dry-run=client -o yaml | kubectl apply -f -
if kubectl -n authentik get secret authentik-env >/dev/null 2>&1; then
  echo 'authentik-env already exists; leaving it unchanged.'
  exit 0
fi
DB_PASSWORD="$(openssl rand -hex 24)"
SECRET_KEY="$(openssl rand -hex 40)"
kubectl -n authentik create secret generic authentik-env \
  --from-literal=POSTGRES_PASSWORD="$DB_PASSWORD" \
  --from-literal=AUTHENTIK_POSTGRESQL__PASSWORD="$DB_PASSWORD" \
  --from-literal=AUTHENTIK_SECRET_KEY="$SECRET_KEY"
echo 'Created authentik-env. Back up the secret securely before replacing the cluster.'
