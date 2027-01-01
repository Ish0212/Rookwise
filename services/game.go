package main

import (
	"context"
	"errors"
	"log/slog"
	"math"
	"strings"
	"time"

	"go.mongodb.org/mongo-driver/bson"
	"go.mongodb.org/mongo-driver/mongo"
	"go.mongodb.org/mongo-driver/mongo/options"
	"rookwise/pb"
)

type M = bson.M
type app struct {
	db     *mongo.Database
	engine pb.EngineClient
}

func (a *app) col(name string) *mongo.Collection { return a.db.Collection(name) }

type User struct {
	Name                 string `bson:"_id"`
	Password             []byte `json:"-"`
	Rating, Played, Wins int
	Active, Last         string
}
type Ticket struct {
	Name            string `bson:"_id"`
	Rating          int
	Joined, Expires time.Time
}
type Game struct {
	ID                                    string `bson:"_id"`
	Players                               []string
	Ratings                               []int
	Deltas                                []int
	Clock                                 []int64
	Turn, Revision, PositionRevision, Ply int
	Since, Deadline                       int64
	FEN, Result, Reason, Offer, Mode, PGN string
	Keys                                  []string `json:"-"`
	Moves                                 []string
	Created                               time.Time
}
type Action struct {
	ID, Type, Move string
	Revision       int
}

const initial = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"

var conflict = errors.New("game state changed")

