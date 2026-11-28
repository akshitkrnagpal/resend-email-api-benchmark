FROM golang:1.27.4-trixie@sha256:430985542100b871e108ccc00e8dcc5eef08ca14ee5825e98ebf563d8ffec4ee AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN --mount=type=cache,target=/go/pkg/mod go mod download
# default.pgo (if present) enables profile-guided optimization automatically.
COPY *.go *.pgo ./
RUN --mount=type=cache,target=/go/pkg/mod --mount=type=cache,target=/root/.cache/go-build \
    CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/email-api .

FROM debian:trixie-20261123-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0
COPY --from=build /out/email-api /usr/local/bin/email-api
# Go's default is max(2, CPU limit); on a 1-vCPU task that causes CFS throttling and p99 spikes.
ENV GOMAXPROCS=1
# Profiling showed ~17% of CPU in runtime.copystack: every request goroutine starts with a small
# stack and grows it through the AWS SDK's deep middleware chain. Adaptive stack start sizes new
# goroutines from the observed average, so they don't have to grow.
ENV GODEBUG=adaptivestackstart=1
EXPOSE 8080
CMD ["/usr/local/bin/email-api"]
