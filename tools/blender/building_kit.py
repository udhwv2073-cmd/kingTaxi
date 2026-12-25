"""King Taxi - procedural building kit (20 archetypes, Blender headless).

Every archetype is assembled from flat-shaded, single-sided faces grouped by
material.  Coordinates: Blender X right, -Y = street front, Z up.  After glTF
export (+Y up) the front faces +Z in three.js.

The module is imported by taxi.py right before BUILD is defined:
    "building_a": lambda: building_kit.building_a()
and shares taxi.mat / taxi.join / taxi.mesh_obj with the main generator.
"""
import math
import random

import taxi


# --------------------------------------------------------------------------- #
#  low level kit
# --------------------------------------------------------------------------- #
class Kit:
    """Accumulates single-sided flat-shaded faces per material key."""

    def __init__(self, name, w, d):
        self.name = name
        self.w = float(w)
        self.d = float(d)
        self.hw = self.w / 2.0
        self.hd = self.d / 2.0
        self.v = {}
        self.f = {}
        self.mats = {}
        self.keys = []
        self.mn = [1e9, 1e9, 1e9]
        self.mx = [-1e9, -1e9, -1e9]

    # ---- materials ------------------------------------------------------- #
    def defm(self, key, hexrgb, rough=0.85, emit=0.0, metal=0.0):
        m = taxi.mat("bk_" + key, hexrgb, rough=rough, emit=emit, metal=metal)
        try:
            m.use_backface_culling = True
        except Exception:
            pass
        self.mats[key] = m
        if key not in self.v:
            self.keys.append(key)
            self.v[key] = []
            self.f[key] = []
        return key

    # ---- raw faces ------------------------------------------------------- #
    def _add(self, key, pts):
        vs = self.v[key]
        base = len(vs)
        mn, mx = self.mn, self.mx
        for p in pts:
            x, y, z = p
            vs.append((x, y, z))
            if x < mn[0]:
                mn[0] = x
            if x > mx[0]:
                mx[0] = x
            if y < mn[1]:
                mn[1] = y
            if y > mx[1]:
                mx[1] = y
            if z < mn[2]:
                mn[2] = z
            if z > mx[2]:
                mx[2] = z
        self.f[key].append(tuple(range(base, base + len(pts))))

    def poly(self, key, pts, out=None):
        """Add a flat convex polygon.  If out=(x,y,z) is given the winding is
        flipped automatically when its normal points against out."""
        pts = [(float(p[0]), float(p[1]), float(p[2])) for p in pts]
        if out is not None:
            p0 = pts[0]
            nx = ny = nz = 0.0
            for i in range(1, len(pts) - 1):
                ax, ay, az = pts[i][0] - p0[0], pts[i][1] - p0[1], pts[i][2] - p0[2]
                bx, by, bz = pts[i + 1][0] - p0[0], pts[i + 1][1] - p0[1], pts[i + 1][2] - p0[2]
                nx += ay * bz - az * by
                ny += az * bx - ax * bz
                nz += ax * by - ay * bx
            if nx * out[0] + ny * out[1] + nz * out[2] < 0.0:
                pts.reverse()
        self._add(key, pts)

    def quad(self, key, a, b, c, d, out=None):
        self.poly(key, (a, b, c, d), out)

    def tri(self, key, a, b, c, out=None):
        self.poly(key, (a, b, c), out)

    # ---- boxes / frustums ------------------------------------------------ #
    def boxb(self, key, x0, x1, y0, y1, z0, z1, top=True, bottom=False):
        if x1 <= x0 or y1 <= y0 or z1 <= z0:
            return
        self.quad(key, (x0, y0, z0), (x1, y0, z0), (x1, y0, z1), (x0, y0, z1))          # front -Y
        self.quad(key, (x1, y0, z0), (x1, y1, z0), (x1, y1, z1), (x1, y0, z1))          # right +X
        self.quad(key, (x1, y1, z0), (x0, y1, z0), (x0, y1, z1), (x1, y1, z1))          # back +Y
        self.quad(key, (x0, y1, z0), (x0, y0, z0), (x0, y0, z1), (x0, y1, z1))          # left -X
        if top:
            self.quad(key, (x0, y0, z1), (x1, y0, z1), (x1, y1, z1), (x0, y1, z1))
        if bottom:
            self.quad(key, (x0, y0, z0), (x0, y1, z0), (x1, y1, z0), (x1, y0, z0))

    def box(self, key, cx, cy, cz, sx, sy, sz, top=True, bottom=False):
        self.boxb(key, cx - sx / 2.0, cx + sx / 2.0, cy - sy / 2.0, cy + sy / 2.0,
                  cz - sz / 2.0, cz + sz / 2.0, top=top, bottom=bottom)

    def frustum(self, key, x0, x1, y0, y1, z0, tx0, tx1, ty0, ty1, z1, top=True, bottom=False):
        self.quad(key, (x0, y0, z0), (x1, y0, z0), (tx1, ty0, z1), (tx0, ty0, z1))
        self.quad(key, (x1, y0, z0), (x1, y1, z0), (tx1, ty1, z1), (tx1, ty0, z1))
        self.quad(key, (x1, y1, z0), (x0, y1, z0), (tx0, ty1, z1), (tx1, ty1, z1))
        self.quad(key, (x0, y1, z0), (x0, y0, z0), (tx0, ty0, z1), (tx0, ty1, z1))
        if top:
            self.quad(key, (tx0, ty0, z1), (tx1, ty0, z1), (tx1, ty1, z1), (tx0, ty1, z1))
        if bottom:
            self.quad(key, (x0, y0, z0), (x0, y1, z0), (x1, y1, z0), (x1, y0, z0))

    # ---- roofs ----------------------------------------------------------- #
    def _roof_build(self, key, faces, edges, thick):
        for pts, hint in faces:
            self.poly(key, pts, hint)
        if thick and thick > 0:
            low = {}
            def lowp(p):
                k = (round(p[0], 5), round(p[1], 5), round(p[2], 5))
                if k not in low:
                    low[k] = (p[0], p[1], p[2] - thick)
                return low[k]
            for pts, hint in faces:
                self.poly(key, [lowp(p) for p in pts], (-hint[0], -hint[1], -hint[2]))
            for p, q, hint in edges:
                self.quad(key, lowp(p), p, q, lowp(q), hint)

    def gable_roof(self, key, x0, x1, y0, y1, ze, zr, along="y", thick=0.0, ends=True):
        if along == "y":
            xm = (x0 + x1) / 2.0
            A, D = (x0, y0, ze), (x1, y0, ze)
            B, C = (x0, y1, ze), (x1, y1, ze)
            R0, R1 = (xm, y0, zr), (xm, y1, zr)
            faces = [
                (((A, R0, R1, B)), (-1, 0, 1)),
                (((D, C, R1, R0)), (1, 0, 1)),
                (((A, D, R0)), (0, -1, 0.3)),
                (((C, B, R1)), (0, 1, 0.3)),
            ]
            edges = [
                (A, B, (-1, 0, 0)), (D, C, (1, 0, 0)),
                (A, D, (0, -1, 0)), (D, R0, (0, -1, 0)), (R0, A, (0, -1, 0)),
                (C, B, (0, 1, 0)), (B, R1, (0, 1, 0)), (R1, C, (0, 1, 0)),
            ]
        else:
            ym = (y0 + y1) / 2.0
            A, D = (x0, y0, ze), (x1, y0, ze)
            B, C = (x0, y1, ze), (x1, y1, ze)
            R0, R1 = (x0, ym, zr), (x1, ym, zr)
            faces = [
                (((A, D, R1, R0)), (0, -1, 1)),
                (((C, B, R0, R1)), (0, 1, 1)),
                (((B, A, R0)), (-1, 0, 0.3)),
                (((D, C, R1)), (1, 0, 0.3)),
            ]
            edges = [
                (A, D, (0, -1, 0)), (C, B, (0, 1, 0)),
                (A, B, (-1, 0, 0)), (B, R0, (-1, 0, 0)), (R0, A, (-1, 0, 0)),
                (D, C, (1, 0, 0)), (C, R1, (1, 0, 0)), (R1, D, (1, 0, 0)),
            ]
        if not ends:
            faces = faces[:2]
        self._roof_build(key, faces, edges, thick)

    def hip_roof(self, key, x0, x1, y0, y1, ze, zr, along="y", inset=1.0, thick=0.0):
        if along == "y":
            xm = (x0 + x1) / 2.0
            ins = max(0.05, min(inset, (y1 - y0) / 2.0 - 0.05))
            A, D = (x0, y0, ze), (x1, y0, ze)
            B, C = (x0, y1, ze), (x1, y1, ze)
            R0, R1 = (xm, y0 + ins, zr), (xm, y1 - ins, zr)
            faces = [
                (((A, R0, R1, B)), (-1, 0, 1)),
                (((D, C, R1, R0)), (1, 0, 1)),
                (((A, D, R0)), (0, -1, 0.3)),
                (((C, B, R1)), (0, 1, 0.3)),
            ]
            edges = [
                (A, B, (-1, 0, 0)), (D, C, (1, 0, 0)),
                (A, D, (0, -1, 0)), (D, R0, (0, -1, 0)), (R0, A, (0, -1, 0)),
                (C, B, (0, 1, 0)), (B, R1, (0, 1, 0)), (R1, C, (0, 1, 0)),
            ]
        else:
            ym = (y0 + y1) / 2.0
            ins = max(0.05, min(inset, (x1 - x0) / 2.0 - 0.05))
            A, D = (x0, y0, ze), (x1, y0, ze)
            B, C = (x0, y1, ze), (x1, y1, ze)
            R0, R1 = (x0 + ins, ym, zr), (x1 - ins, ym, zr)
            faces = [
                (((A, D, R1, R0)), (0, -1, 1)),
                (((C, B, R0, R1)), (0, 1, 1)),
                (((B, A, R0)), (-1, 0, 0.3)),
                (((D, C, R1)), (1, 0, 0.3)),
            ]
            edges = [
                (A, D, (0, -1, 0)), (C, B, (0, 1, 0)),
                (A, B, (-1, 0, 0)), (B, R0, (-1, 0, 0)), (R0, A, (-1, 0, 0)),
                (D, C, (1, 0, 0)), (C, R1, (1, 0, 0)), (R1, D, (1, 0, 0)),
            ]
        self._roof_build(key, faces, edges, thick)

    # ---- round shapes ---------------------------------------------------- #
    def cyl(self, key, cx, cy, z0, z1, r, n=10, rt=None, top=True, bottom=False, rot=0.0):
        rt = r if rt is None else rt
        if rt <= 1e-5:
            return self.cone(key, cx, cy, z0, z1, r, n=n, rot=rot, bottom=bottom)
        b, t = [], []
        for i in range(n):
            a = rot + 2.0 * math.pi * i / n
            ca, sa = math.cos(a), math.sin(a)
            b.append((cx + r * ca, cy + r * sa, z0))
            t.append((cx + rt * ca, cy + rt * sa, z1))
        for i in range(n):
            j = (i + 1) % n
            self.quad(key, b[i], b[j], t[j], t[i])
        if top:
            self.poly(key, t, (0, 0, 1))
        if bottom:
            self.poly(key, b, (0, 0, -1))

    def cone(self, key, cx, cy, z0, z1, r, n=8, rot=0.0, bottom=False):
        b = []
        apex = (cx, cy, z1)
        for i in range(n):
            a = rot + 2.0 * math.pi * i / n
            b.append((cx + r * math.cos(a), cy + r * math.sin(a), z0))
        for i in range(n):
            j = (i + 1) % n
            self.tri(key, b[i], b[j], apex)
        if bottom:
            self.poly(key, b, (0, 0, -1))

    def dome(self, key, cx, cy, z, rx, ry, h, n=10, rings=3, bottom=False):
        ring = []
        for i in range(rings):
            phi = (math.pi / 2.0) * i / rings
            rr = math.cos(phi)
            zz = z + h * math.sin(phi)
            ring.append([(cx + rx * rr * math.cos(2 * math.pi * j / n),
                          cy + ry * rr * math.sin(2 * math.pi * j / n), zz) for j in range(n)])
        apex = (cx, cy, z + h)
        for j in range(n):
            k = (j + 1) % n
            self.tri(key, ring[0][j], ring[0][k], apex if rings == 1 else ring[1][k])
        for i in range(1, rings):
            for j in range(n):
                k = (j + 1) % n
                if i == rings - 1:
                    self.tri(key, ring[i][j], ring[i][k], apex)
                else:
                    self.quad(key, ring[i][j], ring[i][k], ring[i + 1][k], ring[i + 1][j])
        if bottom:
            self.poly(key, ring[0], (0, 0, -1))

    # ---- decals on the four facade planes -------------------------------- #
    def wpt(self, side, u, v, o=0.0):
        if side == "F":
            return (u, -self.hd - o, v)
        if side == "B":
            return (-u, self.hd + o, v)
        if side == "R":
            return (self.hw + o, u, v)
        return (-self.hw - o, -u, v)

    def dquad(self, key, side, u0, u1, v0, v1, off=0.02):
        self.poly(key, (self.wpt(side, u0, v0, off), self.wpt(side, u1, v0, off),
                        self.wpt(side, u1, v1, off), self.wpt(side, u0, v1, off)))

    def dtri(self, key, side, pts, off=0.02):
        self.poly(key, [self.wpt(side, u, v, off) for (u, v) in pts])

    def ddisc(self, key, side, u, v, r, n=8, off=0.024, rv=None, rot=0.0):
        rv = r if rv is None else rv
        pts = []
        for i in range(n):
            a = rot + 2.0 * math.pi * i / n
            pts.append(self.wpt(side, u + r * math.cos(a), v + rv * math.sin(a), off))
        self.poly(key, pts)

    def tquad(self, key, x0, x1, y0, y1, z):
        self.quad(key, (x0, y0, z), (x1, y0, z), (x1, y1, z), (x0, y1, z))

    # ---- stats / build --------------------------------------------------- #
    def stats(self):
        return {"verts": sum(len(a) for a in self.v.values()),
                "faces": sum(len(a) for a in self.f.values()),
                "keys": len(self.keys), "mn": list(self.mn), "mx": list(self.mx)}

    def build(self):
        # recentre bbox in X/Y so the GLB origin is the bbox centre (check_taxi requires |cx|,|cy| <= 0.45)
        st = self.stats()
        dx = -(st["mn"][0] + st["mx"][0]) / 2.0
        dy = -(st["mn"][1] + st["mx"][1]) / 2.0
        if abs(dx) > 1e-9 or abs(dy) > 1e-9:
            for key in self.keys:
                self.v[key] = [(x + dx, y + dy, z) for (x, y, z) in self.v[key]]
            for i in (0, 3):
                pass
            self.mn[0] += dx
            self.mx[0] += dx
            self.mn[1] += dy
            self.mx[1] += dy
            print("KIT recentre %s dx=%.3f dy=%.3f" % (self.name, dx, dy))
        objs = []
        for key in self.keys:
            if not self.f[key]:
                continue
            o = taxi.mesh_obj(self.name + "_" + key, self.v[key], self.f[key], self.mats[key])
            if o.data.validate(verbose=False):
                print("WARN kit validate fixed faces on", self.name, key)
            objs.append(o)
        if not objs:
            raise RuntimeError("kit " + self.name + " has no geometry")
        obj = taxi.join(self.name, objs)
        obj.name = self.name
        obj.data.name = self.name
        st = self.stats()
        print("KIT %s faces=%d quads=%d tris=%d mats=%d bbox=(%.3f,%.3f,%.3f)..(%.3f,%.3f,%.3f)" % (
            self.name, st["faces"], sum(1 for a in self.f.values() for p in a if len(p) == 4),
            sum(1 for a in self.f.values() for p in a if len(p) == 3), st["keys"],
            st["mn"][0], st["mn"][1], st["mn"][2], st["mx"][0], st["mx"][1], st["mx"][2]))
        return obj


