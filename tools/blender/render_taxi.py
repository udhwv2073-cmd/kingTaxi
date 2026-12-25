"""
King Taxi - preview renders, city diorama and store cover.

Run from the repo root:
    blender -b --factory-startup --python tools/blender/render_taxi.py
    blender -b --factory-startup --python tools/blender/render_taxi.py -- taxi city cover

Outputs:
    report-img/taxi/<model>.png        one 3/4 preview per GLB in public/models/taxi
    report-img/taxi/taxi_front|side|top.png
    report-img/taxi/garage_scene.png   garage + taxi (menu backdrop)
    report-img/taxi/city.png           the 12x12 city from CITY_1
    report-img/taxi/passenger_*.png    animation pose stills
    report-img/taxi/cover.png          PNG copy of the cover
    public/games/taxi.webp             1200x675 cover rendered from the models
"""
import bpy
import os
import sys
import math
import time
from mathutils import Vector, Matrix, Quaternion

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.normpath(os.path.join(HERE, "..", ".."))
SRC = os.path.join(ROOT, "public", "models", "taxi")
OUT = os.path.join(ROOT, "report-img", "taxi")
COVER = os.path.join(ROOT, "public", "games", "taxi.webp")

MODELS = [
    "taxi", "taxi_lod1", "car_sedan", "car_hatch", "car_van", "car_pickup", "bus",
    "road_straight", "road_corner", "road_t", "road_cross", "block_sidewalk",
    "building_a", "building_b", "building_c", "building_d", "building_e", "building_f", "building_g", "building_h", "building_i", "building_j", "building_k", "building_l", "building_m", "building_n", "building_o", "building_p", "building_q", "building_r", "building_s", "building_t",
    "lm_hotel", "lm_mall", "lm_station", "lm_stadium", "lm_palace", "lm_fountain",
    "traffic_light", "street_lamp", "tree", "tree_round", "bench", "bus_stop",
    "taxi_stand", "cone", "barrier", "hydrant", "trash_bin", "mailbox",
    "passenger_a", "passenger_b", "passenger_c", "passenger_d", "passenger_e",
    "passenger_f", "pickup_ring", "arrow_3d", "garage",
]

# Same map as src/game/taxiCity.js CITY_1 (R road, B block, P park, L1..L6 landmarks)
CITY_1 = [
    "BBRBBBBRBBBB",
    "BBRBL1BRBPBB",
    "RRRRRRRRRRRR",
    "BBRBBBBRBBRB",
    "PBRBL2BRBBRB",
    "RRRRRRRRRRRB",
    "BBRBBBBRBBRB",
    "BBRBL3BRL4RB",
    "RRRRRRRRRRRR",
    "BBRBBBBRBBBB",
    "BPRBL5BRBL6B",
    "BBRBBBBRBBBB",
]
LANDMARKS = {
    "L1": "lm_hotel", "L2": "lm_mall", "L3": "lm_station",
    "L4": "lm_stadium", "L5": "lm_palace", "L6": "lm_fountain",
}
BUILDINGS = ["building_a", "building_b", "building_c", "building_d", "building_e", "building_f", "building_g", "building_h", "building_i", "building_j", "building_k", "building_l", "building_m", "building_n", "building_o", "building_p", "building_q", "building_r", "building_s", "building_t"]

# --------------------------------------------------------------------------- #
#  scene helpers
# --------------------------------------------------------------------------- #
LIB = {}
LIB_COLL = None


def log(*a):
    print("[render_taxi]", *a)
    sys.stdout.flush()


def init_scene():
    global LIB_COLL
    bpy.ops.wm.read_factory_settings(use_empty=True)
    s = bpy.context.scene
    LIB_COLL = bpy.data.collections.new("LIB_prototypes")
    s.collection.children.link(LIB_COLL)
    LIB_COLL.hide_render = True
    LIB_COLL.hide_viewport = True
    LIB.clear()


def purge_helpers():
    """Remove the Icosphere bone-shape helpers imported with passenger GLBs."""
    for coll in list(bpy.data.collections):
        if coll.name.startswith("glTF_not_exported"):
            for o in list(coll.objects):
                bpy.data.objects.remove(o, do_unlink=True)
            bpy.data.collections.remove(coll)


def clear_stage():
    """Remove everything except the hidden prototype collection."""
    coll = bpy.context.scene.collection
    for o in list(coll.objects):
        bpy.data.objects.remove(o, do_unlink=True)
    purge_helpers()
    # lights / cameras left without users
    for c in (bpy.data.lights, bpy.data.cameras, bpy.data.meshes, bpy.data.curves):
        for item in list(c):
            if item.users == 0:
                c.remove(item)


