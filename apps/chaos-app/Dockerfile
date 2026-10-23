# Multi-stage build. Same source for both versions; FAULTY=true builds the broken one
# (its readiness endpoint always fails), used for the bad-rollout scenario.
FROM golang:1.24-alpine AS build
ARG VERSION=dev
ARG FAULTY=false
ARG TARGETOS=linux
ARG TARGETARCH
WORKDIR /src
COPY go.mod ./
COPY main.go ./
RUN CGO_ENABLED=0 GOOS=$TARGETOS GOARCH=$TARGETARCH \
    go build -trimpath -ldflags="-s -w -X main.version=${VERSION} -X main.faulty=${FAULTY}" -o /chaos-app .

FROM gcr.io/distroless/static:nonroot
COPY --from=build /chaos-app /chaos-app
EXPOSE 8080
USER nonroot:nonroot
ENTRYPOINT ["/chaos-app"]
