FROM rust:1.100.0-slim-trixie@sha256:3b199fd6db7d709274df56565b8f4003f9e30d7bfcff9d53148c86053b7855e2 AS build
WORKDIR /src
COPY Cargo.toml Cargo.lock ./
RUN mkdir src && echo 'fn main() {}' > src/main.rs
RUN --mount=type=cache,target=/usr/local/cargo/registry cargo build --release && rm -rf src
COPY src ./src
# COPY keeps the sources' original timestamps, which are older than the placeholder build above;
# without the touch cargo considers the placeholder binary up to date and ships it.
RUN --mount=type=cache,target=/usr/local/cargo/registry touch src/*.rs && cargo build --release \
    && cp target/release/email-api-rust /email-api && test "$(stat -c %s /email-api)" -gt 2000000

FROM debian:trixie-20261123-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0
COPY --from=build /email-api /usr/local/bin/email-api
# glibc raises its mmap threshold after large frees, then keeps ~700 KB request bodies on the
# heap and never returns them. A fixed 128 KB threshold drops peak RSS on large payloads from
# ~230 MB to ~20 MB for ~3% more CPU.
ENV GLIBC_TUNABLES=glibc.malloc.mmap_threshold=131072
EXPOSE 8080
CMD ["/usr/local/bin/email-api"]
