package main

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"os/signal"
	"regexp"
	"strings"
	"sync"
	"syscall"
	"time"

	"go.mongodb.org/mongo-driver/bson"
	"go.mongodb.org/mongo-driver/mongo"
	"go.mongodb.org/mongo-driver/mongo/options"
	"golang.org/x/crypto/bcrypt"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/credentials/insecure"
	"google.golang.org/grpc/status"
	"rookwise/pb"
)

func env(key, def string) string {
	if s := os.Getenv(key); s != "" {
		return s
	}
	return def
}
func randomID() string     { var b [32]byte; rand.Read(b[:]); return hex.EncodeToString(b[:]) }
func hash(s string) string { return fmt.Sprintf("%x", sha256.Sum256([]byte(s))) }
func reply(w http.ResponseWriter, n int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(n)
	json.NewEncoder(w).Encode(v)
}
func fail(w http.ResponseWriter, n int, s string) { reply(w, n, M{"error": s}) }
func read(r *http.Request, v any) bool {
	return json.NewDecoder(r.Body).Decode(v) == nil
}
func (a *app) session(r *http.Request) (string, error) {
	cookie, e := r.Cookie("rookwise")
	if e != nil {
		return "", e
	}
	var row struct{ Name string }
	e = a.col("sessions").FindOne(r.Context(), M{"_id": hash(cookie.Value), "expires": M{"$gt": time.Now()}}).Decode(&row)
	return row.Name, e
}

var validName = regexp.MustCompile("^[a-z0-9_]{3,24}$")

func (a *app) auth(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	cookie := &http.Cookie{Name: "rookwise", Path: "/", HttpOnly: true, SameSite: http.SameSiteStrictMode, Secure: env("COOKIE_SECURE", "false") == "true", MaxAge: 604800}
	if r.URL.Path == "/api/auth/logout" {
		if old, e := r.Cookie("rookwise"); e == nil {
			e = a.tx(ctx, func(c mongo.SessionContext) error {
				var session struct{ Name string }
				err := a.col("sessions").FindOneAndDelete(c, M{"_id": hash(old.Value)}).Decode(&session)
				if errors.Is(err, mongo.ErrNoDocuments) {
					return nil
				}
				if err != nil {
					return err
				}
				_, err = a.col("matchmaking").DeleteOne(c, M{"_id": session.Name})
				return err
			})
			if e != nil {
				fail(w, 503, "Logout failed")
				return
			}
		}
		cookie.MaxAge = -1
		http.SetCookie(w, cookie)
		reply(w, 200, M{"ok": true})
		return
	}
	var in struct{ Username, Password string }
	if !read(r, &in) {
		fail(w, 400, "Invalid request")
		return
	}
	name := strings.ToLower(strings.TrimSpace(in.Username))
	if !validName.MatchString(name) || len(in.Password) < 8 || len(in.Password) > 72 {
		fail(w, 400, "Use 3–24 letters, digits or underscores and an 8–72 byte password")
		return
	}
	u := User{Name: name, Rating: 1200}
	if r.URL.Path == "/api/auth/register" {
		pass, e := bcrypt.GenerateFromPassword([]byte(in.Password), bcrypt.DefaultCost)
		if e != nil {
			fail(w, 500, "Registration failed")
			return
		}
		u.Password = pass
		if _, e = a.col("users").InsertOne(ctx, u); e != nil {
			if mongo.IsDuplicateKeyError(e) {
				fail(w, 409, "Username taken")
			} else {
				fail(w, 503, "Registration unavailable")
			}
			return
		}
	} else {
		if a.col("users").FindOne(ctx, M{"_id": name}).Decode(&u) != nil || bcrypt.CompareHashAndPassword(u.Password, []byte(in.Password)) != nil {
			fail(w, 401, "Invalid credentials")
			return
		}
	}
	cookie.Value = randomID()
	if _, e := a.col("sessions").InsertOne(ctx, M{"_id": hash(cookie.Value), "name": name, "expires": time.Now().Add(7 * 24 * time.Hour)}); e != nil {
		fail(w, 503, "Session unavailable")
		return
	}
	http.SetCookie(w, cookie)
	reply(w, 200, u)
}
func (a *app) move(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Fen, Difficulty, Style string
		Rating                 *int32
		Preferences, Habits    map[string]float64
	}
	if !read(r, &in) || in.Fen == "" || len(in.Fen) > 200 || strings.ContainsAny(in.Fen, "\r\n") || len(in.Preferences) > 64 {
		fail(w, 400, "Invalid position or options")
		return
	}
	rating, ok := map[string]int32{"": 800, "easy": 500, "medium": 800, "hard": 1600}[in.Difficulty]
	if in.Rating != nil {
		rating = *in.Rating
	}
	if !ok || rating < 400 || rating > 2200 || !(in.Style == "" || in.Style == "balanced" || in.Style == "attacking" || in.Style == "careful") {
		fail(w, 400, "Invalid practice settings")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 3*time.Second)
	defer cancel()
	out, e := a.engine.Search(ctx, &pb.Position{Fen: in.Fen, Rating: rating, Style: in.Style, Preferences: in.Preferences, Habits: in.Habits})
	if status.Code(e) == codes.InvalidArgument {
		fail(w, 400, "Invalid FEN")
		return
	}
	if e != nil {
		fail(w, 503, "Engine unavailable")
		return
	}
	if out.Move == "" {
		reply(w, 200, M{"move": nil})
	} else {
		reply(w, 200, M{"move": out.Move})
	}
}
func puzzleCount(p map[string]any, key string) (int64, bool) {
	value, present := p[key]
	if !present {
		return 0, true
	}
	n, ok := value.(float64)
	return int64(n), ok && n >= 0 && n <= 9007199254740991 && float64(int64(n)) == n
}