# --------------------------------------------------------------------------- #
#  shared material sets and module helpers
# --------------------------------------------------------------------------- #
def base_mats(K, wall, trim, accent, roof, stone=0x9A9184, wood=None, metal=None,
              copper=None, plaster=None, brick=None, glass=0x1E3A5F, lit=0xFFD98A,
              shop=0x18283A, dark=0x33383D):
    K.defm("wall", wall, rough=0.86)
    K.defm("trim", trim, rough=0.8)
    K.defm("accent", accent, rough=0.68)
    K.defm("roof", roof, rough=0.78)
    K.defm("stone", stone, rough=0.9)
    K.defm("dark", dark, rough=0.65)
    K.defm("glass", glass, rough=0.18)
    K.defm("lit", lit, rough=0.4, emit=0.35)
    K.defm("shop", shop, rough=0.12)
    K.defm("wood", 0x5A3B28 if wood is None else wood, rough=0.82)
    if metal is not None:
        K.defm("metal", metal, rough=0.45, metal=0.45)
    if copper is not None:
        K.defm("copper", copper, rough=0.55, metal=0.25)
    if plaster is not None:
        K.defm("plaster", plaster, rough=0.88)
    if brick is not None:
        K.defm("brick", brick, rough=0.9)


def sides_of(s):
    s = s or "FBLR"
    return [c for c in "FBLR" if c in s]


def hband(K, key, v, h, off, ext=0.06, sides="FBLR", top=0.0, bottom=0.0):
    """Outward decal band wrapping the facade; optional protruding top/bottom lip."""
    z0, z1 = v, v + h
    for s in sides_of(sides):
        lim = (K.hw if s in "FB" else K.hd) + ext
        K.dquad(key, s, -lim, lim, z0, z1, off)
        if top > 0:
            o1 = off + top
            lim2 = lim + top
            if s == "F":
                y = -K.hd
                K.quad(key, (-lim2, y - o1, z1), (lim2, y - o1, z1), (lim2, y - off, z1), (-lim2, y - off, z1), (0, 0, 1))
            elif s == "B":
                y = K.hd
                K.quad(key, (-lim2, y + o1, z1), (lim2, y + o1, z1), (lim2, y + off, z1), (-lim2, y + off, z1), (0, 0, 1))
            elif s == "R":
                x = K.hw
                K.quad(key, (x + o1, -lim2, z1), (x + o1, lim2, z1), (x + off, lim2, z1), (x + off, -lim2, z1), (0, 0, 1))
            else:
                x = -K.hw
                K.quad(key, (x - o1, -lim2, z1), (x - o1, lim2, z1), (x - off, lim2, z1), (x - off, -lim2, z1), (0, 0, 1))
        if bottom > 0:
            o1 = off + bottom
            lim2 = lim + bottom
            if s == "F":
                y = -K.hd
                K.quad(key, (-lim2, y - o1, z0), (lim2, y - o1, z0), (lim2, y - off, z0), (-lim2, y - off, z0), (0, 0, -1))
            elif s == "B":
                y = K.hd
                K.quad(key, (-lim2, y + o1, z0), (lim2, y + o1, z0), (lim2, y + off, z0), (-lim2, y + off, z0), (0, 0, -1))
            elif s == "R":
                x = K.hw
                K.quad(key, (x + o1, -lim2, z0), (x + o1, lim2, z0), (x + off, lim2, z0), (x + off, -lim2, z0), (0, 0, -1))
            else:
                x = -K.hw
                K.quad(key, (x - o1, -lim2, z0), (x - o1, lim2, z0), (x - off, lim2, z0), (x - off, -lim2, z0), (0, 0, -1))


def win(K, side, u, v, ww, wh, rng, lit_p=0.16, frame=0.14, mul=True, sill=0.0,
        shutters=None, lit=None, off=0.0, trim_key="trim", glass_key="glass",
        lit_key="lit", dark_key="dark", accent_key="accent", detail=None):
    """Decal window: trim surround + glass (or lit) + front-only mullion/sill."""
    if detail is None:
        detail = side == "F"
    sw = (ww / 2.0) + frame
    if frame > 0:
        K.dquad(trim_key, side, u - sw, u + sw, v - frame, v + wh + frame, off + 0.022)
        goff = off + 0.040
    else:
        goff = off + 0.022
    is_lit = (rng.random() < lit_p) if lit is None else bool(lit)
    K.dquad(lit_key if is_lit else glass_key, side, u - ww / 2.0, u + ww / 2.0, v, v + wh, goff)
    if shutters:
        skey = accent_key if shutters is True else shutters
        shw = 0.36
        gap = 0.02
        if frame > 0:
            uo = ww / 2.0 + frame + gap
        else:
            uo = ww / 2.0 + gap
        K.dquad(skey, side, u - uo - shw, u - uo, v, v + wh, off + 0.030)
        K.dquad(skey, side, u + uo, u + uo + shw, v, v + wh, off + 0.030)
        if detail:
            K.dquad(dark_key, side, u - uo - shw * 0.86, u - uo - shw * 0.74, v + wh * 0.1, v + wh * 0.9, off + 0.036)
            K.dquad(dark_key, side, u + uo + shw * 0.74, u + uo + shw * 0.86, v + wh * 0.1, v + wh * 0.9, off + 0.036)
    if detail and mul:
        mw = 0.075
        if ww >= 0.95:
            K.dquad(dark_key, side, u - mw / 2.0, u + mw / 2.0, v, v + wh, goff + 0.012)
        if ww >= 1.32:
            th = 0.065
            tv = v + wh * 0.62
            K.dquad(dark_key, side, u - ww / 2.0, u + ww / 2.0, tv - th / 2.0, tv + th / 2.0, goff + 0.012)
    if detail and sill > 0:
        K.dquad(trim_key, side, u - sw - 0.08, u + sw + 0.08, v - sill, v - 0.04, off + 0.062)


def window_row(K, side, us, v, ww, wh, rng, **kw):
    for u in us:
        win(K, side, u, v, ww, wh, rng, **kw)


def door(K, side, u, v0, w, h, wood="wood", trim="trim", frame=0.14, off=0.0,
         glass=True, lit=False):
    sw = w / 2.0 + frame
    K.dquad(trim, side, u - sw, u + sw, v0, v0 + h + frame, off + 0.022)
    K.dquad(wood, side, u - w / 2.0, u + w / 2.0, v0, v0 + h, off + 0.040)
    if wood != "wood" and "wood" not in K.mats:
        # callers must define the key; nothing to do here
        pass
    if glass and h >= 2.0:
        K.dquad("lit" if lit else "glass", side, u - w / 2.0 + 0.14, u + w / 2.0 - 0.14,
                v0 + h * 0.42, v0 + h - 0.12, off + 0.052)
    # small handle
    K.dquad("dark", side, u + w * 0.28, u + w * 0.34, v0 + h * 0.30, v0 + h * 0.44, off + 0.058)


def shopfront(K, s, u0, u1, v0, v1, rng, sign="accent", n=3, lit_p=0.55, door_at=0,
             awn=None, off=0.0, dark_dado=True):
    """Glazed ground-floor shop: dark surround, sign board, panes with mullions."""
    K.dquad("dark", s, u0, u1, v0, v1, off + 0.024)
    K.dquad(sign, s, u0 + 0.05, u1 - 0.05, v1 - 0.44, v1 - 0.08, off + 0.036)
    # sign lettering blocks
    tw = (u1 - u0) / (2.0 * n)
    for i in range(n):
        uc = u0 + (i + 0.5) * (u1 - u0) / n
        K.dquad("trim", s, uc - tw * 0.30, uc + tw * 0.30, v1 - 0.31, v1 - 0.21, off + 0.044)
    inner0, inner1 = u0 + 0.14, u1 - 0.14
    pw = (inner1 - inner0) / n
    gv0 = v0 + (0.62 if dark_dado else 0.08)
    gv1 = v1 - 0.54
    for i in range(n):
        a = inner0 + i * pw + 0.05
        b = inner0 + (i + 1) * pw - 0.05
        is_door = (i == (door_at % n))
        top = gv1
        bot = v0 + 0.06 if is_door else gv0
        if is_door:
            K.dquad("wood", s, a, b, bot, top, off + 0.040)
            K.dquad("lit" if rng.random() < 0.4 else "glass", s, a + 0.12, b - 0.12, bot + 0.25, top - 0.12, off + 0.050)
            K.dquad("dark", s, b - 0.22, b - 0.14, (bot + top) * 0.46, (bot + top) * 0.54, off + 0.058)
        else:
            K.dquad("lit" if rng.random() < lit_p else "shop", s, a, b, bot, top, off + 0.040)
            if b - a > 0.9:
                um = (a + b) / 2.0
                K.dquad("dark", s, um - 0.035, um + 0.035, bot, top, off + 0.050)
            if top - bot > 1.4:
                vm = bot + (top - bot) * 0.68
                K.dquad("dark", s, a, b, vm - 0.03, vm + 0.03, off + 0.050)
    if dark_dado:
        for i in range(n):
            a = inner0 + i * pw + 0.05
            b = inner0 + (i + 1) * pw - 0.05
            if i != (door_at % n):
                K.dquad("stone", s, a, b, v0 + 0.06, gv0 - 0.04, off + 0.034)
    if awn:
        awning(K, u0 - 0.05, u1 + 0.05, v1 + 0.02, awn[0], awn[1], awn[2], awn[3], awn[4], n=awn[5] if len(awn) > 5 else 6)


def awning(K, x0, x1, zf, depth, rise, thick, key, stripe=None, n=6):
    """Sloped awning slab on the FRONT (-Y) wall.  zf = attach height on wall."""
    ya = -K.hd - 0.01
    yf = -K.hd - depth
    zt_att, zt_front = zf, zf - rise
    zb_att, zb_front = zt_att - thick, zt_front - thick
    f0t, f1t = (x0, yf, zt_front), (x1, yf, zt_front)
    b0t, b1t = (x0, ya, zt_att), (x1, ya, zt_att)
    f0b, f1b = (x0, yf, zb_front), (x1, yf, zb_front)
    b0b, b1b = (x0, ya, zb_att), (x1, ya, zb_att)
    K.quad(key, f0t, f1t, b1t, b0t, (0, -rise, depth))                 # top
    K.quad(key, f0b, b0b, b1b, f1b, (0, rise, -depth))                # underside
    K.quad(key, f0b, f1b, f1t, f0t, (0, -1, 0))                       # front lip
    K.quad(key, b0b, b0t, f0t, f0b, (-1, 0, 0))                       # left side
    K.quad(key, b1b, f1b, f1t, b1t, (1, 0, 0))                        # right side
    if stripe:
        ln = math.hypot(rise, depth)
        oy, oz = -rise / ln * 0.022, depth / ln * 0.022
        dx = (x1 - x0) / n
        for i in range(0, n, 2):
            xa, xb = x0 + dx * i, x0 + dx * (i + 1)
            a = (xa, yf + oy, zt_front + oz)
            b = (xb, yf + oy, zt_front + oz)
            c = (xb, ya + oy, zt_att + oz)
            d = (xa, ya + oy, zt_att + oz)
            K.quad(stripe, a, b, c, d, (0, -rise, depth))


def railing(K, key, x0, x1, y0, y1, z0, z1, top=True):
    K.quad(key, (x0, y0, z0), (x1, y0, z0), (x1, y0, z1), (x0, y0, z1))
    K.quad(key, (x1, y0, z0), (x1, y1, z0), (x1, y1, z1), (x1, y0, z1))
    K.quad(key, (x1, y1, z0), (x0, y1, z0), (x0, y1, z1), (x1, y1, z1))
    K.quad(key, (x0, y1, z0), (x0, y0, z0), (x0, y0, z1), (x0, y1, z1))
    if top:
        K.quad(key, (x0, y0, z1), (x1, y0, z1), (x1, y1, z1), (x0, y1, z1))


def chimney(K, key, cx, cy, z0, z1, sx=0.55, sy=0.55, cap="stone", cap_h=0.14):
    K.boxb(key, cx - sx / 2, cx + sx / 2, cy - sy / 2, cy + sy / 2, z0, z1)
    K.boxb(cap, cx - sx / 2 - 0.08, cx + sx / 2 + 0.08, cy - sy / 2 - 0.08, cy + sy / 2 + 0.08,
           z1, z1 + cap_h, bottom=True)


def dormer(K, cx, z_lo, z_hi, face_y=None, depth=0.9, key="roof", front="wall", glass="glass",
           lit="lit", trim="trim", w=1.05, face=0.12, roof_ext=0.12, cap="trim", lit_p=0.0):
    """Cheap projecting gable dormer on a front roof slope.

    Built from front + two cheeks (3 quads), trim/glass decals and a small gable
    cap (top slopes + soffits + front fascia) = 11 quads total.  The dormer box
    extends +Y (into the roof) by depth; face_y is its front plane (world Y).
    """
    if face_y is None:
        face_y = -K.hd + face
    y0, y1 = face_y, face_y + depth
    v0, v1 = z_lo + (z_hi - z_lo) * 0.16, z_hi
    xa, xb = cx - w / 2, cx + w / 2
    K.quad(front, (xa, y0, v0 - 0.10), (xb, y0, v0 - 0.10), (xb, y0, v1), (xa, y0, v1), (0, -1, 0))
    K.quad(front, (xa, y0, v0 - 0.10), (xa, y1, v0 - 0.10), (xa, y1, v1), (xa, y0, v1), (-1, 0, 0))
    K.quad(front, (xb, y0, v0 - 0.10), (xb, y0, v1), (xb, y1, v1), (xb, y1, v0 - 0.10), (1, 0, 0))
    u0, u1 = xa + 0.10, xb - 0.10
    zt0, zt1 = v0, v1 - 0.10
    K.quad(trim, (u0 - 0.06, y0 - 0.024, zt0 - 0.06), (u1 + 0.06, y0 - 0.024, zt0 - 0.06),
           (u1 + 0.06, y0 - 0.024, zt1 + 0.06), (u0 - 0.06, y0 - 0.024, zt1 + 0.06), (0, -1, 0))
    gk = lit if (lit_p > 0 and random.random() < lit_p) else glass
    K.quad(gk, (u0, y0 - 0.042, zt0), (u1, y0 - 0.042, zt0),
           (u1, y0 - 0.042, zt1), (u0, y0 - 0.042, zt1), (0, -1, 0))
    # gable cap: two slopes + soffits + front fascia
    xs, xe = xa - roof_ext, xb + roof_ext
    yr0, yr1 = y0 - 0.14, y0 + 0.72
    zr, th, xm = v1 + 0.34, 0.07, cx
    K.quad(key, (xs, yr0, v1), (xm, yr0, zr), (xm, yr1, zr), (xs, yr1, v1), (-1, 0, 1))
    K.quad(key, (xe, yr0, v1), (xe, yr1, v1), (xm, yr1, zr), (xm, yr0, zr), (1, 0, 1))
    K.quad(key, (xs, yr0, v1 - th), (xs, yr1, v1 - th), (xm, yr1, zr - th), (xm, yr0, zr - th), (1, 0, -1))
    K.quad(key, (xe, yr0, v1 - th), (xm, yr0, zr - th), (xm, yr1, zr - th), (xe, yr1, v1 - th), (-1, 0, -1))
    K.quad(key, (xs, yr0, v1), (xm, yr0, zr), (xm, yr0, zr - th), (xs, yr0, v1 - th), (0, -1, 0))
    K.quad(key, (xm, yr0, zr), (xe, yr0, v1), (xe, yr0, v1 - th), (xm, yr0, zr - th), (0, -1, 0))


