FROM node:24-trixie-slim
USER root
RUN apt-get update && apt-get install -y --no-install-recommends libsqlite3-dev git openssh-client \
    && rm -rf /var/lib/apt/lists/* \
    && corepack enable && corepack prepare yarn@4.13.0 --activate
USER node
WORKDIR /app
ENV NODE_ENV=production
COPY --chown=node:node .yarn ./.yarn
COPY --chown=node:node .yarnrc.yml backstage.json yarn.lock package.json ./
COPY --chown=node:node packages/backend/dist/skeleton.tar.gz ./
RUN tar xzf skeleton.tar.gz && rm skeleton.tar.gz
RUN yarn workspaces focus --all --production
COPY --chown=node:node packages/backend/dist/bundle.tar.gz app-config*.yaml ./
RUN tar xzf bundle.tar.gz && rm bundle.tar.gz
EXPOSE 7007
CMD ["node", "packages/backend", "--config", "app-config.yaml", "--config", "app-config.production.yaml"]