func (a *app) tx(ctx context.Context, fn func(mongo.SessionContext) error) error {
	s, e := a.db.Client().StartSession()
	if e != nil {
		return e
	}
	defer s.EndSession(ctx)
	_, e = s.WithTransaction(ctx, func(c mongo.SessionContext) (any, error) { return nil, fn(c) })
	return e
}
func (a *app) indexes(ctx context.Context) error {
	for name, models := range map[string][]mongo.IndexModel{
		"sessions":    {{Keys: bson.D{{Key: "expires", Value: 1}}, Options: options.Index().SetExpireAfterSeconds(0)}},
		"matchmaking": {{Keys: bson.D{{Key: "expires", Value: 1}}, Options: options.Index().SetExpireAfterSeconds(0)}, {Keys: bson.D{{Key: "joined", Value: 1}}}},
		"games":       {{Keys: bson.D{{Key: "players", Value: 1}, {Key: "created", Value: -1}}}, {Keys: bson.D{{Key: "result", Value: 1}, {Key: "deadline", Value: 1}}}},
		"moves":       {{Keys: bson.D{{Key: "game", Value: 1}, {Key: "ply", Value: 1}}, Options: options.Index().SetUnique(true)}},
		"puzzles":     {{Keys: bson.D{{Key: "owner", Value: 1}, {Key: "updated", Value: -1}}}},
		"leaderboard": {{Keys: bson.D{{Key: "rating", Value: -1}, {Key: "_id", Value: 1}}}},
		"users":       {{Keys: bson.D{{Key: "active", Value: 1}}}},
	} {
		if _, e := a.col(name).Indexes().CreateMany(ctx, models); e != nil {
			return e
		}
	}
	return nil
}
func (a *app) queue(ctx context.Context, name string, join bool, sessionID string) error {
	return a.tx(ctx, func(c mongo.SessionContext) error {
		if !join {
			_, e := a.col("matchmaking").DeleteOne(c, M{"_id": name})
			return e
		}
		var u User
		// Serialize concurrent logout with a join authenticated before the logout.
		res, err := a.col("sessions").UpdateOne(c, M{"_id": sessionID, "name": name, "expires": M{"$gt": time.Now()}}, M{"$inc": M{"queueversion": 1}})
		if err != nil {
			return err
		}
		if res.MatchedCount != 1 {
			return mongo.ErrNoDocuments
		}
		// Writing the user serializes joins with claims by another matcher.
		e := a.col("users").FindOneAndUpdate(c, M{"_id": name, "active": ""}, M{"$inc": M{"queueversion": 1}}).Decode(&u)
		if e != nil {
			return e
		}
		now := time.Now()
		_, e = a.col("matchmaking").UpdateOne(c, M{"_id": name}, M{"$setOnInsert": M{"joined": now}, "$set": M{"rating": u.Rating, "expires": now.Add(2 * time.Minute)}}, options.Update().SetUpsert(true))
		return e
	})
}
func compatible(x, y Ticket, now time.Time) bool {
	gap := int(math.Abs(float64(x.Rating - y.Rating)))
	return x.Name != y.Name && gap <= 100+50*int(now.Sub(x.Joined)/(10*time.Second)) && gap <= 100+50*int(now.Sub(y.Joined)/(10*time.Second))
}
func (a *app) pair(ctx context.Context, x, y Ticket) error {
	return a.tx(ctx, func(c mongo.SessionContext) error {
		now := time.Now()
		if now.UnixNano()%2 == 1 {
			x, y = y, x
		}
		g := Game{ID: randomID(), Players: []string{x.Name, y.Name}, Ratings: []int{x.Rating, y.Rating}, Clock: []int64{300000, 300000}, Since: now.UnixMilli(), Deadline: now.UnixMilli() + 300000, FEN: initial, Keys: []string{strings.TrimSuffix(initial, " 0 1")}, Created: now, Mode: "rated"}
		for _, p := range []Ticket{x, y} {
			r, e := a.col("matchmaking").DeleteOne(c, M{"_id": p.Name, "joined": p.Joined, "expires": M{"$gt": now}})
			if e != nil {
				return e
			}
			if r.DeletedCount != 1 {
				return conflict
			}
			u, e := a.col("users").UpdateOne(c, M{"_id": p.Name, "active": "", "rating": p.Rating}, M{"$set": M{"active": g.ID, "last": g.ID}})
			if e != nil {
				return e
			}
			if u.ModifiedCount != 1 {
				return conflict
			}
		}
		_, e := a.col("games").InsertOne(c, g)
		return e
	})
}
func (a *app) sweep(ctx context.Context) error {
	now := time.Now()
	cur, e := a.col("games").Find(ctx, M{"mode": "rated", "result": "", "deadline": M{"$lte": now.UnixMilli()}})
	if e != nil {
		return e
	}
	var overdue []Game
	if e = cur.All(ctx, &overdue); e != nil {
		return e
	}
	for _, g := range overdue {
		if e = a.act(ctx, "", Action{Type: "timeout", ID: g.ID, Revision: g.Revision}); e != nil && !errors.Is(e, conflict) {
			slog.Warn("timeout", "error", e)
		}
	}
	cur, e = a.col("matchmaking").Find(ctx, M{"expires": M{"$gt": now}}, options.Find().SetSort(bson.D{{Key: "joined", Value: 1}}))
	if e != nil {
		return e
	}
	var q []Ticket
	if e = cur.All(ctx, &q); e != nil {
		return e
	}
	used := map[string]bool{}
	for i, x := range q {
		if used[x.Name] {
			continue
		}
		for _, y := range q[i+1:] {
			if used[y.Name] || !compatible(x, y, now) {
				continue
			}
			if e = a.pair(ctx, x, y); e != nil && !errors.Is(e, conflict) {
				return e
			}
			used[y.Name] = true
			break
		}
	}
	return nil
}
// kFactor is the Elo step size. A player's first rated games move the rating
// quickly (80 for the first); it settles toward 16 as games accumulate.
func kFactor(played int) float64 { return 16 + 64*math.Exp(-float64(max(played, 0))/8) }

