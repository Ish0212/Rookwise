# Service contracts

## Game flow

```mermaid
sequenceDiagram
  participant A as White
  participant G as Go API
  participant M as Matcher
  participant D as MongoDB
  participant E as Engine
  participant B as Black
  A->>G: Join queue
  B->>G: Join queue
  G->>D: Upsert tickets
  M->>D: Claim both tickets and create game in transaction
  G-->>A: WebSocket snapshot
  G-->>B: WebSocket snapshot
  A->>G: Move with game ID and revision
  G->>E: ApplyMove(FEN, UCI)
  E-->>G: SAN, FEN, repetition key, terminal status
  G->>D: Commit move, clock and next revision
  G-->>A: Updated snapshot
  G-->>B: Updated snapshot
```

The matcher scans oldest tickets every 500 ms. Both players must fit each other's range. It begins at ±100 Elo and grows by 50 every ten seconds. Tickets expire after two minutes. Each username is a unique queue key. Claiming tickets, updating both active game IDs and inserting the game must succeed together. Repeating a completed action fails the revision check. Clock deadlines use server milliseconds. A live game ends on checkmate, resignation, agreement, timeout or an automatic draw for stalemate, insufficient material, threefold repetition or 100 halfmoves. Timeout against a bare king draws. Exotic dead positions are not exhaustively classified.

## HTTP and WebSocket

All POST requests use JSON. Errors contain an `error` string. The default origin is http://127.0.0.1:3001.

| Route | Behavior |
| --- | --- |
| GET /healthz, /readyz | API liveness and MongoDB + engine readiness |
| POST /api/move | Accepts fen, rating, difficulty, style, preferences, habits. Returns a UCI move or null. Busy engine returns 503. |
| POST /api/analyze, /api/import, /api/import/username | See [analysis service](../server/README.md) |
| POST /api/auth/register, /api/auth/login | username and password. Returns profile and sets an HttpOnly SameSite=Strict session cookie for seven days. |
| POST /api/auth/logout | Cancels any pending ticket and clears the session and cookie |
| GET /api/users/me | Name, Rating, Played, Wins, Active, Last and QueueRemaining (milliseconds) |
| POST or DELETE /api/matchmaking | Join or leave queue. The socket supplies game assignments. |
| GET /api/games, /api/games/{id} | Latest 50 summaries and participant-only detail with ordered move records |
| POST /api/games | Private practice archive with PGN and Result. Excluded from ranked scoring. |
| POST or GET /api/puzzles | Save by fen + best UCI move or retrieve the latest 100 personal records |
| GET /api/leaderboard | Top 100 players by Elo with alphabetical tiebreaks |

```sh
curl -H 'Content-Type: application/json' -d '{"fen":"rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1","rating":1200}' http://127.0.0.1:3001/api/move
```

Open same-origin `/ws` with a session cookie. Each snapshot is `{"game":{...},"now":...}`. Use the snapshot's ID and Revision. Send `{"Type":"move","Move":"e2e4","ID":"...","Revision":0}`, or use Type draw to offer or accept, resign to concede, ping every 15 seconds to maintain the connection. The reader times out after 45 seconds. The server checks both authorization and revision. Moves can use any revision from PositionRevision through Revision, so an intervening draw offer leaves a legal move valid. All other actions require the current revision. On rejection, wait for the refreshed state. Reopening the socket restores the last game. A finished game's snapshot carries `Deltas`, the rating change for each player in `Players` order; each player's Elo step starts at 80 and settles toward 16 with games played, so the two values need not mirror each other. No client event can change ratings directly.

## Internal services

[engine.proto](../proto/engine.proto) defines the C++ gRPC service on port 50051. Regenerate Go bindings with protoc 25.5, protoc-gen-go v1.36.6, protoc-gen-go-grpc v1.5.1 and `make proto`. Linux builds with `-DRPC=ON` also require gRPC++, protobuf and grpc_cpp_plugin. The Dockerfile installs these. Two searches can run concurrently with 1–32 threads per search. Each iteration creates bounded root workers with private search tables. This avoids locks on table writes. Search deadlines are cooperative. The API's search deadline is three seconds.

MongoDB uses the rookwise database. Users and tickets use normalized usernames as primary keys. Sessions store token digests and expire via TTL. Games store the position, clocks, player IDs, repetition keys, SAN list and revision. Rated moves have a unique game/ply index. Practice games store PGN. Puzzles are scoped by account, position and best move. Attempts and solves are cumulative snapshots. Each counter keeps the largest observed value, so simultaneous offline attempts on different devices can count once. The UI sends X-Rookwise-User on account requests to detect cookie changes across tabs. A mismatched account returns HTTP 409. Completing a rated game updates users, games and leaderboard atomically. Indexes are created on startup. The existing browser library is never bulk migrated automatically.

## Operating limits

Compose is for trusted local development. It publishes only the loopback HTTP port. The single MongoDB member provides transaction support without failover. Use an authenticated replica set, private service networking, TLS termination, secure cookies, secret management, backups and synchronized clocks before public deployment. Preserve Host and WebSocket upgrades at the proxy. The API uses per-process limits of 240 API requests per client IP per minute and 20 auth requests. Adjust proxy handling before sharing one proxy IP. Keep traffic below local limits during tests.

API logs include request IDs and paths. Inspect `docker compose logs api engine matchmaker analysis mongo` to diagnose startup. If the matcher stops, queues and background timeout settlement pause. An expired clock is also checked on incoming actions. The API reads game revisions from MongoDB every 400 ms per active socket. This bounds update frequency and adds latency to blitz play. For high concurrency, measure database load before scaling. No tournament anti-cheat, password recovery or email verification is included.