# --------------------------------------------------------------------------- #
#  sub-volume / cylinder facade helpers
# --------------------------------------------------------------------------- #
def yquad(K, key, x0, x1, y, z0, z1, front=True, off=0.02):
    yy = y - off if front else y + off
    K.poly(key, [(x0, yy, z0), (x1, yy, z0), (x1, yy, z1), (x0, yy, z1)], (0, -1 if front else 1, 0))


def xquad(K, key, x, y0, y1, z0, z1, right=True, off=0.02):
    xx = x + off if right else x - off
    K.poly(key, [(xx, y0, z0), (xx, y1, z0), (xx, y1, z1), (xx, y0, z1)], (1 if right else -1, 0, 0))


def ydisc(K, key, cx, y, cz, r, n=8, front=True, off=0.02, rz=None, rot=0.0):
    rz = r if rz is None else rz
    yy = y - off if front else y + off
    pts = [(cx + r * math.cos(rot + 2 * math.pi * i / n), yy,
            cz + rz * math.sin(rot + 2 * math.pi * i / n)) for i in range(n)]
    K.poly(key, pts, (0, -1 if front else 1, 0))


def cylwin(K, key, cx, cy, r, ang, z0, z1, w, off=0.03):
    """Flat window decal tangent to a vertical cylinder at angle ang (radians)."""
    nx, ny = math.cos(ang), math.sin(ang)
    tx, ty = -ny, nx
    px, py = cx + nx * (r + off), cy + ny * (r + off)
    h = w / 2.0
    K.poly(key, [(px - tx * h, py - ty * h, z0), (px + tx * h, py + ty * h, z0),
                 (px + tx * h, py + ty * h, z1), (px - tx * h, py - ty * h, z1)], (nx, ny, 0))


def wwin(K, y, x0, x1, z0, z1, rng, front=True, lit_p=0.15, frame=0.13, lit=None,
         trim_key="trim", glass_key="glass", lit_key="lit", handle=True, sill=0.0):
    """2-3 quad window on a sub-volume front/back plane (world Y = y)."""
    if frame > 0:
        yquad(K, trim_key, x0 - frame, x1 + frame, y, z0 - frame, z1 + frame, front, 0.022)
    is_lit = (rng.random() < lit_p) if lit is None else lit
    yquad(K, lit_key if is_lit else glass_key, x0, x1, y, z0, z1, front, 0.040)
    if handle and frame <= 0:
        xm = (x0 + x1) / 2.0
        yquad(K, "dark", xm - 0.035, xm + 0.035, y, z0, z1, front, 0.052)
    if sill > 0:
        yquad(K, trim_key, x0 - frame - 0.06, x1 + frame + 0.06, y, z0 - sill, z0 - 0.04, front, 0.062)


def xwin(K, x, y0, y1, z0, z1, rng, right=True, lit_p=0.15, frame=0.13, lit=None,
         trim_key="trim", glass_key="glass", lit_key="lit", sill=0.0):
    """2-3 quad window on a sub-volume side plane (world X = x)."""
    if frame > 0:
        xquad(K, trim_key, x, y0 - frame, y1 + frame, z0 - frame, z1 + frame, right, 0.022)
    is_lit = (rng.random() < lit_p) if lit is None else lit
    xquad(K, lit_key if is_lit else glass_key, x, y0, y1, z0, z1, right, 0.040)
    if sill > 0:
        xquad(K, trim_key, x, y0 - frame - 0.06, y1 + frame + 0.06, z0 - sill, z0 - 0.04, right, 0.062)


def lancet(K, side, u, v, w, h, rng, lit_p=0.12, off=0.0, frame=0.13, trim_key="trim",
           glass_key="glass", lit_key="lit", mullion=True):
    """Gothic lancet window on a kit facade (rect + pointed trim triangle)."""
    K.dquad(trim_key, side, u - w / 2.0 - frame, u + w / 2.0 + frame, v - frame, v + h, off + 0.022)
    is_lit = rng.random() < lit_p
    K.dquad(lit_key if is_lit else glass_key, side, u - w / 2.0, u + w / 2.0, v, v + h, off + 0.040)
    K.dtri(trim_key, side, [(u - w / 2.0 - frame, v + h), (u + w / 2.0 + frame, v + h),
                            (u, v + h + 0.55 + frame)], off + 0.026)
    K.dtri(lit_key if is_lit else glass_key, side, [(u - w / 2.0, v + h), (u + w / 2.0, v + h),
                                                     (u, v + h + 0.42)], off + 0.046)
    if mullion:
        K.dquad("dark", side, u - 0.03, u + 0.03, v, v + h + 0.30, off + 0.054)


def rosette(K, side, u, v, r, off=0.0, n=8, outer="trim", inner="accent", core="trim"):
    K.ddisc(outer, side, u, v, r, n=n, off=off + 0.024)
    K.ddisc(inner, side, u, v, r * 0.74, n=n, off=off + 0.036)
    K.ddisc(core, side, u, v, r * 0.30, n=6, off=off + 0.048)


def clockface(K, side, u, v, r, off=0.0, n=8):
    K.ddisc("trim", side, u, v, r, n=n, off=off + 0.026)
    K.ddisc("dark", side, u, v, r * 0.84, n=n, off=off + 0.038)
    K.dquad("accent", side, u - 0.045, u + 0.045, v, v + r * 0.60, off + 0.048)
    K.dquad("accent", side, u - 0.04, u + r * 0.46, v + 0.08, v + 0.17, off + 0.048)


# --------------------------------------------------------------------------- #
#  facade decoration helpers (timber beams etc.)
# --------------------------------------------------------------------------- #
_SIDE_OUT = {"F": (0, -1, 0), "B": (0, 1, 0), "R": (1, 0, 0), "L": (-1, 0, 0)}


def vbeam(K, key, side, u, w, z0, z1, off=0.032):
    K.dquad(key, side, u - w / 2.0, u + w / 2.0, z0, z1, off)


def ribbon(K, side, u0, u1, v0, v1, n, rng, lit_p=0.16, frame=0.11, off=0.0,
           trim_key="trim", glass_key="glass", lit_key="lit", pane_gap=0.11):
    """Horizontal ribbon window: trim surround + n panes (gaps read as mullions)."""
    if frame > 0:
        K.dquad(trim_key, side, u0 - frame, u1 + frame, v0 - frame, v1 + frame, off + 0.022)
        goff = off + 0.040
    else:
        goff = off + 0.022
    w = (u1 - u0 - pane_gap * (n - 1)) / n
    for i in range(n):
        a = u0 + i * (w + pane_gap)
        b = a + w
        K.dquad(lit_key if rng.random() < lit_p else glass_key, side, a, b, v0, v1, goff)


def diag(K, key, side, u0, v0, u1, v1, w, off=0.032):
    du, dv = u1 - u0, v1 - v0
    ln = math.hypot(du, dv) or 1.0
    pu, pv = -dv / ln * w / 2.0, du / ln * w / 2.0
    pts = [K.wpt(side, u0 + pu, v0 + pv, off), K.wpt(side, u0 - pu, v0 - pv, off),
           K.wpt(side, u1 - pu, v1 - pv, off), K.wpt(side, u1 + pu, v1 + pv, off)]
    K.poly(key, pts, _SIDE_OUT[side])


# --------------------------------------------------------------------------- #
#  small urban archetypes a-h (roughly 8 x 8 m footprints)
# --------------------------------------------------------------------------- #
def building_a():
    """Altbau, 4 storeys, mansard roof with dormers and chimneys (8.4 x 8.4)."""
    K = Kit("building_a", 8.4, 8.4)
    rng = random.Random(101)
    base_mats(K, wall=0xD9BE93, trim=0xF1E9DA, accent=0x7A4A32, roof=0x9A4A34, stone=0x9A9184)
    hw, hd, body = K.hw, K.hd, 13.35
    # plinth + wall
    K.boxb("stone", -hw - 0.05, hw + 0.05, -hd - 0.05, hd + 0.05, 0.0, 0.86, top=False)
    K.boxb("wall", -hw, hw, -hd, hd, 0.86, body)
    # ground floor shop + side/back windows
    shopfront(K, "F", -3.30, 3.30, 0.98, 3.96, rng, sign="accent", n=4, door_at=3, lit_p=0.55,
              awn=(1.0, 0.38, 0.07, "trim", "accent", 6))
    for s in "RL":
        win(K, s, -1.85, 1.78, 1.02, 1.72, rng, detail=False, lit_p=0.25)
        win(K, s, 1.85, 1.78, 1.02, 1.72, rng, detail=False, lit_p=0.25)
    for u in (-2.35, 0.0, 2.35):
        win(K, "B", u, 1.82, 0.92, 1.60, rng, detail=False, lit_p=0.2)
    # string courses
    hband(K, "stone", 4.14, 0.15, 0.024, ext=0.055, top=0.055)
    hband(K, "trim", 7.28, 0.11, 0.024, ext=0.065)
    hband(K, "trim", 10.42, 0.11, 0.024, ext=0.065)
    # upper windows: 3 floors x 3 bays on the front
    wins_v = (4.72, 7.86, 11.00)
    for fi, v in enumerate(wins_v):
        for bi, u in enumerate((-2.75, 0.0, 2.75)):
            sh = True if fi == 0 else None
            win(K, "F", u, v, 1.08, 1.81, rng, lit_p=0.2, frame=0.15, sill=0.10, shutters=sh)
        # sides / back (cheap 2-quad windows)
        for s in "RL":
            for u in (-2.45, 0.0, 2.45):
                win(K, s, u, v + 0.05, 0.95, 1.68, rng, detail=False, frame=0.13, lit_p=0.18)
        for u in (-2.35, 0.0, 2.35):
            win(K, "B", u, v + 0.05, 0.92, 1.66, rng, detail=False, frame=0.13, lit_p=0.18)
    # cornice + mansard + upper hip roof
    hband(K, "trim", 13.00, 0.36, 0.042, ext=0.10, top=0.12, bottom=0.06)
    K.frustum("roof", -hw, hw, -hd, hd, body, -hw + 0.72, hw - 0.72, -hd + 0.72, hd - 0.72,
              15.90, top=False)
    K.hip_roof("roof", -hw + 0.72, hw - 0.72, -hd + 0.72, hd - 0.72, 15.90, 17.05,
               along="x", inset=0.9, thick=0.13)
    # dormers on the mansard front
    for cx in (-2.20, 0.0, 2.20):
        dormer(K, cx, 14.20, 15.58, depth=0.86, w=1.02, roof_ext=0.10, key="roof", cap="trim")
    # chimneys
    chimney(K, "stone", -2.0, 2.1, 16.15, 17.82, 0.55, 0.55)
    chimney(K, "stone", 1.8, 1.9, 16.15, 17.82, 0.55, 0.55)
    return K.build()


def building_b():
    """Gruenderzeit corner house, 5 storeys, steep hip roof, balconies (8.8 x 8.6)."""
    K = Kit("building_b", 8.8, 8.6)
    rng = random.Random(202)
    base_mats(K, wall=0xC4886C, trim=0xF4ECDD, accent=0x2F5D62, roof=0x8E3F2E, stone=0x9B948A)
    hw, hd, body = K.hw, K.hd, 16.7
    K.boxb("stone", -hw - 0.05, hw + 0.05, -hd - 0.05, hd + 0.05, 0.0, 0.92, top=False)
    K.boxb("wall", -hw, hw, -hd, hd, 0.92, body)
    # ground floor: shop on front + shop on right side + windows elsewhere
    shopfront(K, "F", -3.45, 3.45, 1.0, 4.02, rng, sign="accent", n=4, door_at=1, lit_p=0.55,
              awn=(0.92, 0.34, 0.07, "trim", "accent", 6))
    shopfront(K, "R", -3.1, 3.1, 1.0, 4.02, rng, sign="accent", n=3, door_at=2, lit_p=0.5)
    for u in (-1.75, 1.75):
        win(K, "L", u, 1.80, 1.0, 1.70, rng, detail=False, lit_p=0.2)
        win(K, "B", u * 1.25, 1.82, 0.96, 1.66, rng, detail=False, lit_p=0.2)
    # string courses + cornice
    hband(K, "stone", 4.16, 0.18, 0.025, ext=0.06, top=0.05)
    for z in (7.30, 10.40, 13.50):
        hband(K, "trim", z, 0.11, 0.025, ext=0.065)
    hband(K, "trim", 16.24, 0.42, 0.045, ext=0.11, top=0.13, bottom=0.07)
    # upper windows
    wins_v = (4.62, 7.68, 10.74, 13.80)
    for fi, v in enumerate(wins_v):
        for u in (-2.85, 0.0, 2.85):
            win(K, "F", u, v, 1.0, 1.82, rng, frame=0.15, sill=0.10, lit_p=0.2)
        for s in "RL":
            for u in (-2.0, 2.0):
                win(K, s, u, v + 0.05, 0.94, 1.66, rng, detail=False, frame=0.13, lit_p=0.18)
        for u in (-2.1, 2.1):
            win(K, "B", u, v + 0.05, 0.92, 1.64, rng, detail=False, frame=0.13, lit_p=0.18)
    # balconies (storeys 2 & 3) at both outer front bays
    for v in (4.44, 7.50):
        for u in (-2.85, 2.85):
            x0, x1 = u - 0.70, u + 0.70
            yf = -hd - 0.62
            K.boxb("trim", x0, x1, yf, -hd, v, v + 0.14, bottom=True)
            railing(K, "dark", x0, x1, yf + 0.02, yf + 0.07, v + 0.14, v + 1.02, top=True)
            # slim handrail highlight
            K.quad("trim", (x0 - 0.02, yf - 0.03, v + 1.0), (x1 + 0.02, yf - 0.03, v + 1.0),
                   (x1 + 0.02, yf + 0.04, v + 1.0), (x0 - 0.02, yf + 0.04, v + 1.0), (0, 0, 1))
            # side handrail caps
            for xa in (x0, x1):
                K.quad("trim", (xa - 0.02, yf - 0.03, v + 1.01), (xa + 0.02, yf - 0.03, v + 1.01),
                       (xa + 0.02, -hd, v + 1.01), (xa - 0.02, -hd, v + 1.01), (0, 0, 1))
    # roof
    K.hip_roof("roof", -hw + 0.02, hw - 0.02, -hd + 0.02, hd - 0.02, body, body + 3.85,
               along="x", inset=1.55, thick=0.14)
    for cx in (-1.85, 0.0, 1.85):
        dormer(K, cx, 17.05, 18.38, depth=0.86, w=0.98, roof_ext=0.10, key="roof")
    chimney(K, "stone", -1.7, 0.25, 19.35, 21.25, 0.55, 0.55)
    chimney(K, "stone", 1.5, 0.25, 19.35, 21.25, 0.55, 0.55)
    return K.build()


