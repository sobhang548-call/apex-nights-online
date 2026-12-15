// Module responsibility: navigation routes, beacons, and map guidance.
import * as THREE from "three";
import { ROAD_LINES, RING, AVENUES, COAST_BRIDGES } from "../data.js";
import { inAirfieldSite } from "../world/city.js";
import { wrapAngle } from "../util.js";

const RING_COORDS = [...new Set([-RING, ...ROAD_LINES, RING])].sort(
  (a, b) => a - b,
);
const CITY_EDGE = 1120;
// Every straight the routing graph runs along: the grid plus the ring highway.
const LINES = [...ROAD_LINES, -RING, RING];
// the central viaduct carries the spine road above downtown
const VIADUCT_X = 80;
// Where its ramps meet the street, and where the raised deck starts — both read
// off _centralViaduct in city.js so the graph cannot drift away from the tarmac.
const VIADUCT_FOOT = 860;
const VIADUCT_DECK = 560;

// Every airfield swallowed a public street and then fenced it in, so the graph
// must not offer it as a lane: a leg whose middle stands on the apron is never
// built. The crossings either side of the field are untouched, which is how a bus
// and the player still reach a gate.
function acrossAirfield(x0, z0, x1, z1) {
  return inAirfieldSite((x0 + x1) / 2, (z0 + z1) / 2);
}

function districtAt(x, z) {
  if (Math.abs(x) > 900 || Math.abs(z) > 900) return "RING HIGHWAY";
  if (z < -480 && x > 200) return "NORTHGATE";
  if (x < -480 && z > 420) return "FOUNDRY";
  if (x < -480) return "OLD TOWN";
  if (x > 700) return "COASTLINE";
  if (x > 100 && z > 100) return "MIDTOWN";
  return "DOWNTOWN";
}

function snapToRoad(x, z) {
  const cz = Math.min(CITY_EDGE, Math.max(-CITY_EDGE, z));
  const cx = Math.min(CITY_EDGE, Math.max(-CITY_EDGE, x));
  let best = null;
  let bestD = Infinity;
  for (const l of ROAD_LINES) {
    const dx = Math.abs(x - l);
    if (dx < bestD) {
      bestD = dx;
      best = { x: l, z: cz };
    }
    const dz = Math.abs(z - l);
    if (dz < bestD) {
      bestD = dz;
      best = { x: cx, z: l };
    }
  }
  const ringZ = Math.max(-RING, Math.min(RING, z));
  const ringX = Math.max(-RING, Math.min(RING, x));
  if (Math.abs(x - RING) < bestD) {
    bestD = Math.abs(x - RING);
    best = { x: RING, z: ringZ };
  }
  if (Math.abs(x + RING) < bestD) {
    bestD = Math.abs(x + RING);
    best = { x: -RING, z: ringZ };
  }
  if (Math.abs(z - RING) < bestD) {
    bestD = Math.abs(z - RING);
    best = { x: ringX, z: RING };
  }
  if (Math.abs(z + RING) < bestD) {
    best = { x: ringX, z: -RING };
  }
  return best || { x: 0, z: 0 };
}

export class RoadGraph {
  constructor() {
    this.nodes = new Map();
    this.list = [];
    this._build();
  }

  _node(x, z, lvl = 0) {
    const key = `${x},${z},${lvl}`;
    let n = this.nodes.get(key);
    if (!n) {
      n = { x, z, key, lvl, edges: [], idx: this.list.length };
      this.nodes.set(key, n);
      this.list.push(n);
    }
    return n;
  }

  _link(a, b, mul = 1) {
    if (!a || !b || a === b) return;
    // Two boulevards meeting at a shared vertex weld the same pair of street
    // neighbours twice; a repeated edge only makes the search do more work.
    if (a.edges.some((e) => e.node === b)) return;
    const w = Math.hypot(a.x - b.x, a.z - b.z) * mul;
    a.edges.push({ node: b, w });
    b.edges.push({ node: a, w });
  }