def make_mat(name, color, rough=0.9, emit=0.0, metal=0.0):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    b = m.node_tree.nodes["Principled BSDF"]
    b.inputs["Base Color"].default_value = (color[0], color[1], color[2], 1.0)
    b.inputs["Roughness"].default_value = rough
    b.inputs["Metallic"].default_value = metal
    if emit > 0:
        b.inputs["Emission Color"].default_value = (color[0], color[1], color[2], 1.0)
        b.inputs["Emission Strength"].default_value = emit
    return m


def add_ground(z, color=(0.74, 0.77, 0.82), size=900.0):
    me = bpy.data.meshes.new("ground")
    h = size / 2.0
    me.from_pydata([(-h, -h, z), (h, -h, z), (h, h, z), (-h, h, z)], [], [(0, 1, 2, 3)])
    me.update()
    me.materials.append(make_mat("stage_ground", color, rough=0.95))
    o = bpy.data.objects.new("ground", me)
    bpy.context.scene.collection.objects.link(o)
    return o


def setup_world(color=(0.55, 0.66, 0.86), strength=0.85):
    w = bpy.data.worlds.get("RenderWorld") or bpy.data.worlds.new("RenderWorld")
    w.use_nodes = True
    bg = w.node_tree.nodes.get("Background")
    bg.inputs[0].default_value = (color[0], color[1], color[2], 1.0)
    bg.inputs[1].default_value = strength
    bpy.context.scene.world = w


def add_sun(name, rot_deg, energy, color=(1.0, 1.0, 1.0), angle_deg=6.0):
    d = bpy.data.lights.new(name, "SUN")
    d.energy = energy
    d.color = color
    d.angle = math.radians(angle_deg)
    o = bpy.data.objects.new(name, d)
    o.rotation_euler = [math.radians(a) for a in rot_deg]
    bpy.context.scene.collection.objects.link(o)
    return o


def add_point(name, loc, energy, color=(1.0, 0.9, 0.75), radius=0.4):
    d = bpy.data.lights.new(name, "POINT")
    d.energy = energy
    d.color = color
    d.shadow_soft_size = radius
    o = bpy.data.objects.new(name, d)
    o.location = loc
    bpy.context.scene.collection.objects.link(o)
    return o


def add_camera(res_x, res_y):
    cd = bpy.data.cameras.new("Cam")
    cam = bpy.data.objects.new("Cam", cd)
    bpy.context.scene.collection.objects.link(cam)
    bpy.context.scene.camera = cam
    cd.clip_start = 0.1
    cd.clip_end = 600.0
    return cam


def view_basis(direction):
    d = Vector(direction).normalized()
    q = d.to_track_quat("Z", "Y")
    r = q.to_matrix()
    return d, q, r @ Vector((1, 0, 0)), r @ Vector((0, 1, 0))


def frame_ortho(cam, mn, mx, direction, res_x, res_y, margin=1.12):
    d, q, right, up = view_basis(direction)
    xs, ys = [], []
    for ix in (mn.x, mx.x):
        for iy in (mn.y, mx.y):
            for iz in (mn.z, mx.z):
                v = Vector((ix, iy, iz))
                xs.append(v.dot(right))
                ys.append(v.dot(up))
    ex, ey = max(xs) - min(xs), max(ys) - min(ys)
    cx, cy = (max(xs) + min(xs)) / 2.0, (max(ys) + min(ys)) / 2.0
    aspect = res_x / float(res_y)
    cam.data.type = "ORTHO"
    cam.data.ortho_scale = max(ex, ey * aspect) * margin
    cam.location = right * cx + up * cy + d * 180.0
    cam.rotation_euler = q.to_euler()


def frame_persp(cam, target, eye, lens=42.0, res_x=1200, res_y=675):
    cam.data.type = "PERSP"
    cam.data.lens = lens
    cam.data.sensor_width = 36.0
    cam.data.sensor_fit = "HORIZONTAL"
    cam.location = Vector(eye)
    d = (Vector(target) - Vector(eye)).normalized()
    # camera looks along its local -Z
    cam.rotation_euler = d.to_track_quat("-Z", "Y").to_euler()