def building_c():
    """Half-timbered gabled townhouse, 3 storeys, steep tiled roof (8.6 x 8.2)."""
    K = Kit("building_c", 8.6, 8.2)
    rng = random.Random(303)
    base_mats(K, wall=0xEFE4CC, trim=0xF3EAD8, accent=0x4E7B4A, roof=0xA04A30,
              stone=0x9C9488, wood=0x5B3A26)
    hw, hd, body = K.hw, K.hd, 9.75
    K.boxb("stone", -hw - 0.05, hw + 0.05, -hd - 0.05, hd + 0.05, 0.0, 0.88, top=False)
    K.boxb("wall", -hw, hw, -hd, hd, 0.88, body)
    # ground floor shop
    shopfront(K, "F", -3.22, 3.22, 1.0, 3.3, rng, sign="accent", n=3, door_at=1, lit_p=0.6)
    for s in "RL":
        win(K, s, -1.8, 1.8, 1.0, 1.55, rng, detail=False, lit_p=0.2)
        win(K, s, 1.8, 1.8, 1.0, 1.55, rng, detail=False, lit_p=0.2)
    for u in (-2.3, 0.0, 2.3):
        win(K, "B", u, 1.82, 0.92, 1.5, rng, detail=False, lit_p=0.2)
    # timber frame: horizontal beams wrapping all sides
    for z in (3.42, 6.42, 9.36):
        hband(K, "wood", z, 0.22, 0.032, ext=0.0, sides="FBLR")
    # thin sill rail under the windows, front only
    K.dquad("wood", "F", -hw, hw, 3.66, 3.82, 0.032)
    K.dquad("wood", "F", -hw, hw, 6.66, 6.82, 0.032)
    # front posts
    for u in (-4.06, 4.06):
        vbeam(K, "wood", "F", u, 0.30, 0.88, 9.36, 0.036)
    for u in (-1.28, 1.28):
        vbeam(K, "wood", "F", u, 0.24, 3.64, 9.36, 0.036)
    # front upper windows
    us = (-2.56, 0.0, 2.56)
    for fi, v in enumerate((3.86, 6.86)):
        for u in us:
            win(K, "F", u, v, 0.94, 1.82, rng, frame=0.11, sill=0.06, lit_p=0.18,
                shutters=(True if fi == 1 else None))
            if fi == 0:
                K.dquad("accent", "F", u - 0.58, u + 0.58, v - 0.20, v - 0.05, 0.064)
                K.dquad("trim", "F", u - 0.50, u - 0.36, v - 0.13, v + 0.04, 0.070)
                K.dquad("trim", "F", u + 0.20, u + 0.30, v - 0.13, v + 0.04, 0.070)
    # front outer X-braces
    for v0, v1 in ((3.72, 6.34), (6.72, 9.28)):
        for sgn in (-1, 1):
            a0, a1 = sgn * 3.48, sgn * 4.14
            diag(K, "wood", "F", a0, v0, a1, v1, 0.15, 0.034)
            diag(K, "wood", "F", a0, v1, a1, v0, 0.15, 0.034)
    # side and back timber posts + braces
    for s in "RL":
        lim = hd
        for u in (-lim + 0.14, 0.0, lim - 0.14):
            vbeam(K, "wood", s, u, 0.26, 0.88, 9.36, 0.034)
        for v0, v1 in ((3.72, 6.34), (6.72, 9.28)):
            for sgn in (-1, 1):
                a0, a1 = sgn * 1.55, sgn * 3.35
                diag(K, "wood", s, sgn * 3.45, v0, sgn * 1.65, v1, 0.14, 0.034)
                diag(K, "wood", s, sgn * 1.65, v0, sgn * 3.45, v1, 0.14, 0.034)
        for v in (4.0, 7.0):
            for u in (-1.75, 1.75):
                win(K, s, u, v, 0.88, 1.52, rng, detail=False, frame=0.11, lit_p=0.16)
    for u in (-4.0, 0.0, 4.0):
        vbeam(K, "wood", "B", u, 0.26, 0.88, 9.36, 0.034)
    for v in (3.95, 6.95):
        for u in (-2.0, 2.0):
            win(K, "B", u, v, 0.9, 1.52, rng, detail=False, frame=0.11, lit_p=0.16)
    # front gable triangle, roof and gable decoration
    K.tri("wall", (-hw, -hd - 0.01, body), (hw, -hd - 0.01, body), (0.0, -hd - 0.01, 13.68), (0, -1, 0))
    K.tri("wall", (hw, hd + 0.01, body), (-hw, hd + 0.01, body), (0.0, hd + 0.01, 13.68), (0, 1, 0))
    K.gable_roof("roof", -hw - 0.34, hw + 0.34, -hd - 0.38, hd + 0.38, 9.72, 14.05,
                 along="y", thick=0.16, ends=False)
    # gable window + timber
    K.dquad("trim", "F", -0.66, 0.66, 9.96, 11.12, 0.030)
    is_lit = rng.random() < 0.25
    K.dquad("lit" if is_lit else "glass", "F", -0.49, 0.49, 10.10, 10.98, 0.046)
    K.dquad("dark", "F", -0.04, 0.04, 10.10, 10.98, 0.056)
    K.dquad("dark", "F", -0.49, 0.49, 10.48, 10.56, 0.056)
    K.dquad("wood", "F", -1.72, 1.72, 11.12, 11.34, 0.040)       # collar beam
    vbeam(K, "wood", "F", 0.0, 0.22, 11.34, 13.62, 0.040)        # king post
    diag(K, "wood", "F", -1.58, 9.72, -0.12, 11.12, 0.16, 0.036)
    diag(K, "wood", "F", 1.58, 9.72, 0.12, 11.12, 0.16, 0.036)
    diag(K, "wood", "F", -3.15, 9.60, -1.75, 11.14, 0.15, 0.036)
    diag(K, "wood", "F", 3.15, 9.60, 1.75, 11.14, 0.15, 0.036)
    # back gable decorative king post
    vbeam(K, "wood", "B", 0.0, 0.20, 9.60, 13.30, 0.036)
    # chimney
    chimney(K, "stone", 1.25, 1.2, 12.0, 14.75, 0.55, 0.55)
    return K.build()


def building_d():
    """Cafe / shop house, 4 storeys, striped awning, mansard roof (8.0 x 8.6)."""
    K = Kit("building_d", 8.0, 8.6)
    rng = random.Random(404)
    base_mats(K, wall=0xE3A68E, trim=0xF6EFE0, accent=0x2E6B52, roof=0x6B4A3E,
              stone=0xA39A8D, wood=0x5A3B28)
    hw, hd, body = K.hw, K.hd, 13.5
    K.boxb("stone", -hw - 0.05, hw + 0.05, -hd - 0.05, hd + 0.05, 0.0, 0.90, top=False)
    K.boxb("wall", -hw, hw, -hd, hd, 0.90, body)
    shopfront(K, "F", -3.35, 3.35, 1.02, 4.02, rng, sign="accent", n=4, door_at=2, lit_p=0.6,
              dark_dado=False, awn=(1.0, 0.36, 0.07, "trim", "accent", 7))
    for s in "RL":
        for u in (-1.75, 1.75):
            win(K, s, u, 1.82, 1.0, 1.66, rng, detail=False, lit_p=0.25)
    door(K, "B", 0.0, 0.96, 1.05, 2.15, glass=True)
    for u in (-2.4, 2.4):
        win(K, "B", u, 1.82, 0.96, 1.64, rng, detail=False, lit_p=0.2)
    # floor bands + cornice
    hband(K, "trim", 4.24, 0.16, 0.025, ext=0.06, top=0.045)
    hband(K, "trim", 7.28, 0.10, 0.024, ext=0.06)
    hband(K, "trim", 10.32, 0.10, 0.024, ext=0.06)
    hband(K, "trim", 13.00, 0.44, 0.04, ext=0.10, top=0.11, bottom=0.06)
    # upper windows
    wins_v = (4.62, 7.66, 10.68)
    for fi, v in enumerate(wins_v):
        for bi, u in enumerate((-2.45, 0.0, 2.45)):
            win(K, "F", u, v, 1.02, 1.80, rng, frame=0.14, sill=0.10, lit_p=0.2)
            if fi == 0:
                K.dquad("accent", "F", u - 0.68, u + 0.68, v - 0.27, v - 0.13, 0.068)
                for du in (-0.42, 0.0, 0.42):
                    K.dquad("trim", "F", u + du - 0.07, u + du + 0.07, v - 0.15, v + 0.0, 0.072)
        for s in "RL":
            for u in (-1.65, 1.65):
                win(K, s, u, v + 0.05, 0.92, 1.64, rng, detail=False, frame=0.13, lit_p=0.18)
        for u in (-1.85, 1.85):
            win(K, "B", u, v + 0.05, 0.92, 1.62, rng, detail=False, frame=0.13, lit_p=0.18)
    # two small iron balconies on storey 2 outer bays
    for u in (-2.45, 2.45):
        x0, x1 = u - 0.62, u + 0.62
        yf = -hd - 0.52
        z0 = 7.42
        K.boxb("dark", x0, x1, yf, -hd, z0, z0 + 0.10, bottom=True)
        railing(K, "dark", x0, x1, yf, yf + 0.05, z0 + 0.10, z0 + 0.88, top=False)
        for sgn, xa in ((-1, x0), (1, x1)):
            K.dquad("dark", "F", xa - 0.02, xa + 0.02, z0 + 0.88, z0 + 0.94, 0.60)
        # handrail (front-on beam in X)
        K.quad("trim", (x0 - 0.03, yf - 0.05, z0 + 0.88), (x1 + 0.03, yf - 0.05, z0 + 0.88),
               (x1 + 0.03, yf + 0.03, z0 + 0.88), (x0 - 0.03, yf + 0.03, z0 + 0.88), (0, 0, 1))
        # small vertical bars in front of the rail (3 accent pickets as decals on air)
        for bx in (-0.36, 0.0, 0.36):
            xx = u + bx
            K.quad("trim", (xx - 0.025, yf - 0.035, z0 + 0.12), (xx + 0.025, yf - 0.035, z0 + 0.12),
                   (xx + 0.025, yf - 0.035, z0 + 0.86), (xx - 0.025, yf - 0.035, z0 + 0.86), (0, -1, 0))
    # mansard + top roof
    K.frustum("roof", -hw, hw, -hd, hd, body, -hw + 0.65, hw - 0.65, -hd + 0.72, hd - 0.72,
              16.40, top=False)
    K.hip_roof("roof", -hw + 0.65, hw - 0.65, -hd + 0.72, hd - 0.72, 16.40, 17.25,
               along="x", inset=0.95, thick=0.12)
    for cx in (-1.72, 1.72):
        dormer(K, cx, 14.28, 15.74, depth=0.86, w=1.04, roof_ext=0.10, key="roof")
    chimney(K, "stone", -2.45, 0.8, 15.4, 17.95, 0.55, 0.5)
    chimney(K, "stone", 2.35, 0.8, 15.4, 17.95, 0.55, 0.5)
    return K.build()


def building_e():
    """Bauhaus apartment block, 4 storeys, flat roof, glazed stair tower, stacked balconies (8.6 x 8.2)."""
    K = Kit("building_e", 8.6, 8.2)
    rng = random.Random(505)
    base_mats(K, wall=0xE9E4D8, trim=0xF7F4EC, accent=0xC4552D, roof=0x51575C,
              stone=0x9A958B, glass=0x24405C, lit=0xFFD98A)
    hw, hd, body = K.hw, K.hd, 12.8
    K.boxb("wall", -hw, hw, -hd, hd, 0.0, body, top=False)
    hband(K, "stone", 0.0, 0.62, 0.024, ext=0.055, top=0.05)
    for z in (3.22, 6.36, 9.56):
        hband(K, "trim", z, 0.14, 0.024, ext=0.06, top=0.045)
    hband(K, "trim", 12.52, 0.28, 0.04, ext=0.10, top=0.08, bottom=0.05)
    # ground-floor shop
    shopfront(K, "F", -2.85, 3.45, 0.78, 3.12, rng, sign="accent", n=4, door_at=3, lit_p=0.5)
    # ribbon windows on 3 upper floors (front, sides, back)
    for i in range(3):
        v = 4.35 + i * 3.2
        ribbon(K, "F", -2.90, 3.55, v, v + 1.55, 4, rng, lit_p=0.18, frame=0.08)
        ribbon(K, "B", -2.90, 2.90, v, v + 1.55, 3, rng, lit_p=0.14, frame=0.08)
        for s in "RL":
            ribbon(K, s, -2.85, 2.85, v, v + 1.55, 3, rng, lit_p=0.14, frame=0.08)
    # vertical stair glazing strip (front-left)
    K.dquad("glass", "F", -3.98, -3.40, 0.90, 12.25, 0.072)
    for uu in (-3.79, -3.59):
        K.dquad("dark", "F", uu - 0.035, uu + 0.035, 0.90, 12.25, 0.084)
    for zz in (2.4, 4.4, 6.4, 8.4, 10.4):
        K.dquad("dark", "F", -3.98, -3.40, zz - 0.04, zz + 0.04, 0.084)
    K.dquad("trim", "F", -4.02, -3.36, 0.78, 0.92, 0.090)
    # slim accent pilasters at both facade edges
    K.dquad("accent", "F", -4.26, -4.12, 0.62, 12.45, 0.030)
    K.dquad("accent", "F", 3.96, 4.10, 0.62, 12.45, 0.030)
    # two stacked balconies (front-right)
    for zs in (7.34, 10.54):
        x0, x1 = 1.40, 3.62
        yf = -hd - 0.66
        K.boxb("trim", x0, x1, yf - 0.04, -hd, zs, zs + 0.14, bottom=True)
        p0, p1 = zs + 0.14, zs + 1.08
        K.quad("accent", (x0, yf, p0), (x1, yf, p0), (x1, yf, p1), (x0, yf, p1), (0, -1, 0))
        K.quad("accent", (x0, -hd, p0), (x0, yf, p0), (x0, yf, p1), (x0, -hd, p1), (-1, 0, 0))
        K.quad("accent", (x1, yf, p0), (x1, -hd, p0), (x1, -hd, p1), (x1, yf, p1), (1, 0, 0))
        zt = p1
        K.boxb("trim", x0 - 0.03, x1 + 0.03, yf - 0.05, yf + 0.04, zt, zt + 0.08, bottom=True)
        K.boxb("trim", x0 - 0.03, x0 + 0.04, yf - 0.05, -hd, zt, zt + 0.08, bottom=True)
        K.boxb("trim", x1 - 0.04, x1 + 0.03, yf - 0.05, -hd, zt, zt + 0.08, bottom=True)
    # parapet ring + roof deck
    t, ph = 0.22, 0.52
    K.boxb("trim", -hw, hw, -hd, -hd + t, body, body + ph)
    K.boxb("trim", -hw, hw, hd - t, hd, body, body + ph)
    K.boxb("trim", -hw, -hw + t, -hd + t, hd - t, body, body + ph)
    K.boxb("trim", hw - t, hw, -hd + t, hd - t, body, body + ph)
    K.tquad("roof", -hw + t, hw - t, -hd + t, hd - t, body + 0.02)
    # stair bulkhead + antenna mast
    K.boxb("wall", -1.0, 1.4, 0.5, 2.3, body, 14.70)
    K.boxb("trim", -1.08, 1.48, 0.42, 2.38, 14.70, 14.86, bottom=True)
    yquad(K, "dark", -0.55, 0.95, 0.5, 13.45, 14.25, front=True, off=0.024)
    K.cyl("dark", 1.10, 2.20, 14.86, 15.65, 0.05, n=6)
    return K.build()


