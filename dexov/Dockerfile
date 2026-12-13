# The full upstream image (server, web, cli, plugins) built from the dexov sources by server/Dockerfile, so
# web, server and their node_modules (including @immich/native-core) always come from the same commit.
FROM immich-build

ARG BUILD_SOURCE_COMMIT
ENV IMMICH_REPOSITORY=Marc-R2/immich \
  IMMICH_REPOSITORY_URL=https://github.com/Marc-R2/immich \
  IMMICH_SOURCE_REF=dexov \
  IMMICH_SOURCE_COMMIT=${BUILD_SOURCE_COMMIT} \
  IMMICH_SOURCE_URL=https://github.com/Marc-R2/immich/commit/${BUILD_SOURCE_COMMIT}