// delta is the change for a player rated own with played finished games who
// scored score (1, 0.5 or 0) against a player rated other.
func delta(own, other, played int, score float64) int {
	return int(math.Round(kFactor(played) * (score - 1/(1+math.Pow(10, float64(other-own)/400)))))
}
func (a *app) finish(c mongo.SessionContext, g *Game) error {
	white := map[string]float64{"1-0": 1, "0-1": 0, "1/2-1/2": 0.5}[g.Result]
	g.Deltas = []int{0, 0}
	for i, name := range g.Players {
		score, win := white, 0
		if i == 1 {
			score = 1 - white
		}
		if score == 1 {
			win = 1
		}
		// Each player's step depends on how many rated games they have finished.
		var u User
		if e := a.col("users").FindOne(c, M{"_id": name, "active": g.ID}).Decode(&u); e != nil {
			return e
		}
		g.Deltas[i] = delta(g.Ratings[i], g.Ratings[1-i], u.Played, score)
		e := a.col("users").FindOneAndUpdate(c, M{"_id": name, "active": g.ID}, M{"$set": M{"active": ""}, "$inc": M{"rating": g.Deltas[i], "played": 1, "wins": win}}, options.FindOneAndUpdate().SetReturnDocument(options.After)).Decode(&u)
		if e != nil {
			return e
		}
		_, e = a.col("leaderboard").ReplaceOne(c, M{"_id": name}, M{"_id": name, "rating": u.Rating, "played": u.Played, "wins": u.Wins}, options.Replace().SetUpsert(true))
		if e != nil {
			return e
		}
	}
	return nil
}
func (a *app) act(ctx context.Context, name string, op Action) error {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	now := time.Now().UnixMilli()
	return a.tx(ctx, func(c mongo.SessionContext) error {
		var g Game
		filter := M{"_id": op.ID, "revision": op.Revision, "result": "", "mode": "rated"}
		// Offers advance the event revision, but leave the position unchanged.
		if op.Type == "move" {
			filter["revision"] = M{"$gte": op.Revision}
			filter["$or"] = []M{{"positionrevision": M{"$lte": op.Revision}}, {"revision": op.Revision}}
		}
		if name != "" {
			filter["players"] = name
		}
		if e := a.col("games").FindOne(c, filter).Decode(&g); e != nil {
			return e
		}
		side := 0
		if name == g.Players[1] {
			side = 1
		}
		loss := []string{"0-1", "1-0"}
		elapsed := max(int64(0), now-g.Since)
		switch {
		case now >= g.Deadline:
			g.Result = loss[g.Turn]
			g.Reason = "timeout"
			// A bare king can never deliver mate even with help.
			pieces := strings.Fields(g.FEN)[0]
			if (g.Turn == 0 && !strings.ContainsAny(pieces, "qrbnp")) || (g.Turn == 1 && !strings.ContainsAny(pieces, "QRBNP")) {
				g.Result = "1/2-1/2"
			}
			g.Clock[g.Turn] = 0
		case op.Type == "resign":
			g.Result = loss[side]
			g.Reason = "resignation"
		case op.Type == "draw":
			if g.Offer == name {
				return conflict
			}
			if g.Offer != "" {
				g.Result = "1/2-1/2"
				g.Reason = "agreement"
			} else {
				g.Offer = name
			}
		case op.Type == "move" && side == g.Turn:
			reply, e := a.engine.ApplyMove(c, &pb.Position{Fen: g.FEN, Move: op.Move})
			if e != nil {
				return e
			}
			g.Clock[side] -= elapsed
			g.Turn = 1 - side
			g.Since = time.Now().UnixMilli()
			g.Deadline = g.Since + g.Clock[g.Turn]
			g.FEN = reply.Fen
			g.Ply++
			g.PositionRevision = g.Revision + 1
			g.Moves = append(g.Moves, reply.San)
			g.Keys = append(g.Keys, reply.Key)
			if g.Offer != name {
				g.Offer = ""
			}
			_, e = a.col("moves").InsertOne(c, M{"game": g.ID, "ply": g.Ply, "uci": op.Move, "san": reply.San, "fen": reply.Fen, "elapsed": elapsed})
			if e != nil {
				return e
			}
			g.Reason = reply.Terminal
			if g.Reason == "" {
				n := 0
				for _, k := range g.Keys {
					if k == reply.Key {
						n++
					}
				}
				if n >= 3 {
					g.Reason = "repetition"
				}
			}
			if g.Reason == "mate" {
				g.Result = loss[g.Turn]
			} else if g.Reason != "" {
				g.Result = "1/2-1/2"
			}
		default:
			return conflict
		}
		if g.Result != "" {
			if g.Reason == "resignation" || g.Reason == "agreement" {
				g.Clock[g.Turn] -= elapsed
			}
			if e := a.finish(c, &g); e != nil {
				return e
			}
		}
		g.Revision++
		r, e := a.col("games").ReplaceOne(c, filter, g)
		if e != nil {
			return e
		}
		if r.ModifiedCount != 1 {
			return conflict
		}
		return nil
	})
}