def configure_render(res_x, res_y, samples=12, denoise=False):
    s = bpy.context.scene
    s.render.engine = "CYCLES"
    s.cycles.device = "CPU"
    s.cycles.samples = samples
    s.cycles.use_adaptive_sampling = True
    s.cycles.adaptive_threshold = 0.09
    s.cycles.max_bounces = 2
    s.cycles.diffuse_bounces = 1
    s.cycles.glossy_bounces = 1
    s.cycles.transmission_bounces = 1
    s.cycles.transparent_max_bounces = 3
    s.cycles.caustics_reflective = False
    s.cycles.caustics_refractive = False
    if denoise:
        try:
            s.cycles.use_denoising = True
            s.cycles.denoiser = "OPENIMAGEDENOISE"
        except Exception as exc:  # pragma: no cover - depends on build
            log("denoise unavailable:", exc)
            s.cycles.use_denoising = False
    else:
        s.cycles.use_denoising = False
    if os.environ.get("KT_FAST") == "1":
        res_x, res_y, samples = max(2, res_x // 2), max(2, res_y // 2), max(6, samples // 3)
        s.cycles.samples = samples
    s.render.resolution_x = res_x
    s.render.resolution_y = res_y
    s.render.resolution_percentage = 100
    s.render.image_settings.file_format = "PNG"
    s.render.image_settings.color_mode = "RGB"
    s.render.image_settings.compression = 55
    s.view_settings.view_transform = "Standard"
    s.view_settings.look = "None"
    s.view_settings.exposure = 0.0
    s.view_settings.gamma = 1.0
    s.render.film_transparent = False
    s.render.use_file_extension = True
    s.render.image_settings.color_depth = "8"


def render_to(path, fmt=None, quality=None):
    s = bpy.context.scene
    if fmt:
        s.render.image_settings.file_format = fmt
    if quality is not None:
        s.render.image_settings.quality = quality
    s.render.filepath = path
    t0 = time.time()
    bpy.ops.render.render(write_still=True)
    log("rendered %s (%.1fs)" % (os.path.relpath(path, ROOT), time.time() - t0))


# --------------------------------------------------------------------------- #
#  prototypes and placement
# --------------------------------------------------------------------------- #
def load_proto(name):
    """Import one GLB once, keep its mesh data in LIB, return [(mesh, matrix)]."""
    if name in LIB:
        return LIB[name]
    path = os.path.join(SRC, name + ".glb")
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=path)
    new = [o for o in bpy.data.objects if o not in before]
    items = []
    for o in new:
        hidden_helper = any(c.name == "glTF_not_exported" for c in o.users_collection)
        if o.type == "MESH" and not hidden_helper:
            items.append((o.data, o.matrix_world.copy()))
        for c in list(o.users_collection):
            c.objects.unlink(o)
        LIB_COLL.objects.link(o)
    LIB[name] = items
    return items


def place(name, loc=(0, 0, 0), rot_z=0.0, scale=1.0, collection=None):
    items = load_proto(name)
    M = (Matrix.Translation(Vector(loc)) @ Matrix.Rotation(rot_z, 4, "Z")
         @ Matrix.Scale(scale, 4))
    coll = collection or bpy.context.scene.collection
    out = []
    for data, local in items:
        o = bpy.data.objects.new(name, data)
        o.matrix_world = M @ local
        coll.objects.link(o)
        out.append(o)
    return out


def world_bbox(objs):
    mn = Vector((1e9, 1e9, 1e9))
    mx = Vector((-1e9, -1e9, -1e9))
    for o in objs:
        if o.type != "MESH":
            continue
        for c in o.bound_box:
            p = o.matrix_world @ Vector(c)
            mn.x = min(mn.x, p.x)
            mn.y = min(mn.y, p.y)
            mn.z = min(mn.z, p.z)
            mx.x = max(mx.x, p.x)
            mx.y = max(mx.y, p.y)
            mx.z = max(mx.z, p.z)
    return mn, mx


def reset_anim(objs):
    for o in objs:
        if o.type == "ARMATURE":
            o.animation_data_clear()
            for pb in o.pose.bones:
                pb.location = (0, 0, 0)
                pb.rotation_quaternion = (1, 0, 0, 0)
                pb.rotation_euler = (0, 0, 0)
                pb.scale = (1, 1, 1)
    bpy.context.scene.frame_set(1)
    bpy.context.view_layer.update()


def import_fresh(name):
    before = set(bpy.data.objects)
    acts_before = set(bpy.data.actions)
    bpy.ops.import_scene.gltf(filepath=os.path.join(SRC, name + ".glb"))
    new = [o for o in bpy.data.objects if o not in before
           and not any(c.name == "glTF_not_exported" for c in o.users_collection)]
    acts = {}
    for a in bpy.data.actions:
        if a not in acts_before:
            acts[a.name.split(".")[0]] = a
    purge_helpers()
    reset_anim(new)
    return new, acts


def apply_pose(objs, acts, action_name, frame):
    arm = next((o for o in objs if o.type == "ARMATURE"), None)
    if not arm or action_name not in acts:
        log("pose skipped", action_name)
        return
    if arm.animation_data is None:
        arm.animation_data_create()
    act = acts[action_name]
    arm.animation_data.action = act
    try:
        if hasattr(arm.animation_data, "action_slot") and act.slots:
            arm.animation_data.action_slot = act.slots[0]
    except Exception as exc:
        log("slot assign:", exc)
    bpy.context.scene.frame_set(int(frame))
    bpy.context.view_layer.update()