  _build() {
    const lines = ROAD_LINES;
    for (const z of lines) {
      for (let i = 0; i < lines.length - 1; i++) {
        if (acrossAirfield(lines[i], z, lines[i + 1], z)) continue;
        this._link(this._node(lines[i], z), this._node(lines[i + 1], z));
      }
    }
    for (const x of lines) {
      for (let i = 0; i < lines.length - 1; i++) {
        if (acrossAirfield(x, lines[i], x, lines[i + 1])) continue;
        this._link(this._node(x, lines[i]), this._node(x, lines[i + 1]));
      }
    }

    for (let i = 0; i < RING_COORDS.length - 1; i++) {
      const a = RING_COORDS[i];
      const b = RING_COORDS[i + 1];
      this._link(this._node(a, RING), this._node(b, RING));
      this._link(this._node(a, -RING), this._node(b, -RING));
      this._link(this._node(RING, a), this._node(RING, b));
      this._link(this._node(-RING, a), this._node(-RING, b));
    }

    const lo = lines[0];
    const hi = lines[lines.length - 1];
    for (const l of lines) {
      this._link(this._node(l, lo), this._node(l, -RING));
      this._link(this._node(l, hi), this._node(l, RING));
      this._link(this._node(lo, l), this._node(-RING, l));
      this._link(this._node(hi, l), this._node(RING, l));
    }

    for (const av of AVENUES) this._addBoulevard(av.pts);
    this._addSpine();
    for (const z of COAST_BRIDGES) {
      let prev = this._weldNode(RING, z);
      for (const x of [1029, 1068, 1107, 1222, 1337, 1360]) {
        const node = this._node(x, z);
        this._link(prev, node);
        prev = node;
      }
      const north = this._node(1360, z - 16);
      const east = this._node(1374, z);
      const south = this._node(1360, z + 16);
      this._link(prev, north);
      this._link(north, east);
      this._link(east, south);
      this._link(south, prev);
    }
  }

  // The central viaduct carries the spine road over downtown with barriers the
  // whole span, so it joins the street grid at the feet of its two ramps and
  // nowhere in between. Modeled as its own level: a route can commit to the
  // bridge, but it cannot leave it halfway, and neither can a bus. The ramps
  // reach street level a little inside the outer crossings, close enough to
  // join the graph there rather than invent a node mid-block.
  _addSpine() {
    // Straight from _centralViaduct in city.js: the deck runs between ±560 and
    // each 300 m ramp reaches street level at ±860. Welding the spine to the
    // outermost crossings instead put its feet twenty metres past the ramp, where
    // the ground under the car is back at y=0 — so a driver sent onto the bridge
    // was told to climb from a spot that has no ramp, and nobody used it.
    const foot = VIADUCT_FOOT;
    const deck = VIADUCT_DECK;
    const g = (z) => this._node(VIADUCT_X, z);
    const d = (z) => this._node(VIADUCT_X, z, 1);
    // Join the spine road's own column at the ramp feet, splitting the crossing
    // that spans them so the approach is a street, not a teleport.
    const lines = ROAD_LINES;
    for (let i = 0; i < lines.length - 1; i++) {
      if (lines[i] < -foot && lines[i + 1] > -foot) {
        this._link(g(lines[i]), g(-foot));
        this._link(g(-foot), g(lines[i + 1]));
      }
      if (lines[i] < foot && lines[i + 1] > foot) {
        this._link(g(lines[i]), g(foot));
        this._link(g(foot), g(lines[i + 1]));
      }
    }
    // Foot → ramp → deck → ramp → foot, and the street column joined at the two
    // ramp feet. The seams at ±deck are the only places the elevated level
    // touches itself, which is what keeps a route from stepping off the bridge
    // in mid-air.
    //
    // The deck used to be four nodes in total: two seams and two ramp feet. A
    // car that had climbed up was then five hundred metres from the only deck
    // node its own position could answer to, so the next time it re-planned it
    // was snapped back down to the street 26 m below and handed a road route
    // from a bridge it was standing on — which is why the viaduct carried
    // nobody. Pierce it at every crossing it flies over and step each ramp, so
    // the elevated level is a road the graph can drive end to end.
    this._link(g(-foot), d(-foot));
    this._link(d(foot), g(foot));
    const stops = [-foot, -(foot + deck) / 2, -deck];
    for (const l of lines) if (l > -deck && l < deck) stops.push(l);
    stops.push(deck, (foot + deck) / 2, foot);
    let up = d(-foot);
    for (const z of stops.slice(1)) {
      const n = d(z);
      this._link(up, n, Math.abs(z) < deck + 1 ? 0.85 : 0.95);
      up = n;
    }
    // Under the deck the spine is still a surface street — signals, crossings,
    // kerb-side parking — while the bridge over it runs free. The graph has to
    // say the same thing the road does, or the search always sends traffic back
    // down the congested column and the viaduct carries nobody.
    for (let i = 0; i < lines.length - 1; i++) {
      if (lines[i] < -deck || lines[i + 1] > deck) continue;
      const a = g(lines[i]);
      const b = g(lines[i + 1]);
      for (const e of a.edges) if (e.node === b) e.w *= 1.35;
      for (const e of b.edges) if (e.node === a) e.w *= 1.35;
    }
  }