func (a *app) data(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	name, e := a.session(r)
	if e != nil {
		fail(w, 401, "Sign in required")
		return
	}
	if expected := r.Header.Get("X-Rookwise-User"); expected != "" && expected != name {
		fail(w, 409, "Account changed. Reload before syncing.")
		return
	}
	var out any
	switch r.URL.Path {
	case "/api/users/me":
		var u User
		e = a.col("users").FindOne(ctx, M{"_id": name}).Decode(&u)
		var ticket Ticket
		if e == nil {
			err := a.col("matchmaking").FindOne(ctx, M{"_id": name, "expires": M{"$gt": time.Now()}}).Decode(&ticket)
			if err != nil && !errors.Is(err, mongo.ErrNoDocuments) {
				e = err
			}
		}
		var until int64
		if !ticket.Expires.IsZero() {
			until = ticket.Expires.UnixMilli()
		}
		out = struct {
			User
			QueueRemaining int64
		}{u, max(int64(0), until-time.Now().UnixMilli())}
	case "/api/matchmaking":
		cookie, _ := r.Cookie("rookwise")
		e = a.queue(ctx, name, r.Method == "POST", hash(cookie.Value))
		out = M{"queued": r.Method == "POST"}
	case "/api/puzzles":
		if r.Method == "POST" {
			var p map[string]any
			if !read(r, &p) {
				fail(w, 400, "Invalid puzzle")
				return
			}
			fen, _ := p["fen"].(string)
			best, _ := p["best"].(string)
			if len(fen) > 200 || len(best) > 5 || len(best) < 4 || fen == "" {
				fail(w, 400, "Invalid puzzle")
				return
			}
			check, cancel := context.WithTimeout(ctx, 3*time.Second)
			defer cancel()
			if _, err := a.engine.ApplyMove(check, &pb.Position{Fen: fen, Move: best}); err != nil {
				fail(w, 400, "Invalid puzzle move")
				return
			}
			id := hash(name + "|" + fen + "|" + best)
			// Browser snapshots may arrive out of order. Merge each cumulative counter atomically.
			attempts, validAttempts := puzzleCount(p, "attempts")
			solved, validSolved := puzzleCount(p, "solvedCount")
			if !validAttempts || !validSolved || solved > attempts {
				fail(w, 400, "Invalid puzzle progress")
				return
			}
			fields := M{"updated": time.Now(), "owner": name}
			for _, k := range []string{"fen", "best", "side", "bestSan", "played", "loss", "label", "ply", "mate", "afterMate", "pv", "depth"} {
				if v, ok := p[k]; ok {
					fields["data."+k] = v
				}
			}
			_, e = a.col("puzzles").UpdateOne(ctx, M{"_id": id}, M{"$set": fields, "$max": M{"data.attempts": attempts, "data.solvedCount": solved}}, options.Update().SetUpsert(true))
			out = M{"ok": true}
		} else {
			var cur *mongo.Cursor
			cur, e = a.col("puzzles").Find(ctx, M{"owner": name}, options.Find().SetSort(bson.D{{Key: "updated", Value: -1}}).SetLimit(100))
			rows := []M{}
			if e == nil {
				e = cur.All(ctx, &rows)
			}
			out = rows
		}
	case "/api/games":
		if r.Method == "POST" {
			var v struct{ PGN, Result string }
			if !read(r, &v) || v.PGN == "" || len(v.PGN) > 100000 {
				fail(w, 400, "Invalid practice game")
				return
			}
			g := Game{ID: hash(name + "|" + v.PGN), Mode: "practice", PGN: v.PGN, Result: v.Result, Players: []string{name}, Created: time.Now()}
			_, e = a.col("games").UpdateOne(ctx, M{"_id": g.ID}, M{"$setOnInsert": g}, options.Update().SetUpsert(true))
			out = g
		} else {
			var cur *mongo.Cursor
			cur, e = a.col("games").Find(ctx, M{"players": name}, options.Find().SetSort(bson.D{{Key: "created", Value: -1}}).SetLimit(50).SetProjection(M{"keys": 0, "pgn": 0, "moves": 0}))
			rows := []Game{}
			if e == nil {
				e = cur.All(ctx, &rows)
			}
			out = rows
		}
	default:
		var g Game
		e = a.col("games").FindOne(ctx, M{"_id": r.PathValue("id"), "players": name}).Decode(&g)
		moves := []M{}
		if e == nil {
			var cur *mongo.Cursor
			cur, e = a.col("moves").Find(ctx, M{"game": g.ID}, options.Find().SetSort(bson.D{{Key: "ply", Value: 1}}))
			if e == nil {
				e = cur.All(ctx, &moves)
			}
		}
		out = M{"game": g, "moves": moves}
	}
	if errors.Is(e, mongo.ErrNoDocuments) {
		fail(w, 404, "Not found")
		return
	}
	if e != nil {
		fail(w, 503, "Request unavailable")
		return
	}
	reply(w, 200, out)
}
func (a *app) routes() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) { reply(w, 200, M{"ok": true}) })
	mux.HandleFunc("GET /readyz", func(w http.ResponseWriter, r *http.Request) {
		ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
		defer cancel()
		_, e := a.engine.Health(ctx, &pb.Position{})
		if e != nil || a.db.Client().Ping(ctx, nil) != nil {
			fail(w, 503, "Starting")
			return
		}
		reply(w, 200, M{"ok": true})
	})
	mux.HandleFunc("POST /api/move", a.move)
	for _, p := range []string{"register", "login", "logout"} {
		mux.HandleFunc("POST /api/auth/"+p, a.auth)
	}
	for _, p := range []string{"GET /api/users/me", "POST /api/matchmaking", "DELETE /api/matchmaking", "GET /api/games", "POST /api/games", "GET /api/games/{id}", "GET /api/puzzles", "POST /api/puzzles"} {
		mux.HandleFunc(p, a.data)
	}
	mux.HandleFunc("GET /api/leaderboard", func(w http.ResponseWriter, r *http.Request) {
		rows := []M{}
		cur, e := a.col("leaderboard").Find(r.Context(), M{}, options.Find().SetSort(bson.D{{Key: "rating", Value: -1}, {Key: "_id", Value: 1}}).SetLimit(100))
		if e != nil || cur.All(r.Context(), &rows) != nil {
			fail(w, 503, "Leaderboard unavailable")
			return
		}
		reply(w, 200, rows)
	})
	mux.HandleFunc("GET /ws", a.socket)
	target, e := url.Parse(env("ANALYSIS_URL", "http://analysis:3001"))
	if e != nil {
		panic(e)
	}
	proxy := httputil.NewSingleHostReverseProxy(target)
	original := proxy.Director
	proxy.Director = func(r *http.Request) { original(r); r.Header.Del("Cookie"); r.Header.Del("Authorization") }
	for _, p := range []string{"analyze", "import", "import/username"} {
		mux.Handle("POST /api/"+p, proxy)
	}
	static := http.FileServer(http.Dir(env("STATIC_DIR", "/public")))
	for _, p := range []string{"/{$}", "/index.html", "/styles.css", "/app.js", "/training.js", "/personal.js", "/memory.js", "/pieces.js", "/online.js", "/vendor/chess.js"} {
		mux.Handle("GET "+p, static)
	}
	mux.Handle("GET /sounds/", static)
	var lock sync.Mutex
	counts := map[string]int{}
	reset := time.Now()
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		id := randomID()[:12]
		w.Header().Set("X-Request-ID", id)
		w.Header().Set("X-Content-Type-Options", "nosniff")
		if strings.HasPrefix(r.URL.Path, "/api/") || r.URL.Path == "/ws" {
			w.Header().Set("Cache-Control", "no-store")
			if origin := r.Header.Get("Origin"); origin != "" && origin != "http://"+r.Host && origin != "https://"+r.Host {
				fail(w, 403, "Origin denied")
				return
			}
			host, _, _ := net.SplitHostPort(r.RemoteAddr)
			limit := 240
			if strings.HasPrefix(r.URL.Path, "/api/auth/") {
				host += "/auth"
				limit = 20
			}
			lock.Lock()
			if time.Since(reset) > time.Minute {
				clear(counts)
				reset = time.Now()
			}
			counts[host]++
			blocked := counts[host] > limit
			lock.Unlock()
			if blocked {
				fail(w, 429, "Too many requests")
				return
			}
			size := int64(1 << 20)
			if r.URL.Path == "/api/move" {
				size = 8192
			}
			r.Body = http.MaxBytesReader(w, r.Body, size)
			slog.Info("request", "id", id, "path", r.URL.Path)
		}
		mux.ServeHTTP(w, r)
	})
}
func main() {
	slog.SetDefault(slog.New(slog.NewJSONHandler(os.Stdout, nil)))
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	client, e := mongo.Connect(ctx, options.Client().ApplyURI(env("MONGO_URI", "mongodb://mongo:27017/?replicaSet=rs0")).SetTimeout(8*time.Second))
	if e != nil {
		panic(e)
	}
	defer client.Disconnect(context.Background())
	conn, e := grpc.NewClient(env("ENGINE_ADDR", "engine:50051"), grpc.WithTransportCredentials(insecure.NewCredentials()))
	if e != nil {
		panic(e)
	}
	defer conn.Close()
	a := &app{client.Database("rookwise"), pb.NewEngineClient(conn)}
	if e = a.indexes(ctx); e != nil {
		panic(e)
	}
	if os.Getenv("ROLE") == "matchmaker" {
		ticker := time.NewTicker(500 * time.Millisecond)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				if e := a.sweep(ctx); e != nil {
					slog.Error("sweep", "error", e)
				}
			}
		}
	}
	server := http.Server{Addr: ":" + env("PORT", "3001"), Handler: a.routes(), ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 15 * time.Second, WriteTimeout: 45 * time.Second, IdleTimeout: 60 * time.Second}
	go func() {
		if e := server.ListenAndServe(); e != nil && e != http.ErrServerClosed {
			slog.Error("listen", "error", e)
			stop()
		}
	}()
	<-ctx.Done()
	end, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	server.Shutdown(end)
}