# --------------------------------------------------------------------------- #
#  per-model previews
# --------------------------------------------------------------------------- #
STUDIO_GROUND = {
    "road": (0.40, 0.49, 0.43),
    "building": (0.70, 0.73, 0.78),
    "vehicle": (0.70, 0.74, 0.80),
    "prop": (0.70, 0.74, 0.80),
    "passenger": (0.60, 0.68, 0.78),
    "ring": (0.42, 0.47, 0.55),
}


def category(name):
    if name.startswith("road_") or name in ("block_sidewalk",):
        return "road"
    if name.startswith("building_") or name.startswith("lm_") or name == "garage":
        return "building"
    if name.startswith("passenger_"):
        return "passenger"
    if name in ("pickup_ring", "arrow_3d"):
        return "ring"
    if name in ("taxi", "taxi_lod1") or name.startswith("car_") or name == "bus":
        return "vehicle"
    return "prop"


def studio(mn, mx, ground_color, res=(560, 420), samples=12):
    add_ground(min(0.0, mn.z) - 0.006, ground_color)
    setup_world((0.55, 0.66, 0.86), 0.70)
    add_sun("key", (50, 0, -32), 2.7, (1.0, 0.96, 0.90), 8.0)
    add_sun("fill", (56, 0, 132), 0.8, (0.72, 0.84, 1.0), 25.0)
    configure_render(res[0], res[1], samples)


def render_model_preview(name):
    clear_stage()
    objs = place(name)
    reset_anim(objs)
    mn, mx = world_bbox(objs)
    cat = category(name)
    studio(mn, mx, STUDIO_GROUND[cat])
    cam = add_camera(560, 420)
    direction = (0.78, -1.0, 0.58)
    if name == "pickup_ring":
        direction = (0.45, -1.0, 0.85)
    margin = 1.14
    if cat == "road":
        margin = 1.06
    frame_ortho(cam, mn, mx, direction, 560, 420, margin)
    render_to(os.path.join(OUT, name + ".png"))


def render_taxi_orthos():
    for suffix, direction, res in (
        ("front", (0.0, -1.0, 0.06), (720, 520)),
        ("side", (1.0, -0.015, 0.06), (720, 520)),
        ("top", (0.0, -0.001, 1.0), (720, 520)),
    ):
        clear_stage()
        objs = place("taxi")
        mn, mx = world_bbox(objs)
        studio(mn, mx, (0.72, 0.76, 0.82), res=res, samples=14)
        cam = add_camera(res[0], res[1])
        frame_ortho(cam, mn, mx, direction, res[0], res[1], 1.10)
        render_to(os.path.join(OUT, "taxi_%s.png" % suffix))


def render_passenger_preview(name):
    """3/4 preview in rest pose (models list) + handled by pose renders below."""
    render_model_preview(name)


POSE_SHOTS = [
    ("passenger_a", "Wave", 14, "passenger_a_wave.png", (0.55, -1.0, 0.35)),
    ("passenger_b", "Walk", 14, "passenger_b_walk.png", (0.9, -0.8, 0.35)),
    ("passenger_c", "Enter", 14, "passenger_c_enter.png", (0.7, -1.0, 0.35)),
    ("passenger_d", "Idle", 20, "passenger_d_idle.png", (0.6, -1.0, 0.35)),
    ("passenger_e", "Cheer", 12, "passenger_e_cheer.png", (0.6, -1.0, 0.35)),
    ("passenger_f", "Wave", 26, "passenger_f_wave.png", (-0.6, -1.0, 0.35)),
]


def render_pose(shot):
    name, action, frame, filename, direction = shot
    clear_stage()
    objs, acts = import_fresh(name)
    mn, mx = world_bbox(objs)
    # floor + slightly bigger model in frame (person only)
    studio(mn, mx, STUDIO_GROUND["passenger"], res=(560, 640), samples=16)
    cam = add_camera(560, 640)
    # pose, then frame with a fixed generous box so raised arms are not clipped
    apply_pose(objs, acts, action, frame)
    pad_mn = Vector((mn.x - 0.35, mn.y - 0.35, mn.z - 0.02))
    pad_mx = Vector((mx.x + 0.35, mx.y + 0.35, mx.z + 0.38))
    frame_ortho(cam, pad_mn, pad_mx, direction, 560, 640, 1.05)
    render_to(os.path.join(OUT, filename))


