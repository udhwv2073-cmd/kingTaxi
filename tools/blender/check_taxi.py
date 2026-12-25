# Validate every GLB in public/models/taxi against the King Taxi spec.
# Run: blender -b --factory-startup --python tools/blender/check_taxi.py
import bpy
import json
import os
import struct
import sys
from mathutils import Vector

try:
    HERE = os.path.dirname(os.path.abspath(__file__))
except NameError:
    HERE = os.getcwd()
ROOT = os.path.normpath(os.path.join(HERE, "..", ".."))
SRC = os.environ.get("KT_OUT", os.path.join(ROOT, "public", "models", "taxi"))

# name: (length_y, width_x, height_z, max_tris, max_kb)  |  None = not checked
SPEC = {
    "taxi": (4.4, 2.1, 1.70, 3000, 150), "taxi_lod1": (4.4, 2.1, 1.70, 800, 60),
    "car_sedan": (4.4, 2.1, 1.55, 2500, 120), "car_hatch": (3.8, 2.0, 1.60, 2500, 120),
    "car_van": (4.9, 2.25, 2.05, 2500, 120), "car_pickup": (5.2, 2.25, None, 2500, 120),
    "bus": (10.6, 2.9, 2.9, 3000, 150),
    "road_straight": (10, 10, None, 600, 60), "road_corner": (10, 10, None, 600, 60),
    "road_t": (10, 10, None, 600, 60), "road_cross": (10, 10, None, 900, 80),
    "block_sidewalk": (10, 10, None, 400, 40),
    "building_a": (17.960, 8.840, 9.628, 2500, 150),
    "building_b": (21.390, 9.280, 9.768, 2500, 150),
    "building_c": (14.890, 9.280, 8.960, 2500, 150),
    "building_d": (18.090, 8.420, 9.817, 2500, 150),
    "building_e": (15.650, 8.960, 9.090, 2500, 150),
    "building_f": (19.280, 9.000, 8.400, 2500, 150),
    "building_g": (15.090, 9.300, 10.010, 2500, 150),
    "building_h": (31.000, 8.800, 9.910, 2500, 150),
    "building_i": (9.840, 12.180, 10.340, 2500, 150),
    "building_j": (9.840, 18.180, 9.560, 2500, 150),
    "building_k": (21.340, 22.440, 12.840, 2500, 150),
    "building_l": (24.980, 34.220, 12.170, 2500, 150),
    "building_m": (51.000, 20.220, 21.270, 2500, 150),
    "building_n": (26.000, 26.480, 18.480, 2500, 150),
    "building_o": (11.700, 28.700, 19.400, 2500, 150),
    "building_p": (14.800, 30.400, 16.486, 2500, 150),
    "building_q": (31.600, 16.112, 28.096, 2500, 150),
    "building_r": (14.000, 8.560, 12.640, 2500, 150),
    "building_s": (26.300, 26.400, 15.650, 2500, 150),
    "building_t": (11.500, 22.700, 11.102, 2500, 150),
    "lm_hotel": (None, None, None, 4000, 260), "lm_mall": (None, None, None, 4000, 260),
    "lm_station": (None, None, None, 4000, 260), "lm_stadium": (None, None, None, 4000, 260),
    "lm_palace": (None, None, None, 4000, 260), "lm_fountain": (None, None, None, 4000, 260),
    "traffic_light": (None, None, 4.0, 800, 60), "street_lamp": (None, None, 5.1, 400, 40),
    "tree": (None, None, 3.7, 300, 40), "tree_round": (None, None, 3.7, 400, 40),
    "bench": (None, None, None, 400, 40), "bus_stop": (None, None, 3.1, 600, 60),
    "taxi_stand": (None, None, 3.0, 600, 60), "cone": (None, None, None, 200, 30),
    "barrier": (None, None, None, 300, 30), "hydrant": (None, None, None, 300, 30),
    "trash_bin": (None, None, None, 300, 30), "mailbox": (None, None, None, 300, 30),
    "passenger_a": (None, None, 1.81, 1500, 220), "passenger_b": (None, None, 1.70, 1500, 220),
    "passenger_c": (None, None, 1.85, 1500, 220), "passenger_d": (None, None, 1.62, 1500, 220),
    "passenger_e": (None, None, 1.78, 1500, 220), "passenger_f": (None, None, 1.66, 1500, 220),
    "pickup_ring": (None, None, None, 200, 30), "arrow_3d": (None, None, None, 200, 30),
    "garage": (None, None, None, 3000, 200),
}
VEHICLES = {"taxi", "taxi_lod1", "car_sedan", "car_hatch", "car_van", "car_pickup", "bus"}
PASSENGERS = [k for k in SPEC if k.startswith("passenger_")]
ACTIONS = ["Idle", "Wave", "Walk", "Enter", "Cheer"]
TOL = 0.12  # 12 %
fails = []
total_bytes = 0