def building_f():
    """Plattenbau / prefab apartment block, 6 storeys, loggias and painted gable panels (8.8 x 8.2)."""
    K = Kit("building_f", 8.8, 8.2)
    rng = random.Random(606)
    base_mats(K, wall=0xD3D0C8, trim=0xF2EEE4, accent=0x6FA3A0, roof=0x6E6C68,
              stone=0x9C9890, dark=0x40454A)
    hw, hd, body = K.hw, K.hd, 16.8
    K.boxb("wall", -hw, hw, -hd, hd, 0.0, body, top=False)
    hband(K, "stone", 0.0, 0.70, 0.024, ext=0.055, top=0.045)
    for z in (2.8, 5.6, 8.4, 11.2, 14.0):
        hband(K, "stone", z - 0.065, 0.13, 0.020, ext=0.045)
    shopfront(K, "F", -3.40, 3.40, 0.72, 2.55, rng, sign="accent", n=4, door_at=1, lit_p=0.5)
    # upper floors: 2 plain windows left + loggia right, ribbons on sides/back
    for f in range(1, 6):
        fb = 2.8 * f
        v = fb + 0.95
        for u in (-3.30, -1.95):
            win(K, "F", u, v, 0.95, 1.45, rng, frame=0.12, detail=False, lit_p=0.16)
        x0, x1 = 0.62, 3.93
        K.dquad("dark", "F", x0 + 0.06, x1 - 0.06, fb + 0.30, fb + 2.62, 0.016)
        K.dquad("trim", "F", 1.60, 2.90, fb + 0.26, fb + 2.27, 0.022)
        K.dquad("lit" if rng.random() < 0.4 else "glass", "F", 1.72, 2.78, fb + 0.38, fb + 2.15, 0.034)
        K.dquad("accent", "F", x0, x1, fb + 0.28, fb + 1.22, 0.050)
        K.dquad("dark", "F", x0, x1, fb + 1.20, fb + 1.27, 0.058)
        K.dquad("accent", "F", x0, x1, fb + 2.50, fb + 2.66, 0.050)
        K.dquad("accent", "F", x0, x0 + 0.13, fb + 0.28, fb + 2.66, 0.050)
        K.dquad("accent", "F", x1 - 0.13, x1, fb + 0.28, fb + 2.66, 0.050)
        for s in "RL":
            ribbon(K, s, -2.75, 2.75, v, v + 1.40, 3, rng, lit_p=0.14, frame=0.08)
        ribbon(K, "B", -2.80, 2.80, v, v + 1.40, 3, rng, lit_p=0.14, frame=0.08)
    # ground floor side/back ribbons
    for s in "RL":
        ribbon(K, s, -2.30, 2.30, 0.95, 2.05, 2, rng, lit_p=0.14, frame=0.08)
    ribbon(K, "B", -2.30, 2.30, 0.95, 2.05, 2, rng, lit_p=0.14, frame=0.08)
    # painted accent panels on both gable ends
    for s in "RL":
        for u0, u1 in ((-3.60, -3.16), (3.16, 3.60)):
            K.dquad("accent", s, u0, u1, 0.72, 16.70, 0.030)
    # parapet + roof deck + lift room + vents
    t, ph = 0.22, 0.50
    K.boxb("trim", -hw, hw, -hd, -hd + t, body, body + ph)
    K.boxb("trim", -hw, hw, hd - t, hd, body, body + ph)
    K.boxb("trim", -hw, -hw + t, -hd + t, hd - t, body, body + ph)
    K.boxb("trim", hw - t, hw, -hd + t, hd - t, body, body + ph)
    K.tquad("roof", -hw + t, hw - t, -hd + t, hd - t, body + 0.02)
    K.boxb("wall", -1.2, 1.0, 0.8, 2.8, body + ph, 19.10)
    K.boxb("trim", -1.28, 1.08, 0.72, 2.88, 19.10, 19.28, bottom=True)
    yquad(K, "dark", -0.80, 0.60, 0.8, 18.00, 18.80, front=True, off=0.024)
    for xa, xb in ((-2.8, -2.1), (2.1, 2.8)):
        K.boxb("trim", xa, xb, 0.2, 0.9, body + ph, body + ph + 0.48)
    return K.build()


def building_g():
    """Neoclassical bank, 4 storeys, columned portico with pediment, copper roof (8.8 x 8.4)."""
    K = Kit("building_g", 8.8, 8.4)
    rng = random.Random(707)
    base_mats(K, wall=0xD7CBB3, trim=0xF1EADB, accent=0x2F4F46, roof=0x5E8B7C,
              stone=0x8E8878, wood=0x4A3223)
    hw, hd, body = K.hw, K.hd, 12.4
    K.boxb("wall", -hw, hw, -hd, hd, 0.0, body, top=False)
    K.boxb("stone", -hw - 0.06, hw + 0.06, -hd - 0.06, hd + 0.06, 0.0, 1.15, top=True)
    # entrance landing + two steps
    K.boxb("stone", -1.50, 1.50, -hd - 0.95, -hd - 0.06, 0.0, 1.15)
    K.boxb("stone", -1.75, 1.75, -hd - 1.25, -hd - 0.95, 0.38, 0.78)
    K.boxb("stone", -1.90, 1.90, -hd - 1.55, -hd - 0.95, 0.0, 0.38)
    # four columns with bases and capitals
    for cx in (-3.05, -1.02, 1.02, 3.05):
        K.boxb("trim", cx - 0.44, cx + 0.44, -5.64, -4.76, 1.15, 1.55)
        K.cyl("trim", cx, -5.20, 1.55, 10.85, 0.34, n=8, top=False)
        K.boxb("trim", cx - 0.46, cx + 0.46, -5.66, -4.74, 10.85, 11.20)
    K.boxb("trim", -4.65, 4.65, -5.56, -4.02, 11.20, 12.40, bottom=True)
    # pediment (gable facing the street) with wreath
    K.gable_roof("trim", -4.62, 4.62, -5.62, -4.75, 12.40, 14.55, along="y", thick=0.16, ends=True)
    ydisc(K, "accent", 0.0, -5.62, 13.12, 0.52, n=10, off=0.026)
    ydisc(K, "trim", 0.0, -5.62, 13.12, 0.34, n=10, off=0.038)
    ydisc(K, "accent", 0.0, -5.62, 13.12, 0.13, n=6, off=0.050)
    # copper hip roof
    K.hip_roof("roof", -hw + 0.02, hw - 0.02, -hd + 0.02, hd - 0.02, 12.38, 14.30,
               along="x", inset=1.5, thick=0.10)
    # rustication joints (thin stone bands, kept behind openings)
    for z in (2.0, 2.75, 3.5):
        hband(K, "stone", z, 0.10, 0.012, ext=0.05, sides="FBLR")
    # entrance door + transom
    door(K, "F", 0.0, 1.15, 1.75, 3.0, wood="wood", trim="trim", frame=0.18, glass=True)
    K.dquad("accent", "F", -0.70, 0.70, 4.24, 4.44, 0.044)
    # ground-floor tall windows
    for u in (-2.05, 2.05):
        win(K, "F", u, 2.0, 1.02, 2.45, rng, frame=0.15, sill=0.12, lit_p=0.08)
        K.dquad("dark", "F", u - 0.51, u + 0.51, 3.16, 3.24, 0.062)
        K.dquad("trim", "F", u - 0.72, u + 0.72, 4.60, 4.78, 0.066)
    # piano nobile
    for u in (-2.75, 0.0, 2.75):
        win(K, "F", u, 5.30, 1.10, 2.60, rng, frame=0.16, sill=0.12, lit_p=0.10)
        K.dquad("dark", "F", u - 0.55, u + 0.55, 6.96, 7.04, 0.062)
        K.dquad("trim", "F", u - 0.78, u + 0.78, 8.12, 8.32, 0.068)
    # second upper floor
    for u in (-2.75, 0.0, 2.75):
        win(K, "F", u, 8.90, 1.04, 1.80, rng, frame=0.15, sill=0.10, lit_p=0.10,
            shutters=True)
    # sides and back
    for s in "RL":
        for v, h in ((2.2, 2.2), (5.4, 2.3), (8.9, 1.8)):
            for u in (-2.0, 2.0):
                win(K, s, u, v, 1.0, h, rng, detail=False, frame=0.14, lit_p=0.08)
    for v, h in ((5.4, 2.3), (8.9, 1.8)):
        for u in (-2.3, 2.3):
            win(K, "B", u, v, 1.0, h, rng, detail=False, frame=0.14, lit_p=0.08)
    door(K, "B", 0.0, 0.25, 1.25, 2.45, wood="wood", trim="trim", frame=0.15, glass=False)
    chimney(K, "stone", 1.6, 1.4, 13.6, 14.95, 0.60, 0.55)
    return K.build()


def building_h():
    """Modern glass office tower, 7 storeys, corner piers, orange fin and canopy (8.6 x 8.6)."""
    K = Kit("building_h", 8.6, 8.6)
    rng = random.Random(808)
    base_mats(K, wall=0x8E99A3, trim=0xE8EAEC, accent=0xE07A2F, roof=0x4C5054,
              stone=0x7C838A, glass=0x2A4A66, lit=0xFFD98A)
    hw, hd, body = K.hw, K.hd, 24.5
    K.boxb("glass", -hw, hw, -hd, hd, 0.30, body, top=False)
    hband(K, "stone", 0.0, 0.34, 0.024, ext=0.055, top=0.045)
    # spandrel bands (6 intermediate floor lines)
    for f in range(1, 7):
        zc = f * 3.5
        hband(K, "trim", zc - 0.02, 0.92, 0.024, ext=0.035, top=0.04, sides="FBLR")
    # mullions
    for s in "FBLR":
        for u in (-2.60, 0.0, 2.60):
            K.dquad("dark", s, u - 0.075, u + 0.075, 0.34, body, 0.058)
    # corner piers
    for sx in (-1, 1):
        for sy in (-1, 1):
            x0, x1 = (hw - 0.72, hw + 0.06) if sx > 0 else (-hw - 0.06, -hw + 0.72)
            y0, y1 = (hd - 0.72, hd + 0.06) if sy > 0 else (-hd - 0.06, -hd + 0.72)
            K.boxb("wall", x0, x1, y0, y1, 0.0, body, top=False)
    # scattered lit cells (~13 %)
    bays = ((-3.52, -2.68), (-2.52, -0.08), (0.08, 2.52), (2.68, 3.52))
    for s in "FBLR":
        for f in range(7):
            z0, z1 = f * 3.5 + 0.92, (f + 1) * 3.5 - 0.04
            for u0, u1 in bays:
                if rng.random() < 0.13:
                    K.dquad("lit", s, u0, u1, z0, z1, 0.016)
    # lobby glazing + entrance canopy
    K.dquad("lit", "F", -1.90, -0.20, 0.45, 3.10, 0.020)
    K.dquad("lit", "F", 0.20, 1.90, 0.45, 3.10, 0.020)
    K.dquad("dark", "F", -0.04, 0.04, 0.40, 3.10, 0.030)
    K.boxb("trim", -2.30, 2.50, -hd - 1.15, -hd + 0.02, 3.08, 3.26, bottom=True)
    K.boxb("accent", -2.36, 2.56, -hd - 1.21, -hd - 1.05, 3.00, 3.34, bottom=True)
    # tall orange fin
    K.boxb("accent", 3.05, 3.45, -hd - 0.45, -hd - 0.02, 0.34, 31.00)
    # parapet + roof deck
    t, ph = 0.24, 0.66
    K.boxb("trim", -hw, hw, -hd, -hd + t, body, body + ph)
    K.boxb("trim", -hw, hw, hd - t, hd, body, body + ph)
    K.boxb("trim", -hw, -hw + t, -hd + t, hd - t, body, body + ph)
    K.boxb("trim", hw - t, hw, -hd + t, hd - t, body, body + ph)
    K.tquad("roof", -hw + t, hw - t, -hd + t, hd - t, body + 0.02)
    # penthouse + cap + window strip
    K.boxb("trim", -2.2, 2.6, -2.3, 1.9, body, 26.8)
    K.boxb("stone", -2.32, 2.72, -2.42, 2.02, 26.8, 27.02, bottom=True)
    yquad(K, "dark", -1.8, 2.2, -2.3, 25.4, 26.25, front=True, off=0.024)
    # mast + crossbar + roof vent
    K.cyl("dark", 0.2, -0.2, 27.02, 29.60, 0.09, n=6)
    K.boxb("accent", -0.50, 0.60, -0.26, -0.14, 28.30, 28.42)
    K.boxb("stone", -3.40, -2.60, -2.90, -2.10, body + 0.02, body + 0.72)
    return K.build()


def building_i():
    """Suburban villa, 2 storeys, hip roof, front porch, side garage wing, chimney (12 x 10)."""
    K = Kit("building_i", 12.0, 10.0)
    rng = random.Random(909)
    base_mats(K, wall=0xE7DCC8, trim=0xF5EFE2, accent=0x5A6E52, roof=0x8A4A3A,
              stone=0x9A948A, wood=0x6A4A32)
    hw, hd, body = K.hw, K.hd, 6.6
    # main volume
    K.boxb("wall", -4.2, 4.2, -3.8, 3.8, 0.0, body, top=False)
    hband(K, "stone", 0.0, 0.45, 0.022, ext=0.05, top=0.04, sides="FBLR")
    hband(K, "trim", 3.28, 0.12, 0.022, ext=0.05, sides="FBLR")
    # garage wing (right, lower)
    K.boxb("wall", 4.2, 6.0, -1.2, 3.8, 0.0, 3.6, top=False)
    K.boxb("trim", 4.15, 6.05, -1.25, 3.85, 3.6, 3.78, bottom=True)
    K.tquad("roof", 4.2, 6.0, -1.2, 3.8, 3.61)
    # garage door on front of wing
    yquad(K, "dark", 4.35, 5.85, -1.2, 0.15, 3.05, front=True, off=0.024)
    yquad(K, "trim", 4.28, 5.92, -1.2, 0.10, 3.15, front=True, off=0.012)
    yquad(K, "dark", 4.35, 5.85, -1.2, 1.55, 1.62, front=True, off=0.036)
    # porch
    K.boxb("stone", -1.5, 1.5, -hd - 0.05, -3.8, 0.0, 0.35)
    for px in (-1.25, 1.25):
        K.boxb("trim", px - 0.12, px + 0.12, -5.0, -4.76, 0.35, 3.25)
    K.boxb("trim", -1.65, 1.65, -5.25, -3.75, 3.25, 3.45, bottom=True)
    K.tquad("roof", -1.65, 1.65, -5.25, -3.75, 3.46)
    door(K, "F", 0.0, 0.35, 1.25, 2.45, wood="wood", trim="trim", frame=0.14, glass=True)
    # front windows
    for u in (-2.75, 2.75):
        win(K, "F", u, 0.95, 1.0, 1.75, rng, frame=0.14, sill=0.10, lit_p=0.18, shutters=True)
    for u in (-2.75, 0.0, 2.75):
        win(K, "F", u, 3.95, 0.95, 1.55, rng, frame=0.13, sill=0.08, lit_p=0.18, shutters=True)
    # sides/back windows sparse
    for u in (-2.0, 2.0):
        win(K, "B", u, 1.0, 0.95, 1.65, rng, detail=False, frame=0.13, lit_p=0.16)
        win(K, "B", u, 3.95, 0.9, 1.5, rng, detail=False, frame=0.13, lit_p=0.16)
    for s, us in (("L", (-2.2, 0.0, 2.2)),):
        for u in us:
            win(K, s, u, 1.0, 0.95, 1.6, rng, detail=False, frame=0.13, lit_p=0.16)
            win(K, s, u, 3.95, 0.9, 1.45, rng, detail=False, frame=0.13, lit_p=0.16)
    # right side above garage wing only gets upper
    for u in (-2.2, 0.5):
        win(K, "R", u, 4.05, 0.9, 1.4, rng, detail=False, frame=0.13, lit_p=0.16)
    # main hip roof
    K.hip_roof("roof", -4.35, 4.35, -3.95, 3.95, body, 8.95, along="x", inset=1.6, thick=0.14)
    dormer(K, 0.0, 7.0, 8.1, depth=0.85, w=1.0, roof_ext=0.10, key="roof")
    chimney(K, "stone", -2.6, 1.2, 7.7, 9.7, 0.55, 0.55)
    return K.build()