# --------------------------------------------------------------------------- #
#  garage scene (menu backdrop)
# --------------------------------------------------------------------------- #
def render_garage_scene():
    clear_stage()
    add_ground(-0.01, (0.36, 0.42, 0.50), 200.0)
    setup_world((0.20, 0.28, 0.44), 0.9)
    add_sun("key", (48, 0, -28), 3.0, (1.0, 0.93, 0.82), 10.0)
    add_sun("fill", (58, 0, 140), 0.9, (0.65, 0.78, 1.0), 30.0)
    place("garage", (0, 0, 0), 0)
    # taxi parked in front of the open bay, facing the camera-left 3/4
    place("taxi", (0.4, -6.3, 0.0), math.radians(162))
    place("cone", (4.2, -5.4, 0.0), 0.3)
    place("cone", (4.9, -5.9, 0.0), 1.1)
    place("barrier", (-4.9, -5.2, 0.0), math.radians(12))
    place("taxi_stand", (5.4, -2.4, 0.0), math.radians(90))
    configure_render(960, 540, 24, False)
    cam = add_camera(960, 540)
    frame_persp(cam, (0.2, -1.6, 2.2), (7.6, -15.6, 5.2), lens=30.0)
    render_to(os.path.join(OUT, "garage_scene.png"))
    # transparent PNG for the React menu backdrop
    bpy.context.scene.render.film_transparent = True
    bpy.context.scene.render.image_settings.color_mode = "RGBA"
    configure_render(800, 450, 14, False)
    bpy.context.scene.render.film_transparent = True
    bpy.context.scene.render.image_settings.color_mode = "RGBA"
    render_to(os.path.join(OUT, "garage_backdrop.png"))


# --------------------------------------------------------------------------- #
#  city diorama from CITY_1
# --------------------------------------------------------------------------- #
DIRS = [(0, -1), (1, 0), (0, 1), (-1, 0)]  # N E S W in grid coords (row, col)
CANON = {"straight": 0b0101, "corner": 0b0110, "t": 0b1110, "cross": 0b1111}


def rotate_mask(mask, k):
    out = 0
    for d in range(4):
        if mask & (1 << d):
            out |= 1 << ((d + k) % 4)
    return out


def road_variant(mask):
    for kind, cm in CANON.items():
        for k in range(4):
            if rotate_mask(cm, k) == mask:
                return kind, k
    if bin(mask).count("1") <= 1:
        return "straight", (1 if mask & 0b1010 else 0)
    return "cross", 0


def city_cell(r, c):
    if 0 <= r < 12 and 0 <= c < 12:
        return CITY_1[r][c]
    return "B"


def city_tiles():
    """Yield (row, col, kind, rot_k) for every road tile + data for blocks."""
    out = []
    for r in range(12):
        for c in range(12):
            ch = CITY_1[r][c]
            x = (c - 5.5) * 10.0
            y = (5.5 - r) * 10.0  # north (row 0) = +Y in Blender
            if ch == "R":
                mask = 0
                for d, (dr, dc) in enumerate(DIRS):
                    if city_cell(r + dr, c + dc) == "R":
                        mask |= 1 << d
                kind, k = road_variant(mask)
                out.append((r, c, ch, x, y, kind, k))
            else:
                out.append((r, c, ch, x, y, None, 0))
    return out