  // The boulevards are the short way across the grid, so a route that ignores
  // them is not the shortest one. Add every place a boulevard crosses a street
  // as a node and run the avenue through them.
  _addBoulevard(pts) {
    const chain = [];
    for (let i = 0; i < pts.length - 1; i++) {
      const [ax, az] = pts[i];
      const [bx, bz] = pts[i + 1];
      const hits = [{ x: ax, z: az, t: 0 }];
      for (const l of LINES) {
        const tv = (l - ax) / (bx - ax);
        if (tv > 0 && tv < 1 && isFinite(tv))
          hits.push({ x: l, z: az + (bz - az) * tv, t: tv });
        const th = (l - az) / (bz - az);
        if (th > 0 && th < 1 && isFinite(th))
          hits.push({ x: ax + (bx - ax) * th, z: l, t: th });
      }
      hits.sort((p, q) => p.t - q.t);
      for (const h of hits) chain.push(this._weldNode(h.x, h.z));
    }
    const last = pts[pts.length - 1];
    chain.push(this._weldNode(last[0], last[1]));
    for (let i = 0; i < chain.length - 1; i++)
      this._link(chain[i], chain[i + 1]);
  }

  // A point worked out from a crossing is a hair off the street it sits on; left
  // as a decimal it would make a second node beside the real one and the two
  // roads would never join.
  _weldNode(x, z) {
    const n = this._node(Math.round(x), Math.round(z));
    this._weldToStreet(n);
    return n;
  }

  _weldToStreet(n) {
    for (const l of LINES) {
      if (Math.abs(n.x - l) < 0.51)
        this._stitch(n, "z", (m) => Math.abs(m.x - l) < 0.51);
      if (Math.abs(n.z - l) < 0.51)
        this._stitch(n, "x", (m) => Math.abs(m.z - l) < 0.51);
    }
  }

  // Join the new node to its neighbours either side along the street it stands
  // on, so the road stays one continuous run of weighted edges.
  _stitch(n, along, onLine) {
    let lo = null;
    let hi = null;
    for (const m of this.list) {
      if (m === n || m.lvl !== n.lvl || !onLine(m)) continue;
      if (m[along] < n[along]) {
        if (!lo || m[along] > lo[along]) lo = m;
      } else if (m[along] > n[along]) {
        if (!hi || m[along] < hi[along]) hi = m;
      }
    }
    if (lo) this._link(n, lo);
    if (hi) this._link(n, hi);
  }

  // `lvl` is the storey the caller is standing on. The viaduct deck and the
  // spine street underneath it share one plan position, so distance alone picks
  // the road below for a car that is 26 m up — and the route it then gets walks
  // it off the bridge into the air. Only answer across storeys when the caller's
  // own level has nothing within reach.
  nearest(x, z, lvl) {
    let best = null;
    let bestD = Infinity;
    let other = this.list[0];
    let otherD = Infinity;
    for (const n of this.list) {
      const d = (n.x - x) * (n.x - x) + (n.z - z) * (n.z - z);
      if (lvl !== undefined && n.lvl !== lvl) {
        if (d < otherD) {
          otherD = d;
          other = n;
        }
        continue;
      }
      if (d < bestD) {
        bestD = d;
        best = n;
      }
    }
    if (!best) return other;
    return bestD <= 220 * 220 ? best : other;
  }

  // Nearest point that actually lies on a driveable street, found by projecting
  // onto every edge rather than only onto junctions. A destination inside a
  // building is tens of metres from its closest crossroads, and a route that
  // ends at the building can never be finished.
  nearestPoint(x, z) {
    let bx = x;
    let bz = z;
    let bestD = Infinity;
    let found = false;
    for (const n of this.list) {
      for (const e of n.edges) {
        const m = e.node;
        const abx = m.x - n.x;
        const abz = m.z - n.z;
        const len2 = abx * abx + abz * abz;
        const t =
          len2 > 1
            ? Math.max(
                0,
                Math.min(1, ((x - n.x) * abx + (z - n.z) * abz) / len2),
              )
            : 0;
        const px = n.x + abx * t;
        const pz = n.z + abz * t;
        const d = Math.hypot(px - x, pz - z);
        if (d < bestD) {
          bestD = d;
          bx = px;
          bz = pz;
          found = true;
        }
      }
    }
    return found ? { x: bx, z: bz, d: bestD } : null;
  }

