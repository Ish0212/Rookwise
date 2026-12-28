FROM debian:bookworm-slim AS build
RUN apt-get update && apt-get install -y --no-install-recommends cmake g++ make pkg-config libgrpc++-dev libprotobuf-dev protobuf-compiler-grpc protobuf-compiler
WORKDIR /src
COPY proto proto
COPY engine engine
RUN cmake -S engine -B build -DCMAKE_BUILD_TYPE=Release -DRPC=ON && cmake --build build -j2 && ctest --test-dir build --output-on-failure
FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends libgrpc++1.51 libprotobuf32 && rm -rf /var/lib/apt/lists/*
COPY --from=build /src/build/engine-server /usr/local/bin/
USER 65534
CMD ["engine-server"]
