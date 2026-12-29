#include "engine.grpc.pb.h"
#include "search.hpp"
#include <csignal>
#include <cstdlib>
#include <grpcpp/grpcpp.h>
#include <pthread.h>
#include <semaphore>
using namespace rookwise;
using namespace grpc;
class ChessService final : public Engine::Service {
  std::counting_semaphore<2> slots{2};
  int threads = std::clamp(
      getenv("ENGINE_THREADS") ? atoi(getenv("ENGINE_THREADS")) : 2, 1, 32);
  template <class F> Status run(const Position *p, F work) {
    try {
      chess::Board b(p->fen());
      if (b.attacked(b.king[!b.turn], b.turn))
        throw std::invalid_argument("Illegal position");
      return work(b);
    } catch (const std::invalid_argument &e) {
      return {StatusCode::INVALID_ARGUMENT, e.what()};
    } catch (...) {
      return {StatusCode::INTERNAL, "Engine failure"};
    }
  }
  Status Health(ServerContext *, const Position *, Reply *) override {
    return Status::OK;
  }
  Status Search(ServerContext *ctx, const Position *p, Reply *r) override {
    if (!slots.try_acquire())
      return {StatusCode::RESOURCE_EXHAUSTED, "Busy"};
    auto status = run(p, [&](const chess::Board &b) {
      chess::Options o;
      o.rating = std::clamp(p->rating(), 400, 2200);
      o.style = p->style();
      o.threads = threads;
      for (auto &x : p->preferences())
        o.preferences[x.first] = std::clamp(x.second, 0., 1000.);
      for (auto &x : p->habits())
        o.habits[x.first] = std::clamp(x.second, 0., 1.);
      o.cancelled = [ctx] { return ctx->IsCancelled(); };
      r->set_move(chess::think(b, o).move);
      return Status::OK;
    });
    slots.release();
    return status;
  }
  Status LegalMoves(ServerContext *, const Position *p, Reply *r) override {
    return run(p, [&](const chess::Board &b) {
      for (auto m : b.legal())
        r->add_legal(m.uci());
      r->set_terminal(b.terminal());
      r->set_key(b.fen(true));
      return Status::OK;
    });
  }
  Status ApplyMove(ServerContext *, const Position *p, Reply *r) override {
    return run(p, [&](const chess::Board &b) -> Status {
      for (auto m : b.legal())
        if (m.uci() == p->move()) {
          auto n = b.after(m);
          r->set_san(b.san(m));
          r->set_fen(n.fen());
          r->set_key(n.fen(true));
          r->set_terminal(n.terminal());
          r->set_move(m.uci());
          return Status::OK;
        }
      return {StatusCode::INVALID_ARGUMENT, "Illegal move"};
    });
  }
};
int main() {
  sigset_t signals;
  sigemptyset(&signals);
  sigaddset(&signals, SIGTERM);
  sigaddset(&signals, SIGINT);
  pthread_sigmask(SIG_BLOCK, &signals, nullptr);
  ChessService service;
  ServerBuilder builder;
  builder.AddListeningPort("0.0.0.0:50051", InsecureServerCredentials());
  builder.RegisterService(&service);
  auto server = builder.BuildAndStart();
  if (!server)
    return 1;
  int signal;
  sigwait(&signals, &signal);
  server->Shutdown();
}