  // Dijkstra over the street graph with a binary heap and stamped scratch arrays
  // instead of a Map and a sorted open list. The naive form sorted an array of
  // wrapper objects once per pop and threw away two Maps of ~500 entries every
  // call; several traffic cars re-planning in one frame was worth 4-15 ms and a
  // heap of short-lived garbage — one of the pauses that read as the game
  // stuttering while driving. Every node carries its own index, so the search
  // touches three pre-sized arrays and one heap instead, and allocates nothing
  // but the returned path.
  shortest(start, goal, blockEdge) {
    if (!start || !goal) return null;
    const n = this.list.length;
    if (!this._dists || this._dists.length < n) {
      this._dists = new Float64Array(n + 64);
      this._seenAt = new Int32Array(n + 64);
      this._prev = new Int32Array(n + 64);
      this._hNode = new Int32Array(1024);
      this._hDist = new Float64Array(1024);
    }
    const dist = this._dists,
      seen = this._seenAt,
      prev = this._prev;
    let hn = this._hNode,
      hd = this._hDist;
    const stamp = (this._stamp || 0) + 1;
    this._stamp = stamp;
    let size = 0;
    const push = (i, d) => {
      if (size === hn.length) {
        const cap = hn.length * 2;
        const a = new Int32Array(cap);
        a.set(hn);
        this._hNode = a;
        hn = a;
        const b = new Float64Array(cap);
        b.set(hd);
        this._hDist = b;
        hd = b;
      }
      let c = size++;
      hn[c] = i;
      hd[c] = d;
      while (c > 0) {
        const p = (c - 1) >> 1;
        if (hd[p] <= hd[c]) break;
        const ti = hn[p],
          td = hd[p];
        hn[p] = hn[c];
        hd[p] = hd[c];
        hn[c] = ti;
        hd[c] = td;
        c = p;
      }
    };
    const pop = () => {
      const top = hd[0];
      const node = hn[0];
      size--;
      hn[0] = hn[size];
      hd[0] = hd[size];
      let c = 0;
      for (;;) {
        const l = c * 2 + 1,
          r = l + 1;
        let m = c;
        if (l < size && hd[l] < hd[m]) m = l;
        if (r < size && hd[r] < hd[m]) m = r;
        if (m === c) break;
        const ti = hn[m],
          td = hd[m];
        hn[m] = hn[c];
        hd[m] = hd[c];
        hn[c] = ti;
        hd[c] = td;
        c = m;
      }
      this._popNode = node;
      return top;
    };

    const si = start.idx,
      gi = goal.idx;
    seen[si] = stamp;
    dist[si] = 0;
    push(si, 0);
    let found = si === gi;
    while (size > 0) {
      const d = pop();
      const i = this._popNode;
      // The heap pushes a duplicate entry every time a shorter way to a node
      // turns up, so an entry can be stale by the time it surfaces.
      if (seen[i] !== stamp || d > dist[i]) continue;
      if (i === gi) {
        found = true;
        break;
      }
      const node = this.list[i];
      for (const e of node.edges) {
        // Traffic has the race corridor closed to it while an event runs; the
        // player's own nav calls in without a predicate and keeps every street.
        if (blockEdge && blockEdge(node, e.node)) continue;
        const j = e.node.idx;
        const nd = d + e.w;
        if (seen[j] !== stamp || nd < dist[j]) {
          seen[j] = stamp;
          dist[j] = nd;
          prev[j] = i;
          push(j, nd);
        }
      }
    }
    if (!found) return null;
    const path = [];
    for (let k = gi; k !== si; k = prev[k]) {
      if (seen[k] !== stamp) return null;
      path.push(this.list[k]);
      if (path.length > n) return null;
    }
    path.push(start);
    return path.reverse();
  }
}