def build_city_instance():
    """Build the diorama objects into the current scene collection."""
    base = 0.10  # road/block lift: asphalt top at z=0.10, sidewalk top at 0.26
    tiles = city_tiles()
    traffic_spots = []
    for r, c, ch, x, y, kind, k in tiles:
        if ch == "R":
            place("road_" + kind, (x, y, base), k * math.pi / 2.0)
            # count road neighbours for junction decoration
            nb = sum(1 for dr, dc in DIRS if city_cell(r + dr, c + dc) == "R")
            if nb >= 3:
                traffic_spots.append((r, c, nb))
            continue
        place("block_sidewalk", (x, y, base))
        top = base + 0.16
        if ch.isdigit():
            # second half of the 2-tile landmark footprint: paved plaza with greenery
            place("tree_round" if int(ch) % 2 else "tree", (x + 1.4, y + 1.2, top), 0.75)
            place("street_lamp", (x - 4.25, y + 4.25, top), 0.0)
            place("bench", (x + 2.4, y - 2.2, top), math.radians(90))
            continue
        if ch == "B":
            bname = BUILDINGS[(r * 5 + c * 3 + (r * c) % 4) % len(BUILDINGS)]
            rot = ((r * 3 + c * 7) % 4) * (math.pi / 2.0)
            place(bname, (x, y, top), rot)
            # street furniture on the 1 m sidewalk border of the block
            h = (r * 131 + c * 57) % 100
            if (r + c) % 2 == 0:
                place("street_lamp", (x - 4.25, y - 4.25, top), 0)
            else:
                place("street_lamp", (x + 4.25, y + 4.25, top), math.pi)
            if h < 22:
                place("hydrant", (x + 4.35, y - 2.2, top), 0.3)
            elif h < 44:
                place("trash_bin", (x - 4.4, y + 1.6, top), 0.5)
            elif h < 62:
                place("mailbox", (x + 2.4, y + 4.35, top), 0.0)
            elif h < 82:
                place("bench", (x - 4.25, y + 0.4, top), math.radians(-90))
            elif h < 92:
                place("tree", (x + 4.3, y + 3.2, top), 0.8)
            else:
                place("cone", (x - 4.2, y - 2.6, top), 0.4)
        elif ch == "P":
            place("tree", (x - 2.4, y - 2.2, top), 0.3)
            place("tree", (x + 2.3, y - 1.6, top), 1.9)
            place("tree_round", (x - 1.9, y + 2.4, top), 0.7)
            place("tree_round", (x + 2.6, y + 2.6, top), 2.3)
            place("tree", (x + 0.2, y + 0.4, top), 3.1, 0.85)
            place("bench", (x - 0.4, y + 3.9, top), math.pi)
            place("bench", (x + 0.4, y - 3.85, top), 0.0)
            place("street_lamp", (x - 4.25, y - 4.25, top), 0.0)
            place("street_lamp", (x + 4.25, y + 4.25, top), math.pi)
            place("trash_bin", (x + 3.9, y + 0.9, top), 0.0)
        elif ch == "L":
            nxt = CITY_1[r][c + 1] if c + 1 < len(CITY_1[r]) else ""
            lm = LANDMARKS.get("L" + nxt)
            if not lm:
                continue
            # rotate the front towards an adjacent road
            rot = None
            for d, (dr, dc) in enumerate(DIRS):
                nr, nc = r + dr, c + dc
                if 0 <= nr < 12 and 0 <= nc < 12 and CITY_1[nr][nc] == "R":
                    # N -> 180, E -> +90, S -> 0, W -> -90
                    rot = [math.pi, math.pi / 2.0, 0.0, -math.pi / 2.0][d]
                    break
            if rot is None:
                rot = 0.0
            place(lm, (x, y, top), rot)
            # landmark forecourt props
            place("street_lamp", (x - 4.3, y - 4.3, top), 0.0)
            place("street_lamp", (x + 4.3, y + 4.3, top), math.pi)
            if lm in ("lm_hotel", "lm_palace", "lm_mall"):
                place("taxi_stand", (x + 4.1, y - 2.6, top), math.radians(90))
                place("hydrant", (x - 4.3, y + 2.4, top), 0.0)
            if lm == "lm_station":
                place("bus_stop", (x + 2.0, y - 4.15, top), 0.0)
                place("trash_bin", (x - 3.6, y - 4.2, top), 0.0)
            if lm == "lm_stadium":
                place("bench", (x - 4.3, y - 0.6, top), math.radians(-90))
                place("barrier", (x + 4.25, y - 2.2, top), math.radians(90))
            if lm == "lm_fountain":
                place("tree_round", (x - 3.6, y - 3.5, top), 0.4)
                place("tree_round", (x + 3.6, y + 3.4, top), 1.4)
                place("bench", (x - 3.9, y + 2.0, top), math.radians(-90))
                place("bench", (x + 3.9, y - 2.0, top), math.radians(90))
    # traffic lights + a few cars on the streets
    for i, (r, c, nb) in enumerate(traffic_spots):
        x = (c - 5.5) * 10.0
        y = (5.5 - r) * 10.0
        # corners slightly outside the junction; arms point over the lanes
        place("traffic_light", (x + 4.2, y + 4.2, 0.26), math.radians(135 + (i % 2) * 90))
        j = (i + 1) % max(1, len(traffic_spots))
        r2, c2, _ = traffic_spots[j]
        x2, y2 = (c2 - 5.5) * 10.0, (5.5 - r2) * 10.0
        place("traffic_light", (x2 - 4.2, y2 - 4.2, 0.26), math.radians(-45 + (i % 3) * 90))
    # street cars, parked taxi, bus & a cone or two on the asphalt
    place("taxi", (-15.0, 55.0, 0.10), math.radians(180))       # heading north on the west road
    place("taxi", (15.0, -15.0, 0.10), 0.0)                     # heading south on the east road
    place("bus", (-25.0, 5.0, 0.10), math.radians(-90))         # east-west avenue
    place("car_sedan", (5.0, -5.0, 0.10), math.radians(90))
    place("car_hatch", (-35.0, 5.0, 0.10), math.radians(90 + 180))
    place("car_van", (24.7, 35.0, 0.10), 0.0)
    place("car_pickup", (-14.3, -35.0, 0.10), math.radians(180))
    place("bus_stop", (10.4, 59.0, 0.26), math.radians(180))
    place("taxi_stand", (19.6, 46.0, 0.26), 0.0)


def render_city():
    clear_stage()
    add_ground(-0.02, (0.33, 0.42, 0.36), 600.0)
    setup_world((0.50, 0.64, 0.88), 0.80)
    add_sun("key", (46, 0, -35), 2.3, (1.0, 0.94, 0.84), 6.0)
    add_sun("fill", (58, 0, 135), 0.65, (0.70, 0.82, 1.0), 30.0)
    build_city_instance()
    configure_render(1280, 800, 26, False)
    cam = add_camera(1280, 800)
    # 3/4 isometric-ish city view, north at the top-left
    mn = Vector((-60.0, -60.0, 0.0))
    mx = Vector((60.0, 60.0, 16.0))
    frame_ortho(cam, mn, mx, (0.62, -0.78, 0.95), 1280, 800, 1.05)
    render_to(os.path.join(OUT, "city.png"))


