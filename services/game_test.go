package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"os"
	"os/exec"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	"go.mongodb.org/mongo-driver/mongo"
	"go.mongodb.org/mongo-driver/mongo/options"
	"google.golang.org/grpc"
	"rookwise/pb"
)

func TestRating(t *testing.T) {
	if delta(1200, 1200, 0, 1) != 40 || delta(1200, 1200, 0, 0) != -40 || delta(1200, 1200, 0, 0.5) != 0 {
		t.Fatal("first-game Elo")
	}
	if delta(1200, 1200, 1000, 1) != 8 || delta(1200, 1200, 1000, 0) != -8 {
		t.Fatal("settled Elo")
	}
	if delta(1200, 1600, 30, 1) <= delta(1200, 1200, 30, 1) || delta(1200, 1600, 30, 0) <= delta(1200, 1200, 30, 0) {
		t.Fatal("opponent strength")
	}
	for played := 0; played < 60; played++ {
		if kFactor(played+1) >= kFactor(played) || kFactor(played) < 16 {
			t.Fatal("step must shrink toward 16")
		}
	}
	now := time.Now()
	a := Ticket{Name: "a", Rating: 1200, Joined: now}
	b := Ticket{Name: "b", Rating: 1350, Joined: now}
	if compatible(a, b, now) || !compatible(a, b, now.Add(10*time.Second)) || compatible(a, a, now) {
		t.Fatal("queue window")
	}
}
func TestRoutes(t *testing.T) {
	a := &app{}
	for _, v := range []struct {
		path, body string
		want       int
	}{
		{"/api/move", "{}", 400}, {"/api/move", `{"fen":"x","rating":3000}`, 400},
		{"/api/auth/register", "{}", 400}, {"/api/matchmaking", "{}", 401}, {"/api/puzzles", "{}", 401},
	} {
		w := httptest.NewRecorder()
		a.routes().ServeHTTP(w, httptest.NewRequest("POST", v.path, strings.NewReader(v.body)))
		if w.Code != v.want {
			t.Fatal(v.path, w.Code)
		}
	}
}
func BenchmarkHealth(b *testing.B) {
	h := (&app{}).routes()
	b.RunParallel(func(p *testing.PB) {
		for p.Next() {
			h.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("GET", "/healthz", nil))
		}
	})
}

// CLI adapter exercises the compiled C++ core on machines without gRPC C++.
type cliEngine struct{ pb.EngineClient }