def building_j():
    """Terraced row house (3 gabled units in one block), 2 storeys, shop/doors (18 x 9)."""
    K = Kit("building_j", 18.0, 9.0)
    rng = random.Random(1010)
    base_mats(K, wall=0xDCCEB6, trim=0xF3EBDD, accent=0x3E6A58, roof=0x8F4C3A,
              stone=0x9A9388, wood=0x5D3D28)
    hw, hd, body = K.hw, K.hd, 6.8
    K.boxb("wall", -hw, hw, -hd, hd, 0.0, body, top=False)
    hband(K, "stone", 0.0, 0.55, 0.022, ext=0.05, top=0.04, sides="FBLR")
    hband(K, "trim", 3.45, 0.12, 0.022, ext=0.05, sides="FBLR")
    # three gable units across the front
    for i in range(3):
        cx = -6.0 + i * 6.0
        x0, x1 = cx - 2.9, cx + 2.9
        # gable wall front/back
        K.tri("wall", (x0, -hd - 0.01, body), (x1, -hd - 0.01, body), (cx, -hd - 0.01, 8.95), (0, -1, 0))
        K.tri("wall", (x1, hd + 0.01, body), (x0, hd + 0.01, body), (cx, hd + 0.01, 8.95), (0, 1, 0))
        K.gable_roof("roof", x0 - 0.16, x1 + 0.16, -hd - 0.28, hd + 0.28, 6.8, 9.15,
                     along="y", thick=0.14, ends=False)
        # divider ridge cap suggestion
        if i < 2:
            K.boxb("trim", x1 - 0.08, x1 + 0.08, -hd - 0.28, hd + 0.28, 6.8, 6.98)
        # ground: left unit shop, middle door+window, right shop
        if i == 1:
            door(K, "F", cx - 1.15, 0.55, 1.05, 2.3, wood="wood", trim="trim", frame=0.13, glass=True)
            win(K, "F", cx + 0.95, 1.0, 1.05, 1.8, rng, frame=0.14, sill=0.08, lit_p=0.2)
        else:
            shopfront(K, "F", cx - 2.25, cx + 2.25, 0.7, 3.2, rng, sign="accent", n=2,
                      door_at=0 if i == 0 else 1, lit_p=0.5)
        # upper floor 2 windows per unit
        for u in (cx - 1.1, cx + 1.1):
            win(K, "F", u, 4.05, 0.95, 1.6, rng, frame=0.13, sill=0.08, lit_p=0.18,
                shutters=(i == 2))
        # gable window
        win(K, "F", cx, 6.2, 0.72, 0.95, rng, frame=0.10, detail=False, lit_p=0.15)
        # back windows
        for u in (cx - 1.1, cx + 1.1):
            win(K, "B", u, 1.0, 0.9, 1.55, rng, detail=False, frame=0.12, lit_p=0.16)
            win(K, "B", u, 4.0, 0.88, 1.45, rng, detail=False, frame=0.12, lit_p=0.16)
    # side windows
    for s in "RL":
        for u in (-2.0, 2.0):
            win(K, s, u, 1.0, 0.9, 1.55, rng, detail=False, frame=0.12, lit_p=0.16)
            win(K, s, u, 4.0, 0.88, 1.45, rng, detail=False, frame=0.12, lit_p=0.16)
    chimney(K, "stone", -3.0, 0.8, 7.6, 9.7, 0.5, 0.5)
    chimney(K, "stone", 5.2, -0.6, 7.6, 9.7, 0.5, 0.5)
    return K.build()


def building_k():
    """Large Altbau apartment, 5 storeys, mansard roof, two front risalits, dormers (22 x 12)."""
    K = Kit("building_k", 22.0, 12.0)
    rng = random.Random(1111)
    base_mats(K, wall=0xD7C3A0, trim=0xF2E8D6, accent=0x7A4633, roof=0x8E4332,
              stone=0x9A9185, wood=0x5C3B28)
    hw, hd, body = K.hw, K.hd, 16.5
    K.boxb("wall", -hw, hw, -hd, hd, 0.0, body, top=False)
    # central + two side risalits (front projections)
    for cx, rw in ((-7.0, 2.2), (0.0, 2.4), (7.0, 2.2)):
        K.boxb("wall", cx - rw, cx + rw, -hd - 0.55, -hd, 0.0, body, top=False)
        K.boxb("trim", cx - rw - 0.06, cx + rw + 0.06, -hd - 0.62, -hd + 0.02, body - 0.08, body + 0.10)
    hband(K, "stone", 0.0, 0.82, 0.022, ext=0.06, top=0.05)
    for z in (3.6, 6.7, 9.8, 12.9):
        hband(K, "trim", z - 0.1, 0.12, 0.022, ext=0.05)
    hband(K, "trim", 16.0, 0.42, 0.04, ext=0.10, top=0.12, bottom=0.06)
    # ground floor: doors in risalits, windows between
    for cx in (-7.0, 0.0, 7.0):
        door(K, "F", cx, 0.82, 1.2, 2.45, wood="wood", trim="trim", frame=0.15, glass=True)
    for u in (-9.6, -4.4, -2.4, 2.4, 4.4, 9.6):
        win(K, "F", u, 1.2, 1.0, 1.9, rng, frame=0.14, sill=0.08, lit_p=0.18)
    # upper floors
    for fi, v in enumerate((4.2, 7.3, 10.4, 13.5)):
        for u in (-9.6, -7.0, -4.4, -2.4, 0.0, 2.4, 4.4, 7.0, 9.6):
            win(K, "F", u, v, 1.0, 1.85, rng, frame=0.14, sill=0.09, lit_p=0.18,
                shutters=(fi < 2 and abs(u) > 1.0))
        # risalit side returns get a window per floor
        for cx, rw in ((-7.0, 2.2), (0.0, 2.4), (7.0, 2.2)):
            # skip middle duplicates; add only outer returns
            pass
    # side/back cheap windows
    for s in "RL":
        for v in (1.2, 4.2, 7.3, 10.4, 13.5):
            for u in (-4.0, -1.3, 1.3, 4.0):
                win(K, s, u, v, 0.95, 1.6, rng, detail=False, frame=0.12, lit_p=0.14)
    for v in (1.2, 4.2, 7.3, 10.4, 13.5):
        for u in (-8.8, -6.2, -3.6, -1.2, 1.2, 3.6, 6.2, 8.8):
            win(K, "B", u, v, 0.92, 1.55, rng, detail=False, frame=0.12, lit_p=0.14)
    # mansard + upper roof
    K.frustum("roof", -hw, hw, -hd, hd, body, -hw + 0.9, hw - 0.9, -hd + 0.9, hd - 0.9, 19.6, top=False)
    K.boxb("roof", -hw + 0.9, hw - 0.9, -hd + 0.9, hd - 0.9, 19.6, 19.82, bottom=True)
    K.tquad("roof", -hw + 0.9, hw - 0.9, -hd + 0.9, hd - 0.9, 19.83)
    # dormers across front mansard
    for cx in (-7.0, -3.5, 0.0, 3.5, 7.0):
        dormer(K, cx, 17.5, 19.0, depth=0.86, w=1.0, roof_ext=0.08, key="roof")
    chimney(K, "stone", -5.0, 2.5, 19.0, 21.2, 0.6, 0.55)
    chimney(K, "stone", 5.0, 2.5, 19.0, 21.2, 0.6, 0.55)
    return K.build()


def building_l():
    """Plattenbau slab, 8 storeys, long prefab block with ribbon windows and entry canopy (34 x 11)."""
    K = Kit("building_l", 34.0, 11.0)
    rng = random.Random(1212)
    base_mats(K, wall=0xCFCCC4, trim=0xEFECE6, accent=0x5F98A8, roof=0x676A6E,
              stone=0x96938D, dark=0x454A50)
    hw, hd, body = K.hw, K.hd, 22.4
    K.boxb("wall", -hw, hw, -hd, hd, 0.0, body, top=False)
    hband(K, "stone", 0.0, 0.72, 0.024, ext=0.06, top=0.05)
    for f in range(1, 8):
        hband(K, "stone", f * 2.8 - 0.06, 0.12, 0.018, ext=0.04)
    # ground entries/canopies
    for cx in (-10.0, 0.0, 10.0):
        door(K, "F", cx, 0.72, 1.3, 2.35, wood="dark", trim="trim", frame=0.16, glass=True)
        K.boxb("trim", cx - 1.8, cx + 1.8, -hd - 1.0, -hd + 0.02, 2.9, 3.08, bottom=True)
        K.boxb("accent", cx - 1.86, cx + 1.86, -hd - 1.06, -hd - 0.94, 2.84, 3.14, bottom=True)
    # upper floors: horizontal ribbons per bay group (cheap, no per-window quads)
    for f in range(1, 8):
        v = f * 2.8 + 0.95
        for bx in range(-5, 6):
            cx = bx * 3.0
            if abs(cx) in (0.0, 9.0, 12.0):
                pass
            ribbon(K, "F", cx - 1.15, cx + 1.15, v, v + 1.35, 2, rng, lit_p=0.14, frame=0.07)
        ribbon(K, "B", -15.5, 15.5, v, v + 1.35, 10, rng, lit_p=0.12, frame=0.06)
        for s in "RL":
            ribbon(K, s, -3.8, 3.8, v, v + 1.35, 3, rng, lit_p=0.12, frame=0.07)
    # ground ribbons between entries
    for x0, x1 in ((-15.5, -11.8), (-8.2, -1.8), (1.8, 8.2), (11.8, 15.5)):
        ribbon(K, "F", x0, x1, 0.95, 2.25, max(2, int((x1 - x0) / 2.2)), rng, lit_p=0.12, frame=0.07)
    for s in "RL":
        ribbon(K, s, -3.8, 3.8, 0.95, 2.2, 3, rng, lit_p=0.12, frame=0.07)
    ribbon(K, "B", -15.5, 15.5, 0.95, 2.2, 10, rng, lit_p=0.12, frame=0.06)
    # painted stairwell panels
    for cx in (-10.0, 0.0, 10.0):
        K.dquad("accent", "F", cx - 2.1, cx - 1.75, 0.72, body - 0.2, 0.028)
        K.dquad("accent", "F", cx + 1.75, cx + 2.1, 0.72, body - 0.2, 0.028)
    # parapet + roof
    t, ph = 0.24, 0.55
    K.boxb("trim", -hw, hw, -hd, -hd + t, body, body + ph)
    K.boxb("trim", -hw, hw, hd - t, hd, body, body + ph)
    K.boxb("trim", -hw, -hw + t, -hd + t, hd - t, body, body + ph)
    K.boxb("trim", hw - t, hw, -hd + t, hd - t, body, body + ph)
    K.tquad("roof", -hw + t, hw - t, -hd + t, hd - t, body + 0.02)
    # lift cores
    for cx in (-10.0, 10.0):
        K.boxb("wall", cx - 1.0, cx + 1.0, 1.5, 3.5, body, 24.8)
        K.boxb("trim", cx - 1.08, cx + 1.08, 1.42, 3.58, 24.8, 24.98, bottom=True)
    return K.build()


def building_m():
    """Modern office tower, stepped massing (podium/shaft/crown), mast (20 x 20 base)."""
    K = Kit("building_m", 20.0, 20.0)
    rng = random.Random(1313)
    base_mats(K, wall=0x8B949D, trim=0xE6E8EA, accent=0x2E7FB8, roof=0x4A4E53,
              stone=0x7C838A, glass=0x264762, lit=0xFFD98A)
    # podium 20x20, 3 floors (10.5m)
    K.boxb("glass", -10.0, 10.0, -10.0, 10.0, 0.3, 10.5, top=False)
    hband(K, "stone", 0.0, 0.40, 0.024, ext=0.06, top=0.05)
    for z in (3.5, 7.0):
        hband(K, "trim", z - 0.02, 0.80, 0.022, ext=0.04)
    for s in "FBLR":
        for u in (-7.0, -3.5, 0.0, 3.5, 7.0):
            K.dquad("dark", s, u - 0.08, u + 0.08, 0.4, 10.5, 0.055)
    # lobby
    K.dquad("lit", "F", -3.5, -0.2, 0.5, 3.2, 0.018)
    K.dquad("lit", "F", 0.2, 3.5, 0.5, 3.2, 0.018)
    K.boxb("trim", -4.2, 4.2, -11.1, -9.98, 3.2, 3.42, bottom=True)
    K.boxb("accent", -4.28, 4.28, -11.16, -11.0, 3.12, 3.48, bottom=True)
    K.tquad("roof", -10.0, 10.0, -10.0, 10.0, 10.52)
    # shaft 15x15, 7 floors up to 35m
    K.boxb("glass", -7.5, 7.5, -7.5, 7.5, 10.5, 35.0, top=False)
    for f in range(3, 10):
        zc = f * 3.5
        if zc < 35.0:
            hband(K, "trim", zc - 0.02, 0.75, 0.020, ext=0.03, sides="FBLR")
    for s in "FBLR":
        for u in (-5.0, -2.5, 0.0, 2.5, 5.0):
            K.dquad("dark", s, u - 0.075, u + 0.075, 10.6, 35.0, 0.055)
    bays = ((-6.9, -5.1), (-4.9, -2.6), (-2.4, -0.1), (0.1, 2.4), (2.6, 4.9), (5.1, 6.9))
    for s in "FBLR":
        for f in range(3, 10):
            z0, z1 = f * 3.5 + 0.86, min((f + 1) * 3.5 - 0.05, 34.9)
            for u0, u1 in bays:
                if rng.random() < 0.12:
                    K.dquad("lit", s, u0, u1, z0, z1, 0.015)
    K.tquad("roof", -7.5, 7.5, -7.5, 7.5, 35.02)
    # crown 11x11
    K.boxb("wall", -5.5, 5.5, -5.5, 5.5, 35.0, 43.5)
    for s in "FBLR":
        for u in (-3.2, 0.0, 3.2):
            K.dquad("glass", s, u - 0.8, u + 0.8, 36.2, 42.4, 0.028)
    K.boxb("trim", -5.7, 5.7, -5.7, 5.7, 43.5, 43.85, bottom=True)
    K.tquad("roof", -5.5, 5.5, -5.5, 5.5, 43.86)
    # mast
    K.cyl("dark", 0.0, 0.0, 43.85, 51.0, 0.14, n=6)
    K.boxb("accent", -0.9, 0.9, -0.08, 0.08, 48.5, 48.7)
    return K.build()