def fail(name, msg):
    fails.append("%s: %s" % (name, msg))


def glb_json(path):
    with open(path, "rb") as f:
        magic, ver, length = struct.unpack("<4sII", f.read(12))
        clen, ctype = struct.unpack("<I4s", f.read(8))
        return json.loads(f.read(clen))


def world_bbox(objs):
    mn = Vector((1e9, 1e9, 1e9))
    mx = Vector((-1e9, -1e9, -1e9))
    for o in objs:
        for c in o.bound_box:
            w = o.matrix_world @ Vector(c)
            mn = Vector((min(mn[i], w[i]) for i in range(3)))
            mx = Vector((max(mx[i], w[i]) for i in range(3)))
    return mn, mx


def mat_span(objs, prefix):
    ys, zs = [], []
    for o in objs:
        if o.type != "MESH":
            continue
        slots = [s.material.name if s.material else "" for s in o.material_slots]
        idx = [i for i, n in enumerate(slots) if n.startswith(prefix)]
        if not idx:
            continue
        for p in o.data.polygons:
            if p.material_index in idx:
                for vi in p.vertices:
                    w = o.matrix_world @ o.data.vertices[vi].co
                    ys.append(w.y)
                    zs.append(w.z)
    return (sum(ys) / len(ys) if ys else None)