func (cliEngine) ApplyMove(ctx context.Context, p *pb.Position, _ ...grpc.CallOption) (*pb.Reply, error) {
	out, e := exec.CommandContext(ctx, os.Getenv("CHESS_CLI"), "legal", p.Fen).Output()
	if e != nil {
		return nil, e
	}
	for _, line := range strings.Split(string(out), "\n") {
		fields := strings.Fields(line)
		if len(fields) == 8 && fields[0] == p.Move {
			var terminal string
			if strings.HasSuffix(fields[1], "#") {
				terminal = "mate"
			}
			return &pb.Reply{Terminal: terminal, Move: p.Move, San: fields[1], Fen: strings.Join(fields[2:], " "), Key: strings.Join(fields[2:6], " ")}, nil
		}
	}
	return nil, errors.New("illegal")
}
func must(t *testing.T, e error) {
	t.Helper()
	if e != nil {
		t.Fatal(e)
	}
}
func database(t *testing.T) *mongo.Database {
	t.Helper()
	ctx := context.Background()
	port, e := net.Listen("tcp", "127.0.0.1:0")
	must(t, e)
	addr := port.Addr().String()
	port.Close()
	cmd := exec.Command(os.Getenv("MONGOD"), "--bind_ip", "127.0.0.1", "--port", strings.Split(addr, ":")[1], "--dbpath", t.TempDir(), "--replSet", "rs0", "--oplogSize", "64")
	cmd.Stderr = os.Stderr
	must(t, cmd.Start())
	t.Cleanup(func() { cmd.Process.Kill(); cmd.Wait() })
	client, e := mongo.Connect(ctx, options.Client().ApplyURI("mongodb://"+addr+"/?directConnection=true").SetServerSelectionTimeout(30*time.Second))
	must(t, e)
	t.Cleanup(func() { client.Disconnect(ctx) })
	must(t, client.Database("admin").RunCommand(ctx, M{"replSetInitiate": M{"_id": "rs0", "members": []M{{"_id": 0, "host": addr}}}}).Err())
	for i := 0; i < 100; i++ {
		var row struct {
			IsWritablePrimary bool `bson:"isWritablePrimary"`
		}
		if client.Database("admin").RunCommand(ctx, M{"hello": 1}).Decode(&row) == nil && row.IsWritablePrimary {
			return client.Database("test")
		}
		time.Sleep(200 * time.Millisecond)
	}
	t.Fatal("no primary")
	return nil
}
func TestMultiplayer(t *testing.T) {
	if os.Getenv("MONGOD") == "" || os.Getenv("CHESS_CLI") == "" {
		t.Skip("set MONGOD and CHESS_CLI for the integration test")
	}
	a := &app{database(t), cliEngine{}}
	ctx := context.Background()
	must(t, a.indexes(ctx))
	s := httptest.NewServer(a.routes())
	defer s.Close()
	players := map[string]*http.Client{}
	call := func(name, method, path, body string, out any) {
		r, e := http.NewRequest(method, s.URL+path, strings.NewReader(body))
		must(t, e)
		resp, e := players[name].Do(r)
		must(t, e)
		defer resp.Body.Close()
		if resp.StatusCode != 200 {
			t.Fatal(path, resp.Status)
		}
		if out != nil {
			must(t, json.NewDecoder(resp.Body).Decode(out))
		}
	}
	for _, name := range []string{"alice", "boris"} {
		jar, _ := cookiejar.New(nil)
		players[name] = &http.Client{Jar: jar}
		call(name, "POST", "/api/auth/register", fmt.Sprintf(`{"username":"%s","password":"test-12345"}`, name), nil)
		call(name, "POST", "/api/matchmaking", "", nil)
		call(name, "POST", "/api/matchmaking", "", nil)
	}
	var profile struct{ QueueRemaining int64 }
	call("alice", "GET", "/api/users/me", "", &profile)
	if profile.QueueRemaining <= 0 {
		t.Fatal("cannot restore queue after reload")
	}
	call("alice", "POST", "/api/auth/logout", "", nil)
	must(t, a.sweep(ctx))
	if count, err := a.col("games").CountDocuments(ctx, M{}); err != nil || count != 0 {
		t.Fatalf("logged-out player was matched: %d %v", count, err)
	}
	call("alice", "POST", "/api/auth/login", `{"username":"alice","password":"test-12345"}`, nil)
	call("alice", "GET", "/api/users/me", "", &profile)
	if profile.QueueRemaining != 0 {
		t.Fatal("ticket survived logout")
	}
	call("alice", "POST", "/api/matchmaking", "", nil)
	call("alice", "DELETE", "/api/matchmaking", "", nil)
	must(t, a.sweep(ctx))
	call("alice", "POST", "/api/matchmaking", "", nil)
	must(t, a.sweep(ctx))
	var g Game
	must(t, a.col("games").FindOne(ctx, M{}).Decode(&g))
	connect := func(name string) *websocket.Conn {
		d := websocket.Dialer{Jar: players[name].Jar}
		conn, _, e := d.Dial("ws"+s.URL[4:]+"/ws", nil)
		must(t, e)
		t.Cleanup(func() { conn.Close() })
		return conn
	}
	receive := func(c *websocket.Conn) Game {
		c.SetReadDeadline(time.Now().Add(10 * time.Second))
		var event struct {
			Game  Game
			Error string
		}
		must(t, c.ReadJSON(&event))
		if event.Error != "" {
			t.Fatal(event.Error)
		}
		return event.Game
	}
	white, black := g.Players[0], g.Players[1]
	w, b := connect(white), connect(black)
	receive(w)
	receive(b)
	op := Action{ID: g.ID, Type: "move", Move: "e2e4"}
	if a.act(ctx, black, op) == nil {
		t.Fatal("out of turn")
	}
	// Black offers a draw while White's move against revision zero is in flight.
	must(t, a.act(ctx, black, Action{ID: g.ID, Type: "draw"}))
	must(t, w.WriteJSON(op))
	g = receive(b)
	if g.Ply == 0 {
		g = receive(b)
	}
	if g.Offer != "" || g.Revision != 2 || g.PositionRevision != 2 {
		t.Fatal("offer was not cleared by move", g)
	}
	if a.act(ctx, black, Action{ID: g.ID, Type: "move", Move: "e7e5", Revision: 1}) == nil {
		t.Fatal("accepted a move against an older position")
	}
	if g.Ply != 1 || g.Moves[0] != "e4" {
		t.Fatal("move")
	}
	if a.act(ctx, white, op) == nil {
		t.Fatal("stale")
	}
	w.Close()
	w = connect(white)
	if receive(w).Ply != 1 {
		t.Fatal("reconnect")
	}
	op = Action{ID: g.ID, Type: "resign", Revision: g.Revision}
	must(t, b.WriteJSON(op))
	if receive(w).Result != "1-0" {
		t.Fatal("resign")
	}
	if a.act(ctx, black, op) == nil {
		t.Fatal("double rating")
	}
	var rankings []M
	call(white, "GET", "/api/leaderboard", "", &rankings)
	if len(rankings) != 2 || rankings[0]["rating"] != float64(1240) || rankings[1]["rating"] != float64(1160) {
		t.Fatal(rankings)
	}
	var detail struct{ Moves []M }
	call(white, "GET", "/api/games/"+g.ID, "", &detail)
	if len(detail.Moves) != 1 {
		t.Fatal("history")
	}
	call(white, "POST", "/api/puzzles", fmt.Sprintf(`{"fen":"%s","best":"e2e4"}`, initial), nil)
	var puzzles []M
	call(black, "GET", "/api/puzzles", "", &puzzles)
	if len(puzzles) != 0 {
		t.Fatal("private puzzles")
	}
	for _, counts := range [][2]int{{5, 4}, {1, 1}, {6, 2}} {
		call(white, "POST", "/api/puzzles", fmt.Sprintf(`{"fen":"%s","best":"e2e4","attempts":%d,"solvedCount":%d}`, initial, counts[0], counts[1]), nil)
	}
	var saved []struct {
		Data struct{ Attempts, SolvedCount int }
	}
	call(white, "GET", "/api/puzzles", "", &saved)
	if len(saved) != 1 || saved[0].Data.Attempts != 6 || saved[0].Data.SolvedCount != 4 {
		t.Fatal("puzzle counters regressed", saved)
	}
	req, err := http.NewRequest("POST", s.URL+"/api/puzzles", strings.NewReader("{}"))
	must(t, err)
	req.Header.Set("X-Rookwise-User", white)
	resp, err := players[black].Do(req)
	must(t, err)
	resp.Body.Close()
	if resp.StatusCode != 409 {
		t.Fatal("wrong account write allowed", resp.StatusCode)
	}
	call(white, "POST", "/api/games", `{"pgn":"1. e4 *","result":"*"}`, nil)

	for _, reason := range []string{"agreement", "timeout"} {
		for _, name := range g.Players {
			call(name, "POST", "/api/matchmaking", "", nil)
		}
		must(t, a.sweep(ctx))
		var next Game
		must(t, a.col("games").FindOne(ctx, M{"mode": "rated", "result": ""}).Decode(&next))
		if reason == "agreement" {
			must(t, a.act(ctx, white, Action{ID: next.ID, Type: "draw"}))
			must(t, a.act(ctx, black, Action{ID: next.ID, Type: "draw", Revision: 1}))
		} else {
			_, e := a.col("games").UpdateOne(ctx, M{"_id": next.ID}, M{"$set": M{"deadline": time.Now().UnixMilli() - 1}})
			must(t, e)
			must(t, a.sweep(ctx))
		}
		must(t, a.col("games").FindOne(ctx, M{"_id": next.ID, "reason": reason}).Err())
	}
}

