FROM node:22-bookworm-slim AS assets
WORKDIR /app
COPY server/package*.json ./
RUN npm ci --omit=dev
FROM golang:1.26-bookworm AS build
WORKDIR /app
COPY services/go.* ./
RUN go mod download
COPY services/ ./
RUN CGO_ENABLED=0 go build -trimpath -o /rookwise .
FROM gcr.io/distroless/static-debian12:nonroot
COPY --from=build /rookwise /rookwise
COPY --from=assets /app/node_modules/chess.js/dist/esm/chess.js /public/vendor/chess.js
COPY app.js online.js personal.js training.js memory.js pieces.js index.html styles.css /public/
COPY sounds/ /public/sounds/
ENTRYPOINT ["/rookwise"]