def building_n():
    """Hotel corner block, 6 storeys, cylindrical corner turret with dome, canopy (24 x 16)."""
    K = Kit("building_n", 24.0, 16.0)
    rng = random.Random(1414)
    base_mats(K, wall=0xE2D4BE, trim=0xF4EEE0, accent=0x8C3E35, roof=0x6F6A64,
              stone=0x9B9489, glass=0x284664, lit=0xFFD98A)
    hw, hd, body = K.hw, K.hd, 19.2
    # main L-ish block (full rectangle for simplicity, turret at front-left corner)
    K.boxb("wall", -hw, hw, -hd, hd, 0.0, body, top=False)
    hband(K, "stone", 0.0, 0.9, 0.024, ext=0.06, top=0.05)
    for z in (3.2, 6.4, 9.6, 12.8, 16.0):
        hband(K, "trim", z - 0.08, 0.12, 0.022, ext=0.05)
    hband(K, "trim", 18.8, 0.38, 0.04, ext=0.10, top=0.10, bottom=0.05)
    # ground shop/hotel entrance
    shopfront(K, "F", -4.0, 5.5, 1.0, 3.1, rng, sign="accent", n=5, door_at=2, lit_p=0.5)
    door(K, "F", 8.5, 1.0, 1.5, 2.7, wood="wood", trim="trim", frame=0.16, glass=True)
    K.boxb("trim", 7.0, 10.0, -hd - 1.3, -hd + 0.02, 3.0, 3.24, bottom=True)
    K.boxb("accent", 6.94, 10.06, -hd - 1.36, -hd - 1.2, 2.94, 3.30, bottom=True)
    # upper front windows
    us = [-9.5, -7.0, -4.5, -2.0, 0.5, 3.0, 5.5, 8.0, 10.5]
    for fi, v in enumerate((3.9, 7.1, 10.3, 13.5, 16.7)):
        for u in us:
            win(K, "F", u, v, 1.0, 1.75, rng, frame=0.14, sill=0.08, lit_p=0.18,
                shutters=(fi == 0))
    # back/sides
    for s in "RL":
        for v in (1.2, 3.9, 7.1, 10.3, 13.5, 16.7):
            for u in (-5.5, -2.0, 2.0, 5.5):
                win(K, s, u, v, 0.95, 1.55, rng, detail=False, frame=0.12, lit_p=0.15)
    for v in (1.2, 3.9, 7.1, 10.3, 13.5, 16.7):
        for u in (-9.5, -5.5, -1.5, 2.5, 6.5, 10.0):
            win(K, "B", u, v, 0.95, 1.55, rng, detail=False, frame=0.12, lit_p=0.15)
    # corner turret (front-left)
    cx, cy, rr = -hw + 0.2, -hd + 0.2, 2.3
    K.cyl("wall", cx, cy, 0.0, body + 1.5, rr, n=12)
    K.cyl("trim", cx, cy, body + 1.5, body + 1.85, rr + 0.08, n=12, bottom=True)
    K.dome("roof", cx, cy, body + 1.85, rr + 0.18, rr + 0.18, 3.4, n=12, rings=3)
    K.cyl("accent", cx, cy, body + 5.25, body + 6.1, 0.12, n=6)
    K.cone("accent", cx, cy, body + 6.1, body + 6.8, 0.35, n=8)
    # turret windows
    for fi, z0 in enumerate((1.2, 4.0, 7.2, 10.4, 13.6, 16.8)):
        for ang in (-0.15, -0.65, -1.15, -1.65):
            cylwin(K, "glass", cx, cy, rr, ang, z0, z0 + 1.5, 0.85)
    # roof
    K.boxb("trim", -hw, hw, -hd, -hd + 0.24, body, body + 0.55)
    K.boxb("trim", -hw, hw, hd - 0.24, hd, body, body + 0.55)
    K.boxb("trim", -hw, -hw + 0.24, -hd + 0.24, hd - 0.24, body, body + 0.55)
    K.boxb("trim", hw - 0.24, hw, -hd + 0.24, hd - 0.24, body, body + 0.55)
    K.tquad("roof", -hw + 0.24, hw - 0.24, -hd + 0.24, hd - 0.24, body + 0.02)
    return K.build()


def building_o():
    """Industrial warehouse, gabled brick hall, loading doors, skylight strip (28 x 16)."""
    K = Kit("building_o", 28.0, 16.0)
    rng = random.Random(1515)
    base_mats(K, wall=0xB7A18A, trim=0xD8D2C8, accent=0x5A6B74, roof=0x6A6D72,
              stone=0x8E8A82, dark=0x3F454B)
    hw, hd, body = K.hw, K.hd, 7.2
    K.boxb("wall", -hw, hw, -hd, hd, 0.0, body, top=False)
    hband(K, "stone", 0.0, 0.55, 0.022, ext=0.05, top=0.04)
    # front gable triangles + roof
    K.tri("wall", (-hw, -hd - 0.01, body), (hw, -hd - 0.01, body), (0.0, -hd - 0.01, 11.4), (0, -1, 0))
    K.tri("wall", (hw, hd + 0.01, body), (-hw, hd + 0.01, body), (0.0, hd + 0.01, 11.4), (0, 1, 0))
    K.gable_roof("roof", -hw - 0.35, hw + 0.35, -hd - 0.35, hd + 0.35, body, 11.7,
                 along="y", thick=0.16, ends=False)
    # loading doors on front
    for cx in (-8.5, 0.0, 8.5):
        K.dquad("dark", "F", cx - 2.1, cx + 2.1, 0.2, 5.2, 0.024)
        K.dquad("trim", "F", cx - 2.18, cx + 2.18, 0.15, 5.28, 0.012)
        K.dquad("dark", "F", cx - 2.1, cx + 2.1, 2.65, 2.72, 0.036)
        K.dquad("dark", "F", cx - 0.05, cx + 0.05, 0.2, 5.2, 0.036)
    # small office door/window
    door(K, "F", 12.2, 0.2, 1.1, 2.4, wood="dark", trim="trim", frame=0.12, glass=True)
    win(K, "F", 10.0, 3.4, 1.2, 1.1, rng, frame=0.12, detail=False, lit_p=0.12)
    # side windows high up
    for s in "RL":
        for u in (-9.0, -4.5, 0.0, 4.5, 9.0):
            win(K, s, u, 4.8, 1.2, 1.0, rng, detail=False, frame=0.10, lit_p=0.1)
    # back windows
    for u in (-10.0, -5.0, 0.0, 5.0, 10.0):
        win(K, "B", u, 4.8, 1.1, 1.0, rng, detail=False, frame=0.10, lit_p=0.1)
    # roof skylight strip (simple raised band)
    K.boxb("glass", -1.2, 1.2, -5.5, 5.5, 11.2, 11.55, bottom=True)
    K.boxb("trim", -1.3, 1.3, -5.6, 5.6, 11.15, 11.25, bottom=True)
    # small vents
    for cx in (-7.0, 7.0):
        K.boxb("trim", cx - 0.7, cx + 0.7, -1.0, 1.0, 8.8, 9.4)
    return K.build()


def building_p():
    """School building, 3 storeys, symmetric wings, central portico with pediment (30 x 14)."""
    K = Kit("building_p", 30.0, 14.0)
    rng = random.Random(1616)
    base_mats(K, wall=0xE3D9C3, trim=0xF4EEE2, accent=0x4E6E8A, roof=0x7A6A5A,
              stone=0x9A9488, wood=0x5A3F2A)
    hw, hd, body = K.hw, K.hd, 10.5
    K.boxb("wall", -hw, hw, -hd, hd, 0.0, body, top=False)
    # central projection
    K.boxb("wall", -3.6, 3.6, -hd - 0.8, -hd, 0.0, body, top=False)
    hband(K, "stone", 0.0, 0.85, 0.022, ext=0.06, top=0.05)
    hband(K, "trim", 3.5, 0.12, 0.022, ext=0.05)
    hband(K, "trim", 7.0, 0.12, 0.022, ext=0.05)
    hband(K, "trim", 10.1, 0.34, 0.04, ext=0.10, top=0.10, bottom=0.05)
    # portico
    for cx in (-2.6, 2.6):
        K.boxb("trim", cx - 0.28, cx + 0.28, -hd - 2.0, -hd - 1.44, 0.85, 7.2)
        K.boxb("trim", cx - 0.36, cx + 0.36, -hd - 2.08, -hd - 1.36, 0.85, 1.2)
        K.boxb("trim", cx - 0.36, cx + 0.36, -hd - 2.08, -hd - 1.36, 6.9, 7.2)
    K.boxb("trim", -3.8, 3.8, -hd - 2.2, -hd - 0.8, 7.2, 7.8, bottom=True)
    K.gable_roof("trim", -3.9, 3.9, -hd - 2.25, -hd - 0.95, 7.8, 9.7, along="y", thick=0.14, ends=True)
    ydisc(K, "accent", 0.0, -hd - 2.25, 8.45, 0.45, n=8, off=0.024)
    ydisc(K, "trim", 0.0, -hd - 2.25, 8.45, 0.28, n=8, off=0.036)
    # entrance
    door(K, "F", 0.0, 0.85, 1.8, 2.9, wood="wood", trim="trim", frame=0.18, glass=True)
    K.dquad("accent", "F", -1.1, 1.1, 3.86, 4.05, 0.046)
    # front windows, symmetric
    for side_sign in (-1, 1):
        for u in (5.0, 7.5, 10.0, 12.5):
            uu = side_sign * u
            win(K, "F", uu, 1.2, 1.1, 1.9, rng, frame=0.14, sill=0.08, lit_p=0.15)
            win(K, "F", uu, 4.2, 1.1, 1.9, rng, frame=0.14, sill=0.08, lit_p=0.15)
            win(K, "F", uu, 7.5, 1.0, 1.7, rng, frame=0.13, sill=0.08, lit_p=0.15)
    # center upper windows
    for u in (-2.0, 2.0):
        win(K, "F", u, 4.2, 1.0, 1.9, rng, frame=0.14, sill=0.08, lit_p=0.15)
        win(K, "F", u, 7.6, 0.95, 1.5, rng, frame=0.13, sill=0.08, lit_p=0.15)
    # sides/back
    for s in "RL":
        for v in (1.2, 4.2, 7.5):
            for u in (-4.5, -1.5, 1.5, 4.5):
                win(K, s, u, v, 1.0, 1.7, rng, detail=False, frame=0.12, lit_p=0.14)
    for v in (1.2, 4.2, 7.5):
        for u in (-12.0, -8.0, -4.0, 0.0, 4.0, 8.0, 12.0):
            win(K, "B", u, v, 1.0, 1.65, rng, detail=False, frame=0.12, lit_p=0.14)
    # hip roof
    K.hip_roof("roof", -hw - 0.1, hw + 0.1, -hd - 0.1, hd + 0.1, body, 12.9, along="x", inset=2.4, thick=0.14)
    # cupola hint
    K.boxb("trim", -1.0, 1.0, -1.0, 1.0, 12.6, 13.8)
    K.hip_roof("roof", -1.15, 1.15, -1.15, 1.15, 13.8, 14.8, along="x", inset=0.5, thick=0.08)
    return K.build()


def building_q():
    """Church: nave with gable roof, front tower with belfry and spire, polygonal apse (16 x 28)."""
    K = Kit("building_q", 16.0, 28.0)
    rng = random.Random(1717)
    base_mats(K, wall=0xD8CDB8, trim=0xEFE7D6, accent=0x7A5A3A, roof=0x6C5A4A,
              stone=0x9A9286, glass=0x6F8FA8, lit=0xFFE6A8)
    hw, hd, body = K.hw, K.hd, 10.5
    nave_hd = 8.0
    # nave
    K.boxb("wall", -6.0, 6.0, -nave_hd, nave_hd, 0.0, body, top=False)
    K.boxb("stone", -6.2, 6.2, -nave_hd - 0.2, nave_hd + 0.2, 0.0, 0.75, top=True)
    # nave gable ends (front faces +Z direction? nave runs along Y, gables on front/back of nave)
    K.tri("wall", (-6.0, -nave_hd - 0.01, body), (6.0, -nave_hd - 0.01, body), (0.0, -nave_hd - 0.01, 14.5), (0, -1, 0))
    K.tri("wall", (6.0, nave_hd + 0.01, body), (-6.0, nave_hd + 0.01, body), (0.0, nave_hd + 0.01, 14.5), (0, 1, 0))
    K.gable_roof("roof", -6.4, 6.4, -nave_hd - 0.35, nave_hd + 0.35, body, 14.8, along="y", thick=0.16, ends=False)
    # apse (back, polygon)
    apse_cx, apse_cy, apse_r = 0.0, nave_hd + 2.0, 3.6
    pts = []
    for i in range(6):
        ang = math.pi + (math.pi * i / 5)  # semicircle toward +Y back
        pts.append((apse_cx + apse_r * math.cos(ang), apse_cy + apse_r * math.sin(ang), 0.0))
    # apse walls as vertical quads
    for i in range(len(pts) - 1):
        a, b = pts[i], pts[i + 1]
        K.quad("wall", (a[0], a[1], 0.0), (b[0], b[1], 0.0), (b[0], b[1], 9.2), (a[0], a[1], 9.2))
    # apse roof panels
    apex = (apse_cx, apse_cy + 0.8, 12.0)
    for i in range(len(pts) - 1):
        a, b = pts[i], pts[i + 1]
        K.tri("roof", (a[0], a[1], 9.2), (b[0], b[1], 9.2), apex)
    # apse windows
    for i in range(1, 4):
        a, b = pts[i], pts[i + 1]
        mx, my = (a[0] + b[0]) / 2, (a[1] + b[1]) / 2
        nx, ny = mx - apse_cx, my - (apse_cy - 0.2)
        ln = math.hypot(nx, ny) or 1.0
        nx, ny = nx / ln, ny / ln
        px, py = mx + nx * 0.05, my + ny * 0.05
        tx, ty = -(b[1] - a[1]), (b[0] - a[0])
        tl = math.hypot(tx, ty) or 1.0
        tx, ty = tx / tl * 0.45, ty / tl * 0.45
        K.poly("glass", [(px - tx, py - ty, 2.0), (px + tx, py + ty, 2.0),
                         (px + tx, py + ty, 5.8), (px - tx, py - ty, 5.8)], (nx, ny, 0))
    # front tower
    tw = 3.2
    K.boxb("wall", -tw, tw, -nave_hd - 4.2, -nave_hd + 0.1, 0.0, 22.0)
    K.boxb("stone", -tw - 0.12, tw + 0.12, -nave_hd - 4.32, -nave_hd + 0.22, 0.0, 0.9, top=True)
    # tower entrance
    door(K, "F", 0.0, 0.9, 1.8, 3.2, wood="wood", trim="trim", frame=0.18, glass=True)
    K.dtri("trim", "F", [(-1.2, 4.1), (1.2, 4.1), (0.0, 5.3)], 0.034)
    K.dtri("glass", "F", [(-0.85, 4.2), (0.85, 4.2), (0.0, 5.0)], 0.050)
    # tower windows / belfry
    for v in (6.0, 9.5, 13.0):
        win(K, "F", 0.0, v, 0.9, 2.0, rng, frame=0.14, detail=False, lit_p=0.18)
    # belfry openings
    for s in "FBLR":
        K.dquad("dark", s, -0.85, 0.85, 16.2, 19.2, 0.03)
        K.dquad("trim", s, -0.95, 0.95, 16.1, 19.3, 0.018)
        K.dtri("trim", s, [(-0.95, 19.3), (0.95, 19.3), (0.0, 20.4)], 0.022)
        K.dtri("dark", s, [(-0.75, 19.3), (0.75, 19.3), (0.0, 20.1)], 0.038)
    # tower cornice + spire
    K.boxb("trim", -tw - 0.18, tw + 0.18, -nave_hd - 4.38, -nave_hd + 0.28, 22.0, 22.5, bottom=True)
    K.cone("roof", 0.0, -nave_hd - 2.0, 22.5, 30.5, 3.9, n=8)
    K.cyl("accent", 0.0, -nave_hd - 2.0, 30.5, 31.6, 0.1, n=6)
    K.boxb("accent", -0.65, 0.65, -nave_hd - 2.08, -nave_hd - 1.92, 30.9, 31.06)
    K.boxb("accent", -0.08, 0.08, -nave_hd - 2.65, -nave_hd - 1.35, 30.75, 31.3)
    # nave side lancet windows
    for sgn, side in ((-1, "L"), (1, "R")):
        for u in (-5.5, -2.5, 0.5, 3.5, 6.5):
            lancet(K, side, u, 2.2, 0.95, 4.2, rng, lit_p=0.18)
        # small upper oculi
        for u in (-4.0, 0.0, 4.0):
            rosette(K, side, u, 8.2, 0.62, n=8, outer="trim", inner="glass", core="accent")
    # rear small door
    door(K, "L", -7.0, 0.75, 1.0, 2.2, wood="wood", trim="trim", frame=0.12, glass=False)
    return K.build()