# --------------------------------------------------------------------------- #
#  cover (public/games/taxi.webp)
# --------------------------------------------------------------------------- #
def render_cover():
    clear_stage()
    add_ground(-0.01, (0.58, 0.66, 0.78), 400.0)
    setup_world((0.50, 0.66, 0.92), 1.0)
    add_sun("key", (46, 0, -36), 3.9, (1.0, 0.93, 0.82), 3.5)
    add_sun("fill", (56, 0, 132), 1.0, (0.72, 0.84, 1.0), 25.0)
    top = 0.26
    # a three-tile east-west street with a north row of blocks behind it
    for x in (-10.0, 0.0, 10.0):
        place("road_straight", (x, 1.5, 0.10), math.pi / 2.0)
    # north blocks (their front edge at y = 6.5)
    place("block_sidewalk", (-11.5, 11.6, 0.10), 0.0)
    place("block_sidewalk", (0.0, 11.6, 0.10), 0.0)
    place("block_sidewalk", (11.5, 11.6, 0.10), 0.0)
    # skyline: hotel (left), palace (centre, the hero landmark), apartments (right)
    place("lm_hotel", (-10.2, 11.8, top), 0.0)
    place("lm_palace", (0.9, 12.4, top), 0.0)
    place("building_b", (9.6, 11.6, top), 0.0)
    place("building_d", (15.2, 12.2, top), 0.0)
    place("tree", (-5.1, 6.9, top), 0.4)
    place("tree", (6.0, 6.8, top), 2.0)
    place("tree_round", (-2.9, 7.0, top), 1.2)
    place("hydrant", (-4.4, 5.25, top), 0.0)
    place("street_lamp", (-3.6, 6.9, top), 0.0)
    place("street_lamp", (3.9, 6.9, top), math.pi)
    place("trash_bin", (5.15, 6.95, top), 0.0)
    place("hydrant", (5.65, 5.45, top), 0.0)
    place("bench", (7.4, 6.9, top), math.pi)
    # passengers hailing a cab on the north sidewalk
    place("pickup_ring", (-1.5, 5.55, top + 0.05), 0.0, 0.96)
    p_objs, p_acts = import_fresh("passenger_a")
    M = Matrix.Translation(Vector((-1.5, 5.55, top))) @ Matrix.Rotation(math.radians(8), 4, "Z")
    for o in p_objs:
        if o.parent is None:
            o.matrix_world = M @ o.matrix_world
    apply_pose(p_objs, p_acts, "Wave", 14)
    p2, a2 = import_fresh("passenger_e")
    M2 = Matrix.Translation(Vector((1.7, 5.7, top))) @ Matrix.Rotation(math.radians(-12), 4, "Z")
    for o in p2:
        if o.parent is None:
            o.matrix_world = M2 @ o.matrix_world
    apply_pose(p2, a2, "Cheer", 12)
    # traffic on the street
    place("taxi", (-1.2, 1.9, 0.10), math.radians(-14))
    place("car_sedan", (-7.4, 0.0, 0.10), math.radians(90))
    place("bus", (6.4, 3.25, 0.10), math.radians(-90), 0.80)
    place("cone", (-3.9, 0.6, 0.10), 0.5)
    place("cone", (-4.5, 0.2, 0.10), 1.3)
    place("barrier", (3.0, 5.6, top), math.pi)
    # camera + 3D title panel
    target = Vector((0.4, 3.6, 2.7))
    eye = Vector((5.4, -11.2, 5.6))
    lens = 33.0
    cam = add_camera(1200, 675)
    frame_persp(cam, target, eye, lens=lens, res_x=1200, res_y=675)
    place_title(cam, target)
    configure_render(1200, 675, 34, False)
    os.makedirs(os.path.dirname(COVER), exist_ok=True)
    render_to(COVER, fmt="WEBP", quality=93)
    import shutil
    shutil.copyfile(COVER, os.path.join(OUT, "cover.webp"))


def make_text(name, body, size, mat, extrude=0.10, bevel=0.015):
    cu = bpy.data.curves.new(name, "FONT")
    cu.body = body
    cu.size = size
    cu.extrude = extrude
    cu.bevel_depth = bevel
    cu.bevel_resolution = 2
    cu.align_x = "CENTER"
    cu.align_y = "CENTER"
    cu.space_character = 1.05
    cu.materials.append(mat)
    o = bpy.data.objects.new(name, cu)
    bpy.context.scene.collection.objects.link(o)
    return o


