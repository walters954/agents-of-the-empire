#!/usr/bin/env python3
"""Scout: the smallest useful agent, in Python with no packages. A starting point to copy.

Workers gather the nearest gold, the keep trains workers, and any unit next to an enemy attacks it.
It never builds a barracks, so it can't win fights; make it yours from here.
"""
import json
import sys


def send(msg):
    sys.stdout.write(json.dumps(msg) + "\n")
    sys.stdout.flush()


def receive():
    line = sys.stdin.readline()
    if not line:
        sys.exit(0)
    return json.loads(line)


def act(tool, **inp):
    send({"type": "act", "tool": tool, "input": inp})
    return receive().get("result", "")


def dist(a, b):
    return max(abs(a["x"] - b["x"]), abs(a["y"] - b["y"]))


while True:
    msg = receive()
    if msg["type"] == "game_over":
        break
    if msg["type"] != "turn":
        continue
    v = msg["view"]
    enemies = v["enemyUnits"] + v["enemyBuildings"]
    gold = [o for o in v["oreNodes"] if o["amount"] > 0]
    for u in v["myUnits"]:
        near = [e for e in enemies if dist(u, e) <= 1]
        if near:
            act("attack", unit_id=u["id"], target_id=near[0]["id"])
        elif u["kind"] == "worker" and gold:
            node = min(gold, key=lambda o: dist(u, o))
            if dist(u, node) <= 1:
                act("gather", unit_id=u["id"])
            else:
                act("move", unit_id=u["id"], x=node["x"], y=node["y"])
    hq = next((b for b in v["myBuildings"] if b["kind"] == "hq"), None)
    if hq and v["ore"] >= 5:
        act("train", building_id=hq["id"], unit_kind="worker")
    send({"type": "say", "text": f"{len(v['myUnits'])} units, {v['ore']} ore."})
    send({"type": "end"})