def building_r():
    """Small chapel, stone walls, steep gable roof, ridge turret (8 x 12)."""
    K = Kit("building_r", 8.0, 12.0)
    rng = random.Random(1818)
    base_mats(K, wall=0xD5CBB7, trim=0xEEE6D5, accent=0x7A5A45, roof=0x7A5D4A,
              stone=0x9A9288, glass=0x7F9FB5, lit=0xFFE6A8)
    hw, hd, body = K.hw, K.hd, 6.2
    K.boxb("wall", -hw, hw, -hd, hd, 0.0, body, top=False)
    K.boxb("stone", -hw - 0.08, hw + 0.08, -hd - 0.08, hd + 0.08, 0.0, 0.65, top=True)
    K.tri("wall", (-hw, -hd - 0.01, body), (hw, -hd - 0.01, body), (0.0, -hd - 0.01, 9.4), (0, -1, 0))
    K.tri("wall", (hw, hd + 0.01, body), (-hw, hd + 0.01, body), (0.0, hd + 0.01, 9.4), (0, 1, 0))
    K.gable_roof("roof", -hw - 0.28, hw + 0.28, -hd - 0.32, hd + 0.32, body, 9.7, along="y", thick=0.14, ends=False)
    # front door + round window
    door(K, "F", 0.0, 0.65, 1.35, 2.75, wood="wood", trim="trim", frame=0.16, glass=True)
    K.dtri("trim", "F", [(-0.95, 3.4), (0.95, 3.4), (0.0, 4.5)], 0.030)
    rosette(K, "F", 0.0, 5.4, 0.75, n=8, outer="trim", inner="glass", core="accent")
    # side lancets
    for s in "RL":
        for u in (-3.6, -1.2, 1.2, 3.6):
            lancet(K, s, u, 1.8, 0.8, 2.8, rng, lit_p=0.2)
    # rear small window
    win(K, "B", 0.0, 2.2, 0.9, 1.8, rng, frame=0.12, detail=False, lit_p=0.15)
    # ridge turret
    K.boxb("wall", -0.8, 0.8, -1.0, 0.8, 9.2, 11.5)
    for s in "FBLR":
        K.dquad("dark", s, -0.35, 0.35, 9.7, 10.9, 0.02)
        K.dquad("trim", s, -0.42, 0.42, 9.62, 10.98, 0.01)
    K.hip_roof("roof", -0.95, 0.95, -1.15, 0.95, 11.5, 13.2, along="x", inset=0.35, thick=0.08)
    K.cyl("accent", 0.0, -0.1, 13.2, 14.0, 0.07, n=6)
    K.boxb("accent", -0.42, 0.42, -0.14, -0.06, 13.45, 13.55)
    K.boxb("accent", -0.05, 0.05, -0.42, 0.22, 13.35, 13.75)
    return K.build()


def building_s():
    """Town hall, 4 storeys, central clock tower, arched entrance, mansard-like hip roof (26 x 14)."""
    K = Kit("building_s", 26.0, 14.0)
    rng = random.Random(1919)
    base_mats(K, wall=0xDCCEB8, trim=0xF2EADB, accent=0x6A7A56, roof=0x6E625A,
              stone=0x989286, wood=0x5A3F2A)
    hw, hd, body = K.hw, K.hd, 13.6
    K.boxb("wall", -hw, hw, -hd, hd, 0.0, body, top=False)
    # central projection
    K.boxb("wall", -3.8, 3.8, -hd - 0.7, -hd, 0.0, body, top=False)
    hband(K, "stone", 0.0, 0.95, 0.024, ext=0.06, top=0.05)
    for z in (4.2, 7.4, 10.6):
        hband(K, "trim", z - 0.08, 0.12, 0.022, ext=0.05)
    hband(K, "trim", 13.1, 0.42, 0.04, ext=0.10, top=0.10, bottom=0.05)
    # arched entrance
    door(K, "F", 0.0, 0.95, 1.9, 2.9, wood="wood", trim="trim", frame=0.2, glass=True)
    K.dquad("accent", "F", -1.3, 1.3, 3.95, 4.2, 0.050)
    K.dtri("trim", "F", [(-1.35, 4.2), (1.35, 4.2), (0.0, 5.35)], 0.034)
    # front windows
    for side_sign in (-1, 1):
        for u in (5.0, 7.8, 10.6):
            uu = side_sign * u
            win(K, "F", uu, 1.2, 1.0, 2.0, rng, frame=0.14, sill=0.08, lit_p=0.15)
            for fi, v in enumerate((4.7, 7.9, 11.0)):
                win(K, "F", uu, v, 1.0, 1.8, rng, frame=0.14, sill=0.08, lit_p=0.15,
                    shutters=(fi == 0))
    for u in (-2.1, 2.1):
        for v in (4.7, 7.9, 11.0):
            win(K, "F", u, v, 0.95, 1.75, rng, frame=0.14, sill=0.08, lit_p=0.15)
    # sides/back
    for s in "RL":
        for v in (1.2, 4.7, 7.9, 11.0):
            for u in (-4.5, -1.5, 1.5, 4.5):
                win(K, s, u, v, 0.95, 1.7, rng, detail=False, frame=0.12, lit_p=0.14)
    for v in (1.2, 4.7, 7.9, 11.0):
        for u in (-10.0, -6.0, -2.0, 2.0, 6.0, 10.0):
            win(K, "B", u, v, 0.95, 1.65, rng, detail=False, frame=0.12, lit_p=0.14)
    # main roof
    K.hip_roof("roof", -hw - 0.1, hw + 0.1, -hd - 0.1, hd + 0.1, body, 16.4, along="x", inset=2.2, thick=0.14)
    # clock tower
    K.boxb("wall", -2.2, 2.2, -hd - 1.2, -hd + 2.8, body, 22.0)
    K.boxb("trim", -2.35, 2.35, -hd - 1.35, -hd + 2.95, 22.0, 22.5, bottom=True)
    for s, yy, front in (("F", -hd - 1.2, True),):
        clockface(K, s, 0.0, 19.0, 1.1, off=0.0)
    # tower side clocks as decals on L/R of tower
    ydisc(K, "trim", -2.2, -hd + 0.8, 19.0, 0.02, n=4, front=False, off=0.0)  # no-op safe? avoid
    # simpler: clock decals on left/right using xquad-ish manual
    for x, right in ((2.2, True), (-2.2, False)):
        ox = 0.026 if right else -0.026
        pts_o = [(x + ox, -hd + 0.8 + 1.1 * math.cos(2 * math.pi * i / 10),
                  19.0 + 1.1 * math.sin(2 * math.pi * i / 10)) for i in range(10)]
        K.poly("trim", pts_o, (1 if right else -1, 0, 0))
        pts_i = [(x + ox * 1.5, -hd + 0.8 + 0.92 * math.cos(2 * math.pi * i / 10),
                  19.0 + 0.92 * math.sin(2 * math.pi * i / 10)) for i in range(10)]
        K.poly("dark", pts_i, (1 if right else -1, 0, 0))
    # belfry openings
    for s in "FBLR":
        K.dquad("dark", s, -0.75, 0.75, 20.0, 21.4, 0.02)
        K.dquad("trim", s, -0.85, 0.85, 19.9, 21.5, 0.01)
    K.hip_roof("roof", -2.45, 2.45, -hd - 1.45, -hd + 3.05, 22.5, 25.2, along="x", inset=0.7, thick=0.10)
    K.cyl("accent", 0.0, -hd + 0.8, 25.2, 26.3, 0.09, n=6)
    K.boxb("accent", -0.55, 0.55, -hd + 0.74, -hd + 0.86, 25.65, 25.75)
    K.boxb("accent", -0.06, 0.06, -hd + 0.25, -hd + 1.35, 25.5, 25.95)
    return K.build()


def building_t():
    """Farmhouse with attached barn, half-timbered house + gable barn doors (22 x 11)."""
    K = Kit("building_t", 22.0, 11.0)
    rng = random.Random(2020)
    base_mats(K, wall=0xEDE2C8, trim=0xF4EBDD, accent=0x6A7A52, roof=0x8A4C36,
              stone=0x9A9388, wood=0x5B3A25)
    hw, hd = K.hw, K.hd
    # farmhouse left side
    fx0, fx1 = -hw, -1.0
    fh = 7.0
    K.boxb("wall", fx0, fx1, -4.5, 4.5, 0.0, fh, top=False)
    K.boxb("stone", fx0 - 0.05, fx1 + 0.05, -4.6, 4.6, 0.0, 0.7, top=True)
    # farmhouse gable
    fcx = (fx0 + fx1) / 2.0
    K.tri("wall", (fx0, -4.51, fh), (fx1, -4.51, fh), (fcx, -4.51, 9.8), (0, -1, 0))
    K.tri("wall", (fx1, 4.51, fh), (fx0, 4.51, fh), (fcx, 4.51, 9.8), (0, 1, 0))
    K.gable_roof("roof", fx0 - 0.35, fx1 + 0.35, -4.85, 4.85, fh, 10.1, along="y", thick=0.15, ends=False)
    # timber framing on farmhouse front
    for z in (3.5, 6.8):
        K.dquad("wood", "F", fx0 + 0.2, fx1 - 0.2, z, z + 0.18, 0.03)
    for u in (-9.5, -7.0, -4.5, -2.0):
        vbeam(K, "wood", "F", u, 0.22, 0.7, 6.8, 0.032)
    diag(K, "wood", "F", -10.5, 3.7, -9.5, 6.6, 0.14, 0.030)
    diag(K, "wood", "F", -9.5, 3.7, -10.5, 6.6, 0.14, 0.030)
    # farmhouse windows/door
    door(K, "F", -8.0, 0.7, 1.1, 2.3, wood="wood", trim="trim", frame=0.12, glass=True)
    win(K, "F", -5.0, 1.2, 1.0, 1.55, rng, frame=0.12, sill=0.06, lit_p=0.2)
    win(K, "F", -2.6, 1.2, 1.0, 1.55, rng, frame=0.12, sill=0.06, lit_p=0.2)
    for u in (-8.8, -6.2, -3.6):
        win(K, "F", u, 4.1, 0.9, 1.45, rng, frame=0.12, sill=0.06, lit_p=0.18)
    for s in "RL":
        for u in (-2.5, 0.0, 2.5):
            win(K, s, u, 1.2, 0.9, 1.45, rng, detail=False, frame=0.12, lit_p=0.16)
            win(K, s, u, 4.1, 0.85, 1.35, rng, detail=False, frame=0.12, lit_p=0.16)
    for u in (-9.0, -6.0, -3.0):
        win(K, "B", u, 1.2, 0.9, 1.45, rng, detail=False, frame=0.12, lit_p=0.16)
        win(K, "B", u, 4.1, 0.85, 1.35, rng, detail=False, frame=0.12, lit_p=0.16)
    chimney(K, "stone", -9.2, 1.5, 8.5, 10.6, 0.55, 0.55)
    # barn right side
    bx0, bx1 = -1.0, hw
    bh = 7.8
    K.boxb("wall", bx0, bx1, -5.0, 5.0, 0.0, bh, top=False)
    K.boxb("stone", bx0 - 0.02, bx1 + 0.05, -5.1, 5.1, 0.0, 0.55, top=True)
    bcx = (bx0 + bx1) / 2.0
    K.tri("wall", (bx0, -5.01, bh), (bx1, -5.01, bh), (bcx, -5.01, 11.2), (0, -1, 0))
    K.tri("wall", (bx1, 5.01, bh), (bx0, 5.01, bh), (bcx, 5.01, 11.2), (0, 1, 0))
    K.gable_roof("roof", bx0 - 0.3, bx1 + 0.35, -5.35, 5.35, bh, 11.5, along="y", thick=0.16, ends=False)
    # barn doors
    K.dquad("wood", "F", bcx - 2.2, bcx + 2.2, 0.2, 5.5, 0.024)
    K.dquad("dark", "F", bcx - 2.28, bcx + 2.28, 0.15, 5.58, 0.012)
    K.dquad("dark", "F", bcx - 0.05, bcx + 0.05, 0.2, 5.5, 0.036)
    K.dquad("dark", "F", bcx - 1.0, bcx - 0.9, 3.0, 3.1, 0.040)
    K.dquad("dark", "F", bcx + 0.9, bcx + 1.0, 3.0, 3.1, 0.040)
    # barn loft window / vents
    win(K, "F", bcx, 7.0, 1.0, 1.0, rng, frame=0.10, detail=False, lit_p=0.1)
    for u in (2.8, 8.6):
        win(K, "F", bcx - 3.6 + (u - 2.8), 4.8, 0.8, 0.8, rng, detail=False, frame=0.08, lit_p=0.08)
    for s in "RL":
        for u in (-2.5, 2.5):
            win(K, s, u, 5.2, 0.9, 0.8, rng, detail=False, frame=0.08, lit_p=0.08)
    for u in (3.0, 7.0):
        win(K, "B", u, 5.0, 0.9, 0.9, rng, detail=False, frame=0.08, lit_p=0.08)
    return K.build()


# === ARCHETYPES ===