def check_one(name):
    global total_bytes
    L, W, H, max_tris, max_kb = SPEC[name]
    path = os.path.join(SRC, name + ".glb")
    if not os.path.exists(path):
        fail(name, "missing GLB")
        return None
    kb = os.path.getsize(path) / 1024.0
    total_bytes += os.path.getsize(path)
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=path)
    objs = list(bpy.context.scene.objects)
    # the glTF importer adds an "Icosphere" bone display helper in glTF_not_exported
    objs = [o for o in objs if not any(c.name == "glTF_not_exported" for c in o.users_collection)]
    for o in objs:
        if o.type == "ARMATURE":
            if o.animation_data:
                o.animation_data.action = None
            for pb in o.pose.bones:
                pb.rotation_mode = "QUATERNION"
                pb.rotation_quaternion = (1, 0, 0, 0)
                pb.rotation_euler = (0, 0, 0)
                pb.location = (0, 0, 0)
                pb.scale = (1, 1, 1)
    bpy.context.view_layer.update()
    meshes = [o for o in objs if o.type == "MESH"]
    if not meshes:
        fail(name, "no meshes")
        return None
    for o in meshes:
        o.data.calc_loop_triangles()
    tris = sum(len(o.data.loop_triangles) for o in meshes)
    mn, mx = world_bbox(meshes)
    size = mx - mn
    dims = "%.2fx%.2fx%.2f" % (size.x, size.y, size.z)
    # triangle / size budget
    if tris > max_tris:
        fail(name, "tris %d > %d" % (tris, max_tris))
    if kb > max_kb:
        fail(name, "size %.1f KB > %d KB" % (kb, max_kb))
    # dimension expectations
    for label, got, want in (("length", size.y, L), ("width", size.x, W), ("height", size.z, H)):
        if want is not None and abs(got - want) > want * TOL:
            fail(name, "%s %.2f vs %.2f (tol %.0f%%)" % (label, got, want, TOL * 100))
    # origin on the ground (road tiles intentionally keep 0.10 m of asphalt below z=0)
    if not name.startswith("road_") and abs(mn.z) > 0.06:
        fail(name, "origin not on ground (min z %.3f)" % mn.z)
    # model centred on its origin (props with an overhanging arm are exempt)
    if name not in ("traffic_light", "street_lamp", "tree", "tree_round", "taxi_stand", "bus_stop", "mailbox"):
        if abs((mn.x + mx.x) / 2) > 0.45 or abs((mn.y + mx.y) / 2) > 0.45:
            fail(name, "not centred (cx %.2f cy %.2f)" % ((mn.x + mx.x) / 2, (mn.y + mx.y) / 2))

    mats = {s.material.name for o in meshes for s in o.material_slots if s.material}
    if name in VEHICLES:
        # wheels
        wheel = {}
        for wn in ("wheel_FL", "wheel_FR", "wheel_RL", "wheel_RR"):
            o = bpy.data.objects.get(wn)
            if not o:
                fail(name, "missing " + wn)
                continue
            wheel[wn] = o
            loc = o.matrix_world.translation
            wmn, wmx = world_bbox([o])
            ws = wmx - wmn
            if ws.x > 0.6 * ws.z:
                fail(name, wn + " axis is not X (%.2f x %.2f)" % (ws.x, ws.z))
            # origin must sit at the wheel centre
            wc = (wmn + wmx) / 2
            if (wc - loc).length > 0.08:
                fail(name, wn + " origin not at wheel centre (%.2f)" % (wc - loc).length)
        if len(wheel) == 4:
            if not (wheel["wheel_FL"].location.y < wheel["wheel_RL"].location.y and
                    wheel["wheel_FR"].location.y < wheel["wheel_RR"].location.y):
                fail(name, "front wheels are not towards -Y")
            if not (wheel["wheel_FL"].location.x < 0 < wheel["wheel_FR"].location.x):
                fail(name, "FL/FR not on left/right sides")
        # paint material
        paints = [m for m in mats if m.startswith("paint")]
        if not paints:
            fail(name, "no material starting with 'paint'")
        # lights direction
        hy = mat_span(meshes, "headlight")
        ty = mat_span(meshes, "taillight")
        if hy is None or ty is None:
            fail(name, "missing headlight/taillight materials")
        elif not (hy < 0 < ty):
            fail(name, "headlights are not at the -Y front (head %.2f tail %.2f)" % (hy, ty))
        body = bpy.data.objects.get("body")
        if not body:
            fail(name, "missing 'body' node")
        elif body.matrix_world.translation.length > 0.02:
            fail(name, "body origin is not (0,0,0)")

    if name in PASSENGERS:
        arms = [o for o in objs if o.type == "ARMATURE"]
        if not arms:
            fail(name, "no armature")
        else:
            bones = {b.name for b in arms[0].data.bones}
            need = {"root", "hips", "spine", "neck", "head", "upper_arm.L", "lower_arm.L",
                    "upper_arm.R", "lower_arm.R", "thigh.L", "shin.L", "thigh.R", "shin.R"}
            if not need.issubset(bones):
                fail(name, "missing bones: " + ",".join(sorted(need - bones)))
        gj = glb_json(path)
        anims = {a.get("name", "").split("|")[-1] for a in gj.get("animations", [])}
        for a in ACTIONS:
            if a not in anims:
                fail(name, "missing animation " + a + " (has: %s)" % ",".join(sorted(anims)))
    if name == "taxi":
        if "glass" not in mats or "sign" not in mats:
            fail(name, "taxi is missing glass/sign materials")
        for n in ("roof_sign", "brake_lights"):
            if not bpy.data.objects.get(n):
                fail(name, "missing node " + n)
    return (name, tris, dims, kb)


def main():
    names = [a for a in sys.argv[sys.argv.index("--") + 1:]] if "--" in sys.argv else list(SPEC)
    rows = []
    for name in names:
        if name not in SPEC:
            fail(name, "not in SPEC")
            continue
        r = check_one(name)
        if r:
            rows.append(r)
            print("OK   %-16s tris=%5d size=%s %6.1fKB" % (r[0], r[1], r[2], r[3]))
    bad = sorted({f.split(":")[0] for f in fails})
    for row in rows:
        if row[0] in bad:
            print("FAIL %-16s tris=%5d size=%s %6.1fKB" % row)
    total_mb = total_bytes / (1024.0 * 1024.0)
    print("total %.2f MB in %d files" % (total_mb, len(rows)))
    if total_mb > 3.0:
        fail("total", "folder size %.2f MB > 3 MB" % total_mb)
    if fails:
        print("\n".join("  - " + f for f in fails))
        print("RESULT FAIL (%d problems)" % len(fails))
        sys.exit(1)
    print("RESULT PASS")


main()