func (cliEngine) Search(ctx context.Context, p *pb.Position, _ ...grpc.CallOption) (*pb.Reply, error) {
	out, e := exec.CommandContext(ctx, os.Getenv("CHESS_CLI"), "search", p.Fen).Output()
	return &pb.Reply{Move: strings.TrimSpace(string(out))}, e
}

// Run the same external workload against a disposable native stack or Compose.
func TestLoad(t *testing.T) {
	if os.Getenv("RUN_LOAD") != "1" {
		t.Skip("requires Node, MONGOD, CHESS_CLI and RUN_LOAD=1")
	}
	a := &app{database(t), cliEngine{}}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	must(t, a.indexes(ctx))
	server := httptest.NewServer(a.routes())
	defer server.Close()
	go func() {
		ticker := time.NewTicker(500 * time.Millisecond)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				a.sweep(ctx)
			}
		}
	}()
	for _, args := range [][]string{{"../benchmarks/matches.cjs"}, {"../benchmarks/api.cjs", "/api/leaderboard"}, {"../benchmarks/api.cjs", "/api/move"}} {
		cmd := exec.Command("node", args...)
		cmd.Env = append(os.Environ(), "BASE_URL="+server.URL, "PAIRS=3", "SKIP_IMPORT=1")
		out, err := cmd.CombinedOutput()
		t.Log(string(out))
		must(t, err)
	}
}
