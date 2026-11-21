ARG IMMICH_VERSION

FROM server-build AS build

FROM ghcr.io/immich-app/immich-server:${IMMICH_VERSION}

RUN rm -rf /usr/src/app/server/dist
COPY --from=build /output/server-pruned/dist /usr/src/app/server/dist

ARG BUILD_SOURCE_COMMIT
ENV IMMICH_REPOSITORY=Marc-R2/immich \
  IMMICH_REPOSITORY_URL=https://github.com/Marc-R2/immich \
  IMMICH_SOURCE_REF=dexov \
  IMMICH_SOURCE_COMMIT=${BUILD_SOURCE_COMMIT} \
  IMMICH_SOURCE_URL=https://github.com/Marc-R2/immich/commit/${BUILD_SOURCE_COMMIT}
