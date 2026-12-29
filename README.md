# Rookwise

Practice against an adaptive C++ chess engine, play rated 5+0 games, and turn your Chess.com, Lichess or PGN history into personal puzzles. The existing Play, Train and Opponent screens remain available to guests.

## Start the distributed application

Install Docker with Compose v2, then run from the directory containing this README.

```sh
docker compose up --build
```

Open **http://127.0.0.1:3001** once [readiness](http://127.0.0.1:3001/readyz) reports success. First startup builds C++, generates the server stubs, builds Go, and initializes a single-member MongoDB replica set. Only the API port is published. Copy [.env.example](.env.example) to `.env` for overrides. Use `docker compose down` to stop the stack and keep the database volume.

**Try multiplayer** in two separate browser profiles. Open **Play online**, register different usernames and select **Find rated game** on both. Each player gets five minutes without increment. The server keeps time while disconnected. Reload to rejoin. Rated games disallow takebacks. Ratings begin at 1200 with K=32 and are independent of your AI practice level.

**Practice-only setup** uses Node.js 22+, `npm run setup`, then `npm start`. This runs the original JavaScript opponent and browser storage without Docker or accounts. The existing Render blueprint serves this mode. Stop one mode before starting the other on port 3001.

## Architecture

```mermaid
flowchart LR
  Browser -->|HTTP and WebSocket| API[Go API]
  API -->|gRPC| Engine[C++20 engine]
  API -->|HTTP| Node[Node imports and Stockfish]
  API --> DB[(MongoDB)]
  Matcher[Go matchmaker] --> DB
  Node --> Providers[Chess.com and Lichess]
```

The Go API serves the existing root-level frontend, validates sessions and handles live game commands. A second Go process pairs players and adjudicates expired clocks. Both share the MongoDB transaction code. The private Node service handles analysis and imports. See [service contracts and deployment](docs/services.md) and [benchmark results](benchmarks/README.md).

## Play and adapt

- Play either color, choose promotions, review moves, flip the board, take back during a live game, and export PGN.
- Resign with confirmation. Reload preserves the game and resignation result.
- Choose a numeric opponent level from **400 to 2200**. It is an estimated practice scale, not measured Elo.
- Play, Train and Opponent are separate screens. Navigating preserves the current game.
- New games and position rematches replace the saved game.

### Our opponent

The distributed opponent uses occupancy bitboards, legal move filtering and independent child positions. Its iterative-deepening negamax search uses alpha-beta pruning, capture ordering, quiescence and per-worker Zobrist transposition tables. Static evaluation considers material, piece placement, pawn structure, king cover and mobility. Bounded workers divide root moves at each depth. On timeout the engine uses the last complete iteration or its initial legal fallback. **Stockfish does not select gameplay moves.**

Balanced, Attacking and Careful are explicit preferences. Local memory learns position-specific move frequencies and capture/check/queen tendencies. These apply small biases within the candidate-quality band. Public imports learn only the account owner's moves; PGNs learn the side selected for review.

This is an inspectable learning mechanism, **not a pretrained human-move model**. It does not establish human-like cognition, general improvement or faithful historical style imitation. Those require training data and evaluation beyond this prototype.

### Performance-led level

After a completed standard game, including resignation, Rookwise samples up to 12 of your moves across the game. Local Stockfish analysis compares before/after positions.

A median and capped mean keep one blunder from dominating. Move quality leads the adjustment; the result has a smaller influence. A well-played loss can raise the level, while a poorly played win can lower it. Small samples reduce the adjustment. Fewer than three analyzed moves cannot raise it. Games under eight plies and position rematches do not count.

Opponent shows the signed change and explanation. Changes are bounded to 90 points per game. This is a heuristic, not calibrated performance Elo. Saved snapshots replay earlier settings, not your historical move choices.

## Import and train

1. Open **Train**, choose Chess.com or Lichess, and enter a public username, @name or matching profile URL.
2. Select **10, 100, 1,000 or 5,000 games** and all dates, the last week or last two weeks.
3. Follow progress, stop or resume. Sequential batches contain at most 100 games. Provider availability and rate limits apply; malformed/nonstandard games are skipped.
4. Select a game, confirm your side, and analyze it. Alternatively upload/paste PGN: up to 20 games, 750 KB and 600 plies per game.
5. Solve puzzles, inspect source moves and engine continuations, or **Run it back** against the custom opponent.

Review currently compares your last 12 moves using short 450 ms searches. Importing does not automatically analyze every game. Puzzles accept the selected engine line; other strong moves may exist. Short searches can miss tactics. Reports describe the reviewed sample rather than diagnosing a stable weakness from one game.

## Storage and networking

Guest saves, practice settings, learned preferences and imported game libraries remain local. Signed-in users save completed practice games and new or attempted puzzles to MongoDB. **Sync this game & puzzles** saves the current practice PGN and merges recent puzzles for the signed-in account. Each account has a separate local training library, reports and puzzles. **Import guest puzzles** asks for confirmation before copying guest puzzles to the active account. Signing out restores the guest training room. Practice board saves and opponent settings remain device-wide. Use separate browser profiles on shared computers. Bulk imported libraries and reports stay local.

Rated games, move history, profiles and Elo are server-owned. Of the saved player records, only leaderboard entries are public. Public imports contact the chosen provider through the private Node service. No third-party account passwords are needed.

## Tests and development

```sh
npm run setup
npm test
make engine
./build/chess-cli test full
node benchmarks/differential.cjs
(cd services && go test -race ./... && go vet ./...)
make bench
```

Native development uses CMake 3.20+, a C++20 compiler, Go 1.24+ and Node 22+. The checked-in Go bindings allow tests without protoc. On Linux, set `MONGOD` and `CHESS_CLI` to absolute executable paths for the temporary replica-set integration test. Set `RUN_LOAD=1` as well for disposable WebSocket and latency workloads. Use `go test -count=1 -v ./...` in services to force a fresh run.

CI runs frontend tests, native correctness checks, Go race tests and a Docker Compose game through checkmate. Desktop and mobile visual QA remains manual. See [CONTRIBUTING.md](CONTRIBUTING.md).

## License and credits

Original Rookwise code is **MIT licensed**; see [LICENSE](LICENSE). Chessnut artwork by Alexis Luengas is Apache-2.0; see [THIRD_PARTY.md](THIRD_PARTY.md). Stockfish is a separate GPLv3 analysis dependency, and chess.js uses BSD-2-Clause. Dependencies retain their licenses.

The interface takes layout cues from Lichess's public source and Chess.com's navigation. No Lichess application source or Chess.com artwork is bundled. Rookwise is independent and unaffiliated with either service.
