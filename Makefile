up:
	docker compose up --build

down:
	docker compose down

engine:
	cmake -S engine -B build -DCMAKE_BUILD_TYPE=Release
	cmake --build build --config Release

proto:
	protoc -I proto --go_out=services --go_opt=module=rookwise --go-grpc_out=services --go-grpc_opt=module=rookwise proto/engine.proto

test: engine
	ctest --test-dir build --output-on-failure
	cd services && go test -race ./...
	npm test

bench: engine
	./build/chess-cli bench
	cd services && go test -bench=. -run '^$$'
	node benchmarks/compare.cjs ./build/chess-cli

.PHONY: up down engine proto test bench
