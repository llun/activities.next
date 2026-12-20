# syntax=docker/dockerfile:1
FROM node:26.15.1-alpine AS base
ARG UID="1001"
ARG GID="1001"
ARG ACTIVITIES_HOST="localhost"
ARG ACTIVITIES_DATABASE_CLIENT="better-sqlite3"
ARG ACTIVITIES_DATABASE_SQLITE_FILENAME="/opt/activities.next/data.sqlite"
ENV ACTIVITIES_HOST=${ACTIVITIES_HOST}
ENV ACTIVITIES_DATABASE_CLIENT=${ACTIVITIES_DATABASE_CLIENT}
ENV ACTIVITIES_DATABASE_SQLITE_FILENAME=${ACTIVITIES_DATABASE_SQLITE_FILENAME}
RUN apk add ffmpeg
RUN \
  mkdir -p /opt/activities.next; \
  addgroup --system --gid "${GID}" app; \
  adduser --system --uid "${UID}" --home /opt/activities.next app
WORKDIR /opt/activities.next
USER app

FROM base AS build
ARG TARGETPLATFORM
ARG WORKSPACES="activities.next @activities/nodemailer"
# Keep Corepack's download cache outside the project tree. The app user's HOME is
# /opt/activities.next (the project root), so the default COREPACK_HOME of
# $HOME/.cache/node/corepack would place the downloaded yarn.js inside a package
# whose package.json has "type": "module". Node would then load Corepack's
# CommonJS yarn bundle as ESM and fail with `Dynamic require of "util" is not
# supported`. Pointing COREPACK_HOME at a directory with no "type": "module"
# ancestor lets Node load yarn as CommonJS. Node 25+ no longer bundles corepack,
# so install it in the build stage only (leaving the runtime output image clean).
ENV COREPACK_HOME="/opt/corepack"
USER root
RUN \
  mkdir -p /opt/corepack; \
  chown app:app /opt/corepack; \
  npm install -g corepack@0.36.0 && corepack enable
USER app
# Cache dependency installation separately from application source changes.
# Keep every workspace manifest at its original path for Yarn's discovery.
COPY --chown=app:app package.json yarn.lock .yarnrc.yml ./
COPY --chown=app:app packages/cloudtasks/package.json ./packages/cloudtasks/
COPY --chown=app:app packages/nodemailer/package.json ./packages/nodemailer/
COPY --chown=app:app packages/pg/package.json ./packages/pg/
COPY --chown=app:app packages/qstash/package.json ./packages/qstash/
COPY --chown=app:app packages/resend/package.json ./packages/resend/
COPY --chown=app:app packages/ses/package.json ./packages/ses/
# Yarn patches the lockfile points at (see patches/), applied during install.
COPY --chown=app:app patches ./patches/
RUN yarn config set -H enableGlobalCache true
RUN yarn config set -H enableImmutableInstalls true
RUN yarn workspaces focus ${WORKSPACES}
COPY --chown=app:app . /opt/activities.next/
# Builds data.sqlite for the image: on an empty database the first migration
# loads the baseline schema (migrations/baseline/), then any later ones run.
RUN mkdir -p .next && yarn migrate
# Keep compiler cache outside image layers, isolated by platform and build user.
RUN --mount=type=cache,id=activities-next-${TARGETPLATFORM}-${UID}-${GID}-${WORKSPACES},target=/opt/activities.next/.next/cache,uid=${UID},gid=${GID},sharing=locked \
  BUILD_STANDALONE=true yarn build
# outputFileTracingIncludes (next.config.ts) is the only way pg reaches the
# standalone output, so fail the image here rather than with MODULE_NOT_FOUND
# on the first database request if a Next or bundler change stops applying it.
RUN if [ -d node_modules/pg ]; then test -f .next/standalone/node_modules/pg/package.json || { echo "pg is missing from .next/standalone: check outputFileTracingIncludes in next.config.ts" >&2; exit 1; }; fi
# The same holds for the Bluesky stats card's font (statsCardImage.ts).
RUN test -f .next/standalone/node_modules/@fontsource/inter/files/inter-latin-700-normal.woff || { echo "The stats card font is missing from .next/standalone: check outputFileTracingIncludes in next.config.ts" >&2; exit 1; }

FROM base AS output
ENV NODE_ENV="production"
COPY --from=build --chown=app:app /opt/activities.next/.next/standalone /opt/activities.next/
COPY --from=build --chown=app:app /opt/activities.next/public /opt/activities.next/public/
COPY --from=build --chown=app:app /opt/activities.next/.next/static /opt/activities.next/.next/static
COPY --from=build --chown=app:app /opt/activities.next/data.sqlite /opt/activities.next/data.sqlite
# The Next.js standalone tracer (@vercel/nft) copies sharp's native *.node
# binary but cannot follow the libvips shared library it dlopen's via native
# RPATH. Since sharp 0.35 the runtime @img/sharp-libvips-* package is no longer
# require()d from JS, so the tracer drops it and libvips-cpp.so.* never reaches
# the image. Without it the instrumentation hook fails to load and every
# request 500s. Re-copy the full sharp install so the .node binary and its
# sibling libvips .so ship together with their original layout intact.
COPY --from=build --chown=app:app /opt/activities.next/node_modules/sharp /opt/activities.next/node_modules/sharp
COPY --from=build --chown=app:app /opt/activities.next/node_modules/@img /opt/activities.next/node_modules/@img
RUN rm -rf /opt/activities.next/.yarn
EXPOSE 3000
CMD ["node", "server.js"]
