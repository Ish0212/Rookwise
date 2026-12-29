#include "search.hpp"
#include <iostream>
using namespace chess;
void expect(bool ok, string label) {
  if (!ok) {
    cerr << "FAIL " << label << endl;
    exit(1);
  }
}
int main(int argc, char **argv) {
  string mode = argc > 1 ? argv[1] : "test";
  Board b;
  if (mode == "test") {
    uint64_t counts[] = {1, 20, 400, 8902, 197281, 4865609, 119060324};
    for (int d = 1; d <= (argc > 2 ? 6 : 5); ++d) {
      auto n = perft(b, d);
      cout << "perft " << d << " " << n << endl;
      expect(n == counts[d], "start");
    }
    expect(perft(Board("r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/"
                       "R3K2R w KQkq - 0 1"),
                 3) == 97862,
           "kiwipete");
    expect(perft(Board("8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1"), 4) ==
               43238,
           "en passant");
    expect(think(Board("7k/5Q2/6K1/8/8/8/8/8 b - - 0 1"), {}).move.empty(),
           "stalemate");
    expect(think(Board("8/P6k/8/8/8/8/8/6K1 w - - 0 1"),
                 Options{.depth = 1, .seed = 1})
                   .move == "a7a8q",
           "promotion");
    Board m("7k/5Q2/6K1/8/8/8/8/8 w - - 0 1");
    for (int i : {1, 2, 4, 8}) {
      Options o;
      o.threads = i;
      auto r = think(m, o);
      bool won = false;
      for (auto a : m.legal())
        if (a.uci() == r.move)
          won = m.after(a).terminal() == "mate";
      expect(won, "mate");
    }
    Options cancelled;
    cancelled.cancelled = [] { return true; };
    cancelled.depth = 5;
    auto fallback = think(b, cancelled);
    expect(!fallback.move.empty() && fallback.depth < 5, "cancel");
    auto saved = b.fen();
    for (auto a : b.legal())
      b.after(a);
    expect(b.fen() == saved, "parent changed");
    expect(Board("7k/6Q1/6K1/8/8/8/8/8 b - - 0 1").terminal() == "mate",
           "mate status");
    expect(Board("7k/8/8/8/8/8/8/6K1 b - - 0 1").terminal() == "material",
           "material");
    expect(Board("7k/8/8/8/8/8/8/R5K1 b - - 100 80").terminal() == "fifty",
           "halfmove");
    cout << "OK" << endl;
  } else if (mode == "bench") {
    auto t = Clock::now();
    auto n = perft(b, 5);
    cout << "perft/s " << n / chrono::duration<double>(Clock::now() - t).count()
         << endl;
    cout << "threads,depth,cache,prune,nodes,hits,ms,nps" << endl;
    for (int i : {1, 2, 4, 8, 0, -1, -2}) {
      Options o;
      o.threads = max(i, 1);
      o.depth = i < 0 ? 3 : 4;
      o.ms = 30000;
      o.cache = i > 0;
      o.prune = i != -1;
      t = Clock::now();
      auto r = think(b, o);
      auto sec = chrono::duration<double>(Clock::now() - t).count();
      cout << o.threads << "," << r.depth << "," << o.cache << "," << o.prune
           << "," << r.nodes << "," << r.hits << "," << sec * 1000 << ","
           << r.nodes / sec << endl;
    }
  } else {
    Board p(argc > 2 ? argv[2] : start);
    if (mode == "legal")
      for (auto a : p.legal())
        cout << a.uci() << " " << p.san(a) << " " << p.after(a).fen() << endl;
    else
      cout << think(p, {}).move << endl;
  }
}
