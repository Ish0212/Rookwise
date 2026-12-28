#pragma once
#include <algorithm>
#include <array>
#include <bit>
#include <cctype>
#include <cstdint>
#include <sstream>
#include <stdexcept>
#include <string>
#include <vector>

namespace chess {
using namespace std;
constexpr auto start =
    "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
inline string square(int n) { return {char('a' + n % 8), char('1' + n / 8)}; }
struct Move {
  int a, b;
  char promo = 0;
  string uci() const {
    return square(a) + square(b) + (promo ? string(1, promo) : "");
  }
};
inline bool white(char p) { return p >= 'A' && p <= 'Z'; }
inline char kind(char p) { return char(tolower(p)); }
inline char piece(char p, bool w) { return w ? char(toupper(p)) : p; }
inline int step(int s, int dx, int dy) {
  int x = s % 8 + dx, y = s / 8 + dy;
  return unsigned(x) < 8 && unsigned(y) < 8 ? x + 8 * y : -1;
}
constexpr int dirs[][2] = {
    {1, 0}, {-1, 0}, {0, 1},  {0, -1},  {1, 1}, {1, -1}, {-1, 1}, {-1, -1},
    {2, 1}, {2, -1}, {-2, 1}, {-2, -1}, {1, 2}, {1, -2}, {-1, 2}, {-1, -2}};
struct Board {
  array<char, 64> cells{};
  uint64_t occupied[2]{};
  int king[2]{-1, -1}, ep = -1, rights = 0, half = 0, full = 1;
  bool turn = true;
  void put(int s, char p) {
    auto bit = uint64_t(1) << s;
    if (cells[s])
      occupied[white(cells[s])] &= ~bit;
    cells[s] = p;
    if (p)
      occupied[white(p)] |= bit;
    if (kind(p) == 'k')
      king[white(p)] = s;
  }
  explicit Board(string fen = start) {
    istringstream in(fen);
    string ranks, side, castle, target, extra;
    auto require = [](bool ok) {
      if (!ok)
        throw invalid_argument("Invalid FEN");
    };
    require(bool(in >> ranks >> side >> castle >> target >> half >> full) &&
            !(in >> extra));
    require((side == "w" || side == "b") && half >= 0 && half < 1000000 &&
            full > 0 && full < 1000000);
    turn = side == "w";
    int y = 7, x = 0;
    for (char p : ranks) {
      if (p == '/') {
        require(x == 8 && y > 0);
        --y;
        x = 0;
        continue;
      }
      if (p >= '1' && p <= '8') {
        x += p - '0';
        continue;
      }
      require(x < 8 && string("pnbrqkPNBRQK").find(p) != string::npos);
      require(kind(p) != 'k' || king[white(p)] < 0);
      require(kind(p) != 'p' || (y != 0 && y != 7));
      put(y * 8 + x++, p);
    }
    require(y == 0 && x == 8 && king[0] >= 0 && king[1] >= 0);
    if (castle != "-")
      for (char c : castle) {
        auto i = string("KQkq").find(c);
        require(i < 4 && !(rights & (1 << i)));
        rights |= 1 << i;
      }
    if (target != "-") {
      require(target.size() == 2 && target[0] >= 'a' && target[0] <= 'h' &&
              target[1] == (turn ? '6' : '3'));
      ep = target[0] - 'a' + 8 * (target[1] - '1');
      require(!cells[ep]);
    }
  }
  string fen(bool key = false) const {
    string s;
    for (int y = 7; y >= 0; --y) {
      int n = 0;
      for (int x = 0; x < 8; ++x) {
        char p = cells[y * 8 + x];
        if (!p) {
          ++n;
          continue;
        }
        if (n)
          s += char('0' + n);
        n = 0;
        s += p;
      }
      if (n)
        s += char('0' + n);
      if (y)
        s += '/';
    }
    s += turn ? " w " : " b ";
    if (!rights)
      s += '-';
    for (int i = 0; i < 4; ++i)
      if (rights & (1 << i))
        s += "KQkq"[i];
    bool include = ep >= 0;
    if (key && include) {
      include = false;
      for (auto m : legal())
        if (m.b == ep && kind(cells[m.a]) == 'p')
          include = true;
    }
    s += " " + (include ? square(ep) : "-");
    if (!key)
      s += " " + to_string(half) + " " + to_string(full);
    return s;
  }
  bool attacked(int squareBy, bool by) const {
    for (int i = 0; i < 16; i++) {
      int d = 0, s = squareBy;
      while ((s = step(s, dirs[i][0], dirs[i][1])) >= 0) {
        ++d;
        char p = cells[s];
        if (p && white(p) == by) {
          char t = kind(p);
          if (i >= 8) {
            if (t == 'n')
              return true;
          } else if (t == 'q' || t == (i < 4 ? 'r' : 'b') ||
                     (d == 1 && (t == 'k' || (t == 'p' && i >= 4 &&
                                              dirs[i][1] == (by ? -1 : 1)))))
            return true;
        }
        if (p || i >= 8)
          break;
      }
    }
    return false;
  }
  bool check() const { return attacked(king[turn], !turn); }
  bool capture(Move m) const {
    return cells[m.b] || (kind(cells[m.a]) == 'p' && m.b == ep);
  }
  // Copy-on-move keeps the parent intact for undo and parallel root searches.
  Board after(Move m) const {
    Board n = *this;
    auto [a, b, promo] = m;
    char p = cells[a], t = kind(p);
    n.ep = -1;
    n.half = (t == 'p' || cells[b]) ? 0 : half + 1;
    n.full += !turn;
    if (t == 'p') {
      if (b == ep)
        n.put(b + (turn ? -8 : 8), 0);
      if (abs(b - a) == 16)
        n.ep = (a + b) / 2;
    }
    if (t == 'k') {
      n.rights &= turn ? 12 : 3;
      if (abs(b - a) == 2) {
        n.put(b > a ? a + 3 : a - 4, 0);
        n.put((a + b) / 2, piece('r', turn));
      }
    }
    for (int s : {a, b}) {
      if (s == 7)
        n.rights &= ~1;
      if (s == 0)
        n.rights &= ~2;
      if (s == 63)
        n.rights &= ~4;
      if (s == 56)
        n.rights &= ~8;
    }
    n.put(a, 0);
    n.put(b, promo ? piece(promo, turn) : p);
    n.turn = !turn;
    return n;
  }
  vector<Move> legal() const {
    vector<Move> moves;
    moves.reserve(48);
    for (auto bits = occupied[turn]; bits; bits &= bits - 1) {
      int a = countr_zero(bits);
      char t = kind(cells[a]);
      auto add = [&](int b) {
        if (kind(cells[b]) == 'k')
          return;
        Move m{a, b};
        Board n = after(m);
        if (n.attacked(n.king[turn], !turn))
          return;
        if (t == 'p' && (b < 8 || b >= 56)) {
          for (char p : string("qrbn"))
            moves.push_back({a, b, p});
        } else
          moves.push_back(m);
      };
      if (t == 'p') {
        int dy = turn ? 1 : -1, b = a + 8 * dy;
        if (!cells[b]) {
          add(b);
          if (a / 8 == (turn ? 1 : 6) && !cells[b + 8 * dy])
            add(b + 8 * dy);
        }
        for (int dx : {-1, 1}) {
          b = step(a, dx, dy);
          if (b >= 0 && ((cells[b] && white(cells[b]) != turn) ||
                         (b == ep && cells[b - 8 * dy] == piece('p', !turn))))
            add(b);
        }
        continue;
      }
      for (int i = t == 'n'   ? 8
                   : t == 'b' ? 4
                              : 0;
           i < (t == 'n'   ? 16
                : t == 'r' ? 4
                           : 8);
           ++i) {
        int b = a;
        while ((b = step(b, dirs[i][0], dirs[i][1])) >= 0) {
          if (cells[b] && white(cells[b]) == turn)
            break;
          add(b);
          if (cells[b] || t == 'n' || t == 'k')
            break;
        }
      }
      if (t == 'k' && a == (turn ? 4 : 60) && rights && !check()) {
        for (int d : {1, -1}) {
          int mask = (d == 1 ? 1 : 2) * (turn ? 1 : 4);
          if ((rights & mask) &&
              cells[a + (d == 1 ? 3 : -4)] == piece('r', turn) &&
              !cells[a + d] && !cells[a + 2 * d] && (d == 1 || !cells[a - 3]) &&
              !attacked(a + d, !turn))
            add(a + 2 * d);
        }
      }
    }
    return moves;
  }
  bool insufficient() const {
    int minor = 0, colors = 0, knights = 0;
    for (int i = 0; i < 64; i++) {
      char t = kind(cells[i]);
      if (!t || t == 'k')
        continue;
      if (t != 'b' && t != 'n')
        return false;
      ++minor;
      if (t == 'n')
        ++knights;
      else
        colors |= 1 << ((i + i / 8) % 2);
    }
    return minor <= 1 || (!knights && colors != 3);
  }
  string terminal() const {
    if (legal().empty())
      return check() ? "mate" : "stalemate";
    if (half >= 100)
      return "fifty";
    return insufficient() ? "material" : "";
  }
  string san(Move m) const {
    char t = kind(cells[m.a]);
    string s;
    if (t == 'k' && abs(m.b - m.a) == 2)
      s = m.b > m.a ? "O-O" : "O-O-O";
    else {
      if (t != 'p') {
        s += piece(t, true);
        bool other = false, file = false, rank = false;
        for (auto alt : legal())
          if (alt.b == m.b && alt.a != m.a && cells[alt.a] == cells[m.a]) {
            other = true;
            file |= alt.a % 8 == m.a % 8;
            rank |= alt.a / 8 == m.a / 8;
          }
        if (other && (!file || rank))
          s += square(m.a)[0];
        if (file)
          s += square(m.a)[1];
      } else if (capture(m))
        s += square(m.a)[0];
      if (capture(m))
        s += 'x';
      s += square(m.b);
      if (m.promo) {
        s += '=';
        s += piece(m.promo, true);
      }
    }
    auto n = after(m);
    if (n.check())
      s += n.legal().empty() ? '#' : '+';
    return s;
  }
};
inline uint64_t perft(const Board &b, int d) {
  if (!d)
    return 1;
  auto moves = b.legal();
  if (d == 1)
    return moves.size();
  uint64_t total = 0;
  for (auto m : moves)
    total += perft(b.after(m), d - 1);
  return total;
}
} // namespace chess