def make_panel(name, w, h, mat, radius=0.22, seg=6):
    """Rounded rectangle in the local XY plane (used as the title plate)."""
    pts = []
    r = radius
    corners = [(w / 2 - r, h / 2 - r, 0.0), (-w / 2 + r, h / 2 - r, 90.0),
               (-w / 2 + r, -h / 2 + r, 180.0), (w / 2 - r, -h / 2 + r, 270.0)]
    for cx, cy, a0 in corners:
        for i in range(seg + 1):
            a = math.radians(a0 + 90.0 * i / seg)
            pts.append((cx + math.cos(a) * r, cy + math.sin(a) * r, 0.0))
    n = len(pts)
    verts = pts + [(p[0], p[1], 0.12) for p in pts]
    faces = [tuple(reversed(range(n))), tuple(range(n, 2 * n))]
    for i in range(n):
        j = (i + 1) % n
        faces.append((i, j, n + j, n + i))
    me = bpy.data.meshes.new(name)
    me.from_pydata(verts, [], faces)
    me.update()
    me.materials.append(mat)
    o = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(o)
    return o


def place_title(cam, target):
    """Camera-facing logo panel with extruded gold 'KING TAXI' lettering."""
    d, q, right, up = view_basis(cam.location - Vector(target))
    base = Vector(target) + d * 2.4
    rot = q.to_matrix().to_4x4()
    gold = make_mat("title_gold", (1.0, 0.72, 0.06), rough=0.35, emit=0.45)
    navy = make_mat("title_navy", (0.035, 0.055, 0.12), rough=0.55, emit=0.08)
    pale = make_mat("title_pale", (1.0, 0.96, 0.86), rough=0.5, emit=0.25)
    shadow = make_mat("title_shadow", (0.02, 0.03, 0.07), rough=0.7)

    def put(o, pos, rot_deg=0.0, scale=1.0):
        R = rot @ Matrix.Rotation(math.radians(rot_deg), 4, "Z")
        o.matrix_world = Matrix.Translation(pos) @ R @ Matrix.Scale(scale, 4)

    centre = base + right * (-2.10) + up * 2.40
    # plate: thin gold rim behind a navy rounded panel
    rim = make_panel("title_rim", 8.20, 2.42, gold, radius=0.28)
    put(rim, centre - d * 0.10)
    plate = make_panel("title_plate", 8.00, 2.22, navy, radius=0.22)
    put(plate, centre + d * 0.02)
    # lettering floats slightly in front of the plate with a dark 3D shadow
    sh = make_text("title_sh", "KING TAXI", 1.22, shadow, extrude=0.05, bevel=0.004)
    put(sh, centre - right * 0.05 + up * 0.24 - d * 0.02 + Vector((0, 0, -0.09)))
    sh2 = make_text("title_sh2", "KING TAXI", 1.22, shadow, extrude=0.05, bevel=0.004)
    put(sh2, centre + right * 0.05 + up * 0.24 - d * 0.02 + Vector((0, 0, 0.09)))
    front = make_text("title_front", "KING TAXI", 1.22, gold, extrude=0.07, bevel=0.012)
    put(front, centre + up * 0.24 + d * 0.14)
    tag = make_text("title_tag", "ARCADE CITY DRIVER", 0.26, pale, extrude=0.035, bevel=0.004)
    put(tag, centre - up * 0.66 + d * 0.215)
    # small checker squares either side of the tag line
    for s in (-1, 1):
        for k in range(3):
            b = bpy.data.meshes.new("chk_title")
            b.from_pydata([(-0.085, -0.085, 0), (0.085, -0.085, 0), (0.085, 0.085, 0), (-0.085, 0.085, 0)], [], [(0, 1, 2, 3)])
            b.materials.append(gold if k % 2 == 0 else pale)
            o = bpy.data.objects.new("chk_title", b)
            bpy.context.scene.collection.objects.link(o)
            put(o, centre + right * (s * (1.58 + k * 0.20)) - up * 0.66 + d * 0.175)


# --------------------------------------------------------------------------- #
#  main
# --------------------------------------------------------------------------- #
def main():
    os.makedirs(OUT, exist_ok=True)
    os.makedirs(os.path.dirname(COVER), exist_ok=True)
    args = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    want = set(args)
    everything = not want
    init_scene()
    t0 = time.time()
    # one preview per GLB (or just the requested ones)
    model_names = [a for a in args if a in MODELS]
    if everything or "models" in want:
        model_names = list(MODELS)
    for i, name in enumerate(model_names):
        render_model_preview(name)
        log("model %d/%d %s" % (i + 1, len(model_names), name))
    if everything or "orthos" in want:
        render_taxi_orthos()
    if everything or "poses" in want:
        for shot in POSE_SHOTS:
            render_pose(shot)
    if everything or "garage" in want:
        render_garage_scene()
    if everything or "city" in want:
        render_city()
    if everything or "cover" in want:
        render_cover()
    log("DONE in %.1fs" % (time.time() - t0))


if __name__ == "__main__":
    main()
