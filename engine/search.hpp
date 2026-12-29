#pragma once
#include "board.hpp"
#include <atomic>
#include <chrono>
#include <functional>
#include <map>
#include <random>
#include <thread>
#include <unordered_map>

namespace chess {
using Clock = chrono::steady_clock;
struct Options {
  int rating = 800, threads = 2, depth = 0, ms = 0;
  string style = "balanced";
  map<string, double> preferences, habits;
  unsigned seed = random_device{}();
  function<bool()> cancelled = [] { return false; };
  bool cache = true, prune = true;
};
struct Result {
  string move;
  int depth = 0;
  uint64_t nodes = 0, hits = 0;
};
inline int value(char p) {
  switch (kind(p)) {
  case 'p':
    return 100;
  case 'n':
    return 320;
  case 'b':
    return 335;
  case 'r':
    return 500;
  case 'q':
    return 900;
  default:
    return 0;
  }
}
inline int evaluate(const Board &b, int mobility) {
  int total = 0;
  for (bool w : {false, true}) {
    int score = 0, pawns[8] = {};
    for (auto bits = b.occupied[w]; bits; bits &= bits - 1) {
      int a = countr_zero(bits), x = a % 8, y = w ? a / 8 : 7 - a / 8;
      char p = kind(b.cells[a]);
      score += value(p);
      if (p == 'p') {
        score += y * 7;
        ++pawns[x];
      }
      if (p == 'n' || p == 'b')
        score += 28 - 3 * (abs(2 * x - 7) + abs(2 * y - 7));
      if (p == 'k')
        for (int dx : {-1, 0, 1}) {
          int s = step(a, dx, w ? 1 : -1);
          if (s >= 0 && b.cells[s] == piece('p', w))
            score += 10;
        }
    }
    for (int x = 0; x < 8; ++x)
      if (pawns[x]) {
        score -= 12 * (pawns[x] - 1);
        if ((x == 0 || !pawns[x - 1]) && (x == 7 || !pawns[x + 1]))
          score -= 10;
      }
    total += w == b.turn ? score : -score;
  }
  return total + mobility;
}
inline uint64_t hashBoard(const Board &b) {
  static const auto keys = [] {
    mt19937_64 rng(8123);
    array<uint64_t, 128 * 64 + 128> k{};
    for (auto &v : k)
      v = rng();
    return k;
  }();
  uint64_t h = keys[8192 + b.rights + 16 * b.turn] ^ keys[8225 + b.ep] ^
               uint64_t(b.half);
  for (auto bits = b.occupied[0] | b.occupied[1]; bits; bits &= bits - 1) {
    int s = countr_zero(bits);
    h ^= keys[64 * b.cells[s] + s];
  }
  return h;
}
constexpr int mate = 30000, inf = 32000;
struct Entry {
  int depth, score, bound;
};
struct Worker {
  const Options &opt;
  Clock::time_point deadline;
  atomic<bool> &stop;
  unordered_map<uint64_t, Entry> table;
  uint64_t nodes = 0, hits = 0;
  int search(const Board &b, int depth, int alpha, int beta, int ply) {
    if ((++nodes % 64 == 0 && (Clock::now() >= deadline || opt.cancelled())) ||
        stop) {
      stop = true;
      return 0;
    }
    auto key = hashBoard(b);
    if (opt.cache && depth > 0) {
      auto it = table.find(key);
      if (it != table.end() && it->second.depth == depth) {
        auto e = it->second;
        if (!e.bound || (e.bound < 0 && e.score <= alpha) ||
            (e.bound > 0 && e.score >= beta)) {
          ++hits;
          return e.score;
        }
      }
    }
    auto moves = b.legal();
    bool check = b.check();
    if (moves.empty())
      return check ? -mate + ply : 0;
    if (b.half >= 100 || b.insufficient())
      return 0;
    int original = alpha, best = -inf;
    if (depth <= 0) {
      int stand = evaluate(b, int(moves.size()));
      if (depth <= -5)
        return stand;
      if (!check) {
        best = stand;
        if (opt.prune && stand >= beta)
          return stand;
        alpha = max(alpha, best);
        erase_if(moves, [&](Move m) { return !b.capture(m) && !m.promo; });
      }
    }
    auto priority = [&](Move m) {
      return 10 * value(b.cells[m.b]) + value(m.promo) - value(b.cells[m.a]);
    };
    sort(moves.begin(), moves.end(),
         [&](Move a, Move c) { return priority(a) > priority(c); });
    for (auto m : moves) {
      int score = -search(b.after(m), depth - 1, -beta, -alpha, ply + 1);
      if (stop)
        return 0;
      best = max(best, score);
      alpha = max(alpha, score);
      if (opt.prune && alpha >= beta)
        break;
    }
    if (opt.cache && depth > 0 && table.size() < 65536 && abs(best) < 29000)
      table[key] = {depth, best, best <= original ? -1 : best >= beta ? 1 : 0};
    return best;
  }
};
inline Result think(const Board &b, Options opt) {
  Result result;
  if (!b.terminal().empty())
    return result;
  auto roots = b.legal();
  auto deadline =
      Clock::now() + chrono::milliseconds(opt.ms              ? opt.ms
                                          : opt.rating < 900  ? 140
                                          : opt.rating < 1500 ? 280
                                                              : 500);
  int limit = opt.depth ? opt.depth : 1 + (opt.rating - 400) / 350;
  int count = clamp(opt.threads, 1, min(32, int(roots.size())));
  atomic<bool> stop = false;
  vector<Worker> workers;
  for (int i = 0; i < count; ++i)
    workers.push_back({opt, deadline, stop, {}});
  vector<int> scores(roots.size()), next(scores);
  for (size_t i = 0; i < roots.size(); ++i) {
    auto n = b.after(roots[i]);
    auto end = n.terminal();
    scores[i] = end == "mate" ? mate - 1 : end.empty() ? -evaluate(n, 0) : 0;
  }
  for (int d = 1; d <= limit; ++d) {
    atomic<size_t> cursor = 0;
    vector<jthread> pool;
    for (auto &w : workers)
      pool.emplace_back([&] {
        while (!stop) {
          auto i = cursor++;
          if (i >= roots.size())
            break;
          next[i] = -w.search(b.after(roots[i]), d - 1, -inf, inf, 1);
        }
      });
    pool.clear();
    if (stop)
      break;
    scores = next;
    result.depth = d;
    if (Clock::now() >= deadline || opt.cancelled())
      break;
  }
  for (auto &w : workers) {
    result.nodes += w.nodes;
    result.hits += w.hits;
  }
  int best = *max_element(scores.begin(), scores.end());
  double pick = -1e9;
  mt19937 rng(opt.seed);
  int band = max(0, (2200 - opt.rating) / 12);
  for (size_t i = 0; i < roots.size(); ++i)
    if (roots[i].promo && scores[i] == best)
      band = 0;
  for (size_t i = 0; i < scores.size(); ++i) {
    auto m = roots[i];
    auto u = m.uci();
    if (scores[i] < best - band || (abs(best) > 29000 && scores[i] != best))
      continue;
    int attack = b.capture(m) + b.after(m).check();
    double bias = opt.style == "attacking" ? attack * 14
                  : opt.style == "careful" ? -attack * 10
                                           : 0;
    bias += min(20., opt.preferences[u] * 3) +
            6 * (opt.habits["captureRate"] * b.capture(m) +
                 opt.habits["checkRate"] * b.after(m).check() +
                 opt.habits["queenRate"] * (kind(b.cells[m.a]) == 'q'));
    double score =
        scores[i] + bias + uniform_real_distribution<double>(0, band)(rng);
    if (score > pick) {
      result.move = u;
      pick = score;
    }
  }
  return result;
}
} // namespace chess
