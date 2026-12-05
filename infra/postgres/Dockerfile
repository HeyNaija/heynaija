# The deployments' Postgres: the official Alpine image with pgBackRest added, for
# continuous backup (docs/adr/0037). Built by build-images.yml and tagged with the
# contents of this folder, so a release that leaves it alone does not restart
# Postgres. The local dev stack (infra/compose) keeps the plain image.
#
# Stay on Alpine. The database files were written by Postgres on Alpine, and text
# indexes are in the order Alpine's C library sorts text; the same files under
# another C library (Debian's) can give wrong answers until every index is rebuilt.
#
# pgBackRest is built from source: Alpine's package is 2.58.0, and versions before
# 2.59.3 could make weak encryption keys without saying so.

ARG POSTGRES_IMAGE=postgres:17.12-alpine3.24

FROM ${POSTGRES_IMAGE} AS build
ARG PGBACKREST_VERSION=2.60.1
ARG PGBACKREST_SHA256=9a8aaf770e5e57c18426d5c2fa34e749db1ecb2d56979bf064550d5493a2df55
RUN apk add --no-cache build-base meson ninja-build pkgconf curl \
      openssl-dev libpq-dev libxml2-dev lz4-dev zstd-dev bzip2-dev zlib-dev py3-yaml
WORKDIR /src
RUN curl -fsSL -o pgbackrest.tar.gz \
      "https://github.com/pgbackrest/pgbackrest/archive/release/${PGBACKREST_VERSION}.tar.gz" \
  && echo "${PGBACKREST_SHA256}  pgbackrest.tar.gz" | sha256sum -c - \
  && tar -xzf pgbackrest.tar.gz --strip-components=1 \
  && meson setup build --buildtype=release -Dlibssh2=disabled -Dlibsystemd=disabled -Dlibzstd=enabled \
  && ninja -C build \
  && install -m 755 build/src/pgbackrest /usr/local/bin/pgbackrest

FROM ${POSTGRES_IMAGE}
RUN apk add --no-cache libpq libxml2 lz4-libs zstd-libs libbz2 zlib openssl \
  # Where pgBackRest keeps its logs, and the notes it leaves itself while sending
  # WAL in the background. Neither needs to outlive the container.
  && install -d -o postgres -g postgres -m 700 /var/log/pgbackrest /var/spool/pgbackrest
COPY --from=build /usr/local/bin/pgbackrest /usr/local/bin/pgbackrest
COPY --chmod=755 pgbackrest-archive.sh /usr/local/bin/heynaija-pgbackrest-archive
# Fails the build if pgBackRest cannot start (a library missing from the list above).
RUN pgbackrest version