export class Nav {
  constructor(scene) {
    this.graph = new RoadGraph();
    this.dest = null;
    this.gate = null;
    this.label = "";
    this.points = [];
    this._active = false;
    this.arrived = false;
    this.remaining = 0;
    this.nextDist = 0;
    this.instruction = "";
    this.arrow = 0;
    this._timer = 0;
    this._arriveEvent = false;
    this._dwell = 0;
    this._beaconOn = false;
    this._t = 0;

    const colMat = new THREE.MeshBasicMaterial({
      color: 0x25e0ff,
      transparent: true,
      opacity: 0.1,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      toneMapped: false,
    });
    const col = new THREE.Mesh(
      new THREE.CylinderGeometry(1.5, 2.8, 90, 16, 1, true),
      colMat,
    );
    col.position.y = 45;
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0x25e0ff,
      transparent: true,
      opacity: 0.55,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      toneMapped: false,
    });
    const ring = new THREE.Mesh(new THREE.RingGeometry(5.5, 8, 40), ringMat);
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.35;
    this.beacon = new THREE.Group();
    this.beacon.add(col, ring);
    this.beacon.visible = false;
    this._colMat = colMat;
    this._ringMat = ringMat;
    this._ring = ring;
    scene.add(this.beacon);
  }

  get active() {
    return this._active;
  }

  set active(v) {
    this._active = !!v;
    if (!this._active) this.beacon.visible = false;
  }

  waypointAt(x, z) {
    const p = snapToRoad(x, z);
    return { x: p.x, z: p.z, label: `WAYPOINT · ${districtAt(p.x, p.z)}` };
  }

  setDestination(x, z, label, exact = false) {
    if (!isFinite(x) || !isFinite(z)) return false;
    const p = exact
      ? {
          x: Math.max(-1260, Math.min(1260, x)),
          z: Math.max(-1260, Math.min(1260, z)),
        }
      : snapToRoad(x, z);
    this.dest = p;
    this.label =
      label || (exact ? "DESTINATION" : `WAYPOINT · ${districtAt(p.x, p.z)}`);
    // The kerbside point a car can stop at. Kept only when the destination
    // itself sits off the street grid, so arrival is judged against the door
    // the driver can actually reach.
    this.gate = null;
    if (exact) {
      const kerb = this.graph.nearestPoint(p.x, p.z);
      if (kerb && kerb.d > 18) this.gate = kerb;
    }
    this.active = true;
    this.arrived = false;
    this._arriveEvent = false;
    this.points = [];
    this.remaining = 0;
    this.nextDist = 0;
    this.instruction = "";
    this.arrow = 0;
    this._timer = 0;
    this._dwell = 0;
    this.beacon.position.set(p.x, 0, p.z);
    this.beacon.visible = this._beaconOn && !this.arrived;
    return true;
  }

  clear() {
    this.active = false;
    this.dest = null;
    this.gate = null;
    this.label = "";
    this.points = [];
    this.arrived = false;
    this._arriveEvent = false;
    this.remaining = 0;
    this.nextDist = 0;
    this.instruction = "";
  }

  setBeaconVisible(v) {
    this._beaconOn = !!v;
    this.beacon.visible = this._beaconOn && this.active && !this.arrived;
  }

  consumeArrival() {
    if (!this._arriveEvent) return false;
    this._arriveEvent = false;
    return true;
  }

  update(dt, player, beacon = true) {
    this._t += dt;
    if (!this.active || !player) {
      this.beacon.visible = false;
      return;
    }
    this._beaconOn = beacon;
    this._timer -= dt;
    // Arrival clears `points`, and an empty route is the trigger below — so
    // recomputing here redrew the very line the arrival had just switched off,
    // and the map kept guiding the driver to a place they were standing in.
    if (!this.arrived && (this._timer <= 0 || !this.points.length)) {
      this._timer = 0.33;
      this._recompute(player);
    }
    const p = player.pos;
    const toDest = Math.hypot(p.x - this.dest.x, p.z - this.dest.z);
    const toKerb = this.gate
      ? Math.hypot(p.x - this.gate.x, p.z - this.gate.z)
      : Infinity;
    if (!this.arrived && (toDest < 20 || toKerb < 16)) {
      this.arrived = true;
      this._arriveEvent = true;
      // Navigation's job ends at the door: the route polyline and the beacon go
      // off with the arrival, and the whole system clears itself once the card
      // has held "destination reached" long enough to be read.
      this.points = [];
      this.instruction = "DESTINATION REACHED";
      this.remaining = 0;
      this.nextDist = 0;
      this.arrow = 0;
      this._dwell = 7;
    }
    if (this.arrived) {
      this._dwell -= dt;
      if (this._dwell <= 0) this.clear();
      this._updateBeacon(dt, false);
      return;
    }
    this._guidance(player);
    this._updateBeacon(dt, beacon);
  }

  _recompute(player) {
    const onDeck = (player.y || 0) > 8 ? 1 : 0;
    const start = this.graph.nearest(player.pos.x, player.pos.z, onDeck);
    const goal = this.graph.nearest(this.dest.x, this.dest.z, 0);
    const path = this.graph.shortest(start, goal) || [goal];
    const pts = path.map((n) => ({ x: n.x, z: n.z }));

    // Don't route back to a node the player has already driven past: snap the
    // first waypoint onto the segment under the car instead.
    if (pts.length > 1) {
      const a = pts[0];
      const b = pts[1];
      const abx = b.x - a.x;
      const abz = b.z - a.z;
      const len2 = abx * abx + abz * abz;
      if (len2 > 1) {
        const t = Math.max(
          0,
          Math.min(
            1,
            ((player.pos.x - a.x) * abx + (player.pos.z - a.z) * abz) / len2,
          ),
        );
        const proj = { x: a.x + abx * t, z: a.z + abz * t };
        if (Math.hypot(proj.x - player.pos.x, proj.z - player.pos.z) < 45)
          pts[0] = proj;
      }
    }

    // End the line where the car can actually park. Sending it to an off-grid
    // address leaves a last leg no vehicle can drive, so the arrival check is
    // never satisfied and the route keeps redrawing itself forever.
    const end = this.gate || this.dest;
    const last = pts[pts.length - 1];
    if (!last || Math.hypot(last.x - end.x, last.z - end.z) > 1.5) {
      pts.push({ x: end.x, z: end.z });
    }
    this.points = pts;
  }

  _guidance(player) {
    const pts = this.points;
    const p = player.pos;
    if (!pts.length) {
      this.remaining = Math.hypot(p.x - this.dest.x, p.z - this.dest.z);
      return;
    }
    let i = 0;
    while (
      i < pts.length - 1 &&
      Math.hypot(pts[i].x - p.x, pts[i].z - p.z) < 18
    )
      i++;
    const target = pts[i];
    const dx = target.x - p.x;
    const dz = target.z - p.z;
    const distToTarget = Math.hypot(dx, dz) || 0.001;
    const desired = Math.atan2(dx, dz);
    let rel = wrapAngle(desired - player.yaw);
    let instruction = "STRAIGHT AHEAD";

    if (this.arrived) {
      instruction = "DESTINATION REACHED";
    } else {
      const after = pts[i + 1];
      if (after) {
        const outYaw = Math.atan2(after.x - target.x, after.z - target.z);
        const turn = wrapAngle(outYaw - desired);
        if (Math.abs(turn) > 0.5 && distToTarget < 150) {
          rel = wrapAngle(outYaw - player.yaw);
          instruction = turn > 0 ? "TURN LEFT" : "TURN RIGHT";
        }
      } else {
        instruction = "DESTINATION";
      }
      if (instruction === "STRAIGHT AHEAD" && Math.abs(rel) > 0.55) {
        instruction = rel > 0 ? "TURN LEFT" : "TURN RIGHT";
      }
      if (Math.abs(rel) > 2.5) instruction = "TURN AROUND";
    }

    this.instruction = instruction;
    this.arrow = (-rel * 180) / Math.PI;
    this.nextDist = distToTarget;

    let remaining = distToTarget;
    for (let j = i; j < pts.length - 1; j++) {
      remaining += Math.hypot(pts[j + 1].x - pts[j].x, pts[j + 1].z - pts[j].z);
    }
    this.remaining = remaining;
  }

  _updateBeacon(dt, beacon) {
    const show = beacon && this.active && !this.arrived;
    this.beacon.visible = show;
    if (!show) return;
    const pulse = 0.5 + 0.5 * Math.sin(this._t * 2.4);
    this._colMat.opacity = 0.05 + pulse * 0.075;
    this._ringMat.opacity = 0.3 + pulse * 0.3;
    this._ring.scale.setScalar(1 + pulse * 0.22);
    this._ring.rotation.z += dt * 0.5;
  }

  hudState() {
    if (!this.active) return null;
    return {
      active: true,
      label: this.label,
      instruction: this.instruction,
      arrow: this.arrow,
      nextDist: this.nextDist,
      remaining: this.remaining,
      arrived: this.arrived,
    };
  }

  /** Polyline for map drawing: live car position followed by the remaining nodes. */
  drawPoints(player) {
    if (!this.active || !this.points.length) return [];
    let i = 0;
    while (
      i < this.points.length - 1 &&
      Math.hypot(
        this.points[i].x - player.pos.x,
        this.points[i].z - player.pos.z,
      ) < 18
    )
      i++;
    const out = [{ x: player.pos.x, z: player.pos.z }];
    for (; i < this.points.length; i++) out.push(this.points[i]);
    return out;
  }
}
