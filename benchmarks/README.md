# Reproducible measurements

Sample local runs on Windows x64, Core i7-13620H, MSVC 14.44 /O2 /std:c++20, Go 1.27.5, MongoDB 8.0.12 and Node 24.11.1. These are development measurements. Scheduling and concurrent builds affected timings. Rerun before drawing capacity conclusions.

## Native engine

Run `make engine`, `./build/chess-cli test full` and `./build/chess-cli bench`. The starting position matched 20, 400, 8,902, 197,281, 4,865,609 and 119,060,324 leaf positions at depths 1–6. Depth-five move generation measured 14.55 million leaves/s in one run. Search results include quiescence and iterative deepening.

| Threads | Depth | Cache | Alpha-beta | Nodes | Hits | ms |
| ---: | ---: | --- | --- | ---: | ---: | ---: |
| 1 | 4 | on | on | 47286 | 156 | 83.10 |
| 2 | 4 | on | on | 47681 | 79 | 48.88 |
| 4 | 4 | on | on | 48241 | 8 | 29.41 |
| 8 | 4 | on | on | 48280 | 12 | 23.36 |
| 1 | 4 | off | on | 48318 | 0 | 92.89 |
| 1 | 3 | off | off | 15584 | 0 | 25.71 |
| 1 | 3 | off | on | 4716 | 0 | 7.70 |

`node benchmarks/compare.cjs ./build/chess-cli` compares ten level-800 calls per position. The upper middle sample in milliseconds was 9.58 JS / 28.03 C++ for the start, 49.09 / 157.76 for Kiwipete and 5.89 / 30.45 for the rook endgame. C++ includes a new process per call and searches different depths. These are not equivalent strength or persistent-service latency measurements.

`node benchmarks/differential.cjs ./build/chess-cli` compares legal UCI sets, SAN, resulting piece placement, castling, side and move counters against chess.js across 150 seeded positions. It ignores the en passant target field because FEN writers differ on non-capturable targets.

## API and games

For an isolated native workload, set MONGOD and CHESS_CLI to absolute paths, RUN_LOAD=1, then run `go test -count=1 -v ./...` inside services. The test starts an ephemeral replica set and HTTP server. It uses the CLI adapter for C++ moves and skips the Node import probe. Three concurrent games with six WebSocket clients reached checkmate in 2.27 seconds including registration. First assignments arrived after 391–396 ms. The test verifies all four move writes per game, game history, results and both players' ratings.

| Route | Requests | Clients | Failures | Success/s | p50 ms | p95 ms | p99 ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| /api/leaderboard | 80 | 4 | 0 | 330.55 | 6.60 | 21.57 | 104.37 |
| /api/move | 80 | 4 | 0 | 44.16 | 78.00 | 173.30 | 215.82 |

For a **disposable Compose deployment**, run the following. The match workload creates real rated accounts. Use a fresh database. It also checks gRPC gameplay and Node PGN import.

```sh
node benchmarks/matches.cjs
node benchmarks/api.cjs /api/leaderboard
CLIENTS=2 node benchmarks/api.cjs /api/move
```

Override BASE_URL, PAIRS, CLIENTS and REQUESTS as needed. The CLI adapter does not exercise the gRPC concurrency cap. More than two simultaneous engine searches can return 503 in Compose. The latency script reports failures separately and returns a nonzero exit code on any failed request. No Compose timings have been collected locally.
