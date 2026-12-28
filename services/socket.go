package main

import (
	"github.com/gorilla/websocket"
	"net/http"
	"time"
)

func (a *app) socket(w http.ResponseWriter, r *http.Request) {
	name, e := a.session(r)
	if e != nil {
		fail(w, 401, "Sign in required")
		return
	}
	upgrader := websocket.Upgrader{HandshakeTimeout: 5 * time.Second}
	ws, e := upgrader.Upgrade(w, r, nil)
	if e != nil {
		return
	}
	defer ws.Close()
	ws.SetReadLimit(2048)
	ctx := r.Context()
	actions := make(chan Action, 4)
	done := make(chan struct{})
	defer close(done)
	go func() {
		defer close(actions)
		for {
			var op Action
			ws.SetReadDeadline(time.Now().Add(45 * time.Second))
			if ws.ReadJSON(&op) != nil {
				return
			}
			select {
			case actions <- op:
			case <-done:
				return
			}
		}
	}()
	write := func(data any) bool {
		ws.SetWriteDeadline(time.Now().Add(5 * time.Second))
		return ws.WriteJSON(data) == nil
	}
	ticker := time.NewTicker(400 * time.Millisecond)
	defer ticker.Stop()
	completed := false
	previous := ""
	revision := -1
	last := time.Time{}
	for {
		var u User
		if a.col("users").FindOne(ctx, M{"_id": name}).Decode(&u) != nil {
			return
		}
		if u.Last != "" && (previous != u.Last || !completed || revision < 0) {
			var g Game
			if a.col("games").FindOne(ctx, M{"_id": u.Last, "players": name}).Decode(&g) != nil {
				return
			}
			if previous != g.ID || revision != g.Revision {
				if !write(M{"game": g, "now": time.Now().UnixMilli()}) {
					return
				}
				previous = g.ID
				revision = g.Revision
			}
			completed = g.Result != ""
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		case op, ok := <-actions:
			if !ok {
				return
			}
			if who, err := a.session(r); err != nil || who != name {
				return
			}
			if op.Type == "ping" {
				if !write(M{"pong": true}) {
					return
				}
				continue
			}
			if time.Since(last) < 100*time.Millisecond || a.act(ctx, name, op) != nil {
				if !write(M{"error": "Action rejected. Refreshing game."}) {
					return
				}
				revision = -1
			}
			last = time.Now()
		}
	}
}
