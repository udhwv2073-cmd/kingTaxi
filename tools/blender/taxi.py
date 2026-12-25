"""King Taxi - procedural low-poly model kit for Blender (headless).

Run from the repo root:
    blender -b --factory-startup --python tools/blender/taxi.py
    blender -b --factory-startup --python tools/blender/taxi.py -- taxi bus
Outputs public/models/taxi/<name>.glb

Conventions (chapter 11 of the build manual):
  * meters, origin (0,0,0) on the ground at the centre of the model
  * Blender Z up, vehicles face -Y  ->  after glTF export (+Y up) they face +Z
  * wheels are separate objects wheel_FL/FR/RL/RR rotating around local X
  * the car paint material name starts with "paint" (recoloured by the garage)
  * flat low-poly, Principled BSDF only, no textures, no external assets
"""
import bpy
import math
import os
import random
import sys
from mathutils import Matrix, Quaternion, Vector

try:
    HERE = os.path.dirname(os.path.abspath(__file__))
except NameError:
    HERE = os.getcwd()
ROOT = os.path.normpath(os.path.join(HERE, "..", ".."))
OUT = os.environ.get("KT_OUT", os.path.join(ROOT, "public", "models", "taxi"))
os.makedirs(OUT, exist_ok=True)

MATS = {}
RNG = random.Random(7)


# --------------------------------------------------------------------------- #
#  scene helpers
# --------------------------------------------------------------------------- #
def wipe():
    for o in list(bpy.data.objects):
        bpy.data.objects.remove(o, do_unlink=True)
    for coll in (bpy.data.meshes, bpy.data.armatures, bpy.data.cameras,
                 bpy.data.lights, bpy.data.curves, bpy.data.actions):
        for item in list(coll):
            if item.users == 0 or coll in (bpy.data.actions, bpy.data.curves):
                try:
                    coll.remove(item)
                except Exception:
                    pass
    for m in list(bpy.data.materials):
        if m.users == 0:
            try:
                bpy.data.materials.remove(m)
            except Exception:
                pass
    MATS.clear()


def mat(name, hexrgb, rough=0.9, emit=0.0, metal=0.0, alpha=1.0):
    key = (name, hexrgb, emit, round(alpha, 2))
    if key in MATS:
        try:
            if MATS[key].name in bpy.data.materials:
                return MATS[key]
        except ReferenceError:
            pass
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    b = m.node_tree.nodes["Principled BSDF"]
    rgb = (((hexrgb >> 16) & 255) / 255, ((hexrgb >> 8) & 255) / 255, (hexrgb & 255) / 255, 1)
    b.inputs["Base Color"].default_value = rgb
    b.inputs["Roughness"].default_value = rough
    b.inputs["Metallic"].default_value = metal
    if "Alpha" in b.inputs and alpha < 1.0:
        b.inputs["Alpha"].default_value = alpha
        for attr, val in (("blend_method", "BLEND"), ("surface_render_method", "BLENDED")):
            try:
                setattr(m, attr, val)
            except Exception:
                pass
    if emit:
        b.inputs["Emission Color"].default_value = rgb
        b.inputs["Emission Strength"].default_value = emit
    MATS[key] = m
    return m


def mesh_obj(name, verts, faces, material):
    me = bpy.data.meshes.new(name)
    me.from_pydata(verts, [], faces)
    me.update()
    o = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(o)
    if material is not None:
        if isinstance(material, (list, tuple)):
            for m in material:
                me.materials.append(m)
        else:
            me.materials.append(material)
    for p in me.polygons:
        p.use_smooth = False
    return o


def box(name, loc, dims, material, top=(1.0, 1.0), top_shift=0.0, shift_x=0.0):
    """Box centred at loc. top=(sx,sy) shrinks the top face; top_shift moves it along Y."""
    x, y, z = loc
    dx, dy, dz = dims[0] / 2, dims[1] / 2, dims[2] / 2
    tx, ty = dx * top[0], dy * top[1]
    v = [(x - dx, y - dy, z - dz), (x + dx, y - dy, z - dz), (x + dx, y + dy, z - dz), (x - dx, y + dy, z - dz),
         (x - tx + shift_x, y - ty + top_shift, z + dz), (x + tx + shift_x, y - ty + top_shift, z + dz),
         (x + tx + shift_x, y + ty + top_shift, z + dz), (x - tx + shift_x, y + ty + top_shift, z + dz)]
    f = [(0, 3, 2, 1), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)]
    return mesh_obj(name, v, f, material)


def cyl(name, loc, r, depth, material, axis="Z", n=12, r2=None):
    r2 = r if r2 is None else r2
    v, f = [], []
    for i in range(n):
        a = 2 * math.pi * i / n
        v.append((math.cos(a) * r, math.sin(a) * r, -depth / 2))
    for i in range(n):
        a = 2 * math.pi * i / n
        v.append((math.cos(a) * r2, math.sin(a) * r2, depth / 2))
    for i in range(n):
        j = (i + 1) % n
        f.append((i, j, n + j, n + i))
    f.append(tuple(reversed(range(n))))
    f.append(tuple(range(n, 2 * n)))
    if axis == "X":
        v = [(c, b, -a) for (a, b, c) in v]
    elif axis == "Y":
        v = [(a, c, -b) for (a, b, c) in v]
    v = [(a + loc[0], b + loc[1], c + loc[2]) for (a, b, c) in v]
    return mesh_obj(name, v, f, material)


def sphere(name, loc, rx, ry, rz, material, seg=8, rings=5):
    """Low-poly UV ellipsoid (outward winding)."""
    v, f = [], []
    for i in range(rings + 1):
        phi = math.pi * i / rings
        for j in range(seg):
            th = 2 * math.pi * j / seg
            v.append((loc[0] + rx * math.sin(phi) * math.cos(th),
                      loc[1] + ry * math.sin(phi) * math.sin(th),
                      loc[2] + rz * math.cos(phi)))
    for i in range(rings):
        for j in range(seg):
            a = i * seg + j
            b = i * seg + (j + 1) % seg
            c = (i + 1) * seg + (j + 1) % seg
            d = (i + 1) * seg + j
            if i == 0:
                f.append((a, d, c))
            elif i == rings - 1:
                f.append((a, d, b))
            else:
                f.append((a, d, c, b))
    o = mesh_obj(name, v, f, material)
    for p in o.data.polygons:
        p.use_smooth = True
    return o


def dome(name, loc, rx, ry, h, material, n=12, rings=4):
    """Half ellipsoid dome sitting on z=loc[2], with a flat bottom cap."""
    v, f = [], []
    for i in range(rings + 1):
        phi = (math.pi / 2) * i / rings
        for j in range(n):
            th = 2 * math.pi * j / n
            v.append((loc[0] + rx * math.cos(phi) * math.cos(th),
                      loc[1] + ry * math.cos(phi) * math.sin(th),
                      loc[2] + h * math.sin(phi)))
    for i in range(rings):
        for j in range(n):
            a = i * n + j
            b = i * n + (j + 1) % n
            c = (i + 1) * n + (j + 1) % n
            d = (i + 1) * n + j
            if i == rings - 1:
                f.append((a, d, c))
            else:
                f.append((a, d, c, b))
    f.append(tuple(reversed(range(n))))
    o = mesh_obj(name, v, f, material)
    for p in o.data.polygons:
        p.use_smooth = p.index != len(o.data.polygons) - 1
    return o


def gable(name, loc, w, d, h, material):
    """Triangular prism roof, ridge along Y, base on z=loc[2]."""
    x, y, z = loc
    hw, hd = w / 2, d / 2
    v = [(x - hw, y - hd, z), (x + hw, y - hd, z), (x, y - hd, z + h),
         (x - hw, y + hd, z), (x + hw, y + hd, z), (x, y + hd, z + h)]
    f = [(0, 1, 2), (3, 5, 4), (0, 2, 5, 3), (1, 4, 5, 2), (0, 3, 4, 1)]
    return mesh_obj(name, v, f, material)


def join(name, objs):
    objs = [o for o in objs if o]
    bpy.ops.object.select_all(action="DESELECT")
    for o in objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]
    bpy.ops.object.join()
    o = bpy.context.active_object
    o.name = name
    o.data.name = name
    return o


def set_origin(o, point):
    off = Vector(point) - o.location
    o.data.transform(Matrix.Translation(-off))
    o.location = Vector(point)


def parent_keep(child, parent):
    child.parent = parent
    child.matrix_parent_inverse = parent.matrix_world.inverted()


def text_mesh(name, body, size, material, loc, facing="front", extrude=0.025):
    """Flat extruded text mesh. front = faces -Y, back = faces +Y, x+ = faces +X, x- = faces -X."""
    cu = bpy.data.curves.new(name, "FONT")
    cu.body = body
    cu.size = size
    cu.extrude = extrude
    cu.resolution_u = 1
    cu.align_x = "CENTER"
    cu.align_y = "CENTER"
    ob = bpy.data.objects.new(name, cu)
    bpy.context.scene.collection.objects.link(ob)
    ob.location = loc
    rots = {"front": (math.pi / 2, 0, 0), "back": (math.pi / 2, 0, math.pi),
            "x+": (math.pi / 2, 0, math.pi / 2), "x-": (math.pi / 2, 0, -math.pi / 2)}
    ob.rotation_euler = rots[facing]
    bpy.ops.object.select_all(action="DESELECT")
    bpy.context.view_layer.objects.active = ob
    ob.select_set(True)
    bpy.ops.object.convert(target="MESH")
    ob = bpy.context.active_object
    ob.data.materials.append(material)
    bpy.ops.object.transform_apply(location=False, rotation=True, scale=True)
    for p in ob.data.polygons:
        p.use_smooth = False
    return ob


def export_model(name):
    bpy.ops.object.select_all(action="SELECT")
    path = os.path.join(OUT, name + ".glb")
    bpy.ops.export_scene.gltf(
        filepath=path, export_format="GLB", use_selection=True,
        export_apply=True, export_yup=True, export_animations=True,
        export_animation_mode="ACTIONS", export_force_sampling=True,
        export_skins=True, export_morph=False)
    print("EXPORTED", name, os.path.getsize(path), "bytes")


# --------------------------------------------------------------------------- #
#  vehicles
# --------------------------------------------------------------------------- #
FPS = 25


def wheel(name, loc, r=0.34, w=0.24, n=14):
    tire = cyl(name, loc, r, w, mat("tire", 0x1F2328), axis="X", n=n)
    hub = cyl(name + "_hub", (loc[0] + (0.012 if loc[0] > 0 else -0.012), loc[1], loc[2]),
              r * 0.56, w + 0.02, mat("hub", 0xC9CED6, rough=0.4, metal=0.6), axis="X", n=10)
    # 5 spoke marks so the rotation is clearly visible
    spokes = []
    for k in range(5):
        a = 2 * math.pi * k / 5
        spokes.append(box(name + "_s%d" % k,
                          (loc[0] + (0.03 if loc[0] > 0 else -0.03), loc[1] + math.cos(a) * r * 0.32,
                           loc[2] + math.sin(a) * r * 0.32),
                          (w * 0.3, 0.05, 0.05), mat("hub_dark", 0x6B7280, metal=0.4)))
    o = join(name, [tire, hub] + spokes)
    set_origin(o, loc)
    return o


def car(kind="taxi", color=0xF6C21B):
    """Low-poly car. kind: taxi | sedan | hatch | van | pickup."""
    P = {
        "taxi":   dict(L=4.4, W=1.82, wb=2.70, r=0.34, belt=0.92, roof=1.47, cab_y=0.05, cab_l=2.20, top=(0.80, 0.62), shift=0.18, glass_top=0.0),
        "sedan":  dict(L=4.4, W=1.82, wb=2.70, r=0.34, belt=0.90, roof=1.41, cab_y=0.02, cab_l=2.05, top=(0.80, 0.60), shift=0.16, glass_top=0.0),
        "hatch":  dict(L=3.8, W=1.75, wb=2.40, r=0.32, belt=0.88, roof=1.49, cab_y=0.28, cab_l=2.00, top=(0.82, 0.68), shift=0.10, glass_top=0.0),
        "van":    dict(L=4.9, W=1.95, wb=3.10, r=0.36, belt=0.95, roof=2.00, cab_y=0.15, cab_l=3.90, top=(0.88, 0.84), shift=0.25, glass_top=1.56),
        "pickup": dict(L=5.2, W=1.90, wb=3.20, r=0.38, belt=0.95, roof=1.50, cab_y=-0.55, cab_l=1.90, top=(0.82, 0.62), shift=0.10, glass_top=0.0),
    }[kind]
    L, W, wb, r, belt, roof = P["L"], P["W"], P["wb"], P["r"], P["belt"], P["roof"]
    cab_y, cab_l, (tsx, tsy), shift = P["cab_y"], P["cab_l"], P["top"], P["shift"]
    paint = mat("paint_" + kind, color, rough=0.45, metal=0.1)
    glass = mat("glass", 0x1E3A5F, rough=0.15, alpha=0.6)
    dark = mat("trim", 0x2B2F36)
    light_f = mat("headlight", 0xFFF6D5, emit=1.6)
    light_r = mat("taillight", 0xE11D2E, emit=1.3)
    plate = mat("plate", 0x11151B)
    parts = []

    # lower body (0.30 .. belt)
    parts.append(box("lower", (0, 0, (0.30 + belt) / 2), (W, L, belt - 0.30), paint))
    # shoulder line strip
    parts.append(box("shoulder", (0, 0, belt - 0.03), (W + 0.02, L - 0.08, 0.06), paint))

    # hood / trunk shaping
    if kind != "van":
        hood_len = (L / 2 - 0.15) + (cab_y - cab_l / 2 * tsy) if kind == "pickup" else 1.15
        if kind == "pickup":
            hood_len = 1.35
        parts.append(box("hood", (0, -L / 2 + 0.55, belt + 0.035), (W * 0.9, 1.25, 0.07), paint, top=(0.94, 1.0), top_shift=0.06))
        if kind in ("taxi", "sedan"):
            parts.append(box("trunk", (0, L / 2 - 0.56, belt + 0.03), (W * 0.9, 0.95, 0.06), paint, top=(0.94, 1.0)))

    # greenhouse
    g_top_z = P["glass_top"] if P["glass_top"] else roof - 0.05
    gh = g_top_z - belt
    cab_w = W * 0.90
    parts.append(box("cabin", (0, cab_y, belt + gh / 2), (cab_w, cab_l, gh),
                     glass, top=(tsx, tsy), top_shift=shift))
    top_y0 = cab_y - (cab_l / 2) * tsy + shift
    top_y1 = cab_y + (cab_l / 2) * tsy + shift
    bot_y0, bot_y1 = cab_y - cab_l / 2, cab_y + cab_l / 2

    if P["glass_top"]:
        # van: painted high roof continuing the tapered greenhouse
        upper = roof - g_top_z
        parts.append(box("van_upper", (0, (top_y0 + top_y1) / 2, g_top_z + upper / 2 - 0.03),
                         (cab_w * tsx, cab_l * tsy, upper + 0.06), paint, top=(0.97, 0.97)))
    # roof cap
    parts.append(box("roof", (0, (top_y0 + top_y1) / 2, roof - 0.03),
                     (cab_w * tsx * 0.97, cab_l * tsy * 0.97, 0.07), paint))
    # pillars (paint) along the greenhouse taper
    pil_h = roof - 0.03 - belt
    for s in (-1, 1):
        # A pillar (front slant)
        xb = s * cab_w / 2 * 0.985
        xt = s * cab_w / 2 * tsx * 0.985
        parts.append(box("pillar_a", (xb, bot_y0 + 0.07, belt + pil_h / 2), (0.075, 0.14, pil_h), paint,
                         top=(abs(xt / xb), 1.0), top_shift=(top_y0 + 0.08) - (bot_y0 + 0.07)))
        # C pillar (rear slant)
        parts.append(box("pillar_c", (xb, bot_y1 - 0.08, belt + pil_h / 2), (0.075, 0.16, pil_h), paint,
                         top=(abs(xt / xb), 1.0), top_shift=(top_y1 - 0.08) - (bot_y1 - 0.08)))
        # B pillar (vertical)
        bmb = bot_y0 + cab_l * 0.50
        bmt = cab_y + (bmb - cab_y) * tsy + shift
        parts.append(box("pillar_b", (xb, bmb, belt + pil_h / 2), (0.07, 0.11, pil_h), paint,
                         top=(abs(xt / xb), 1.0), top_shift=bmt - bmb))

    # door lines + handles
    n_doors = 2 if kind in ("hatch", "pickup") else (2 if kind == "van" else 4)
    line_ys = [bot_y0 + cab_l * 0.30, bot_y0 + cab_l * 0.72] if n_doors == 4 else [bot_y0 + cab_l * 0.52]
    for s in (-1, 1):
        for ly in line_ys:
            parts.append(box("door_line", (s * (W / 2 + 0.006), ly, belt - 0.30), (0.014, 0.035, belt - 0.42), dark))
        handle_ys = [ly - 0.25 for ly in line_ys]
        for hy in handle_ys:
            parts.append(box("handle", (s * (W / 2 + 0.02), hy, belt - 0.10), (0.035, 0.17, 0.04), dark))
        # wheel arches
        for wy in (-wb / 2, wb / 2):
            parts.append(box("arch", (s * (W / 2 + 0.004), wy, r + 0.22), (0.045, 0.90, 0.20), dark))
        # mirrors
        my = bot_y0 + 0.42 if kind != "van" else bot_y0 + 0.30
        parts.append(box("mirror", (s * (W / 2 + 0.10), my, belt + 0.10), (0.17, 0.10, 0.11), dark))

    # bumpers, grille, plate
    parts.append(box("bumper_f", (0, -L / 2 - 0.03, 0.44), (W * 0.98, 0.18, 0.22), dark))
    parts.append(box("bumper_r", (0, L / 2 + 0.03, 0.44), (W * 0.98, 0.18, 0.22), dark))
    parts.append(box("grille", (0, -L / 2 - 0.02, belt - 0.28), (W * 0.36, 0.06, 0.15), dark))
    parts.append(box("plate_f", (0, -L / 2 - 0.125, 0.47), (0.42, 0.03, 0.12), plate))
    parts.append(box("plate_r", (0, L / 2 + 0.125, 0.47), (0.42, 0.03, 0.12), plate))

    # lights
    tail_parts = []
    for s in (-1, 1):
        parts.append(box("head", (s * W * 0.34, -L / 2 - 0.015, belt - 0.20), (0.36, 0.06, 0.14), light_f))
        tail_parts.append(box("tail", (s * W * 0.36, L / 2 + 0.015, belt - 0.19), (0.32, 0.06, 0.13), light_r))
    # driver (head + shoulders), visible through the tinted glass
    parts.append(box("driver_torso", (0.34, cab_y + 0.12, belt + 0.22), (0.36, 0.24, 0.44),
                     mat("driver_shirt", 0x31506B)))
    parts.append(sphere("driver_head", (0.34, cab_y + 0.08, belt + 0.53), 0.11, 0.12, 0.13,
                        mat("driver_skin", 0xB98562), seg=8, rings=4))

    # taxi extras: checker band + roof sign
    if kind == "taxi":
        chk_a, chk_b = mat("checker_black", 0x111111), mat("checker_white", 0xF5F5F5)
        n = 12
        for s in (-1, 1):
            for row, zc in enumerate((0.70, 0.80)):
                for i in range(n):
                    y = -1.32 + (i + 0.5) * (2.64 / n)
                    c = chk_a if (i + row) % 2 == 0 else chk_b
                    parts.append(box("chk", (s * (W / 2 + 0.012), y, zc), (0.014, 2.64 / n, 0.095), c))
    if kind == "pickup":
        # open cargo bed: side walls, tailgate, floor, rails
        bed_y0, bed_y1 = bot_y1 - 0.02, L / 2
        by, bl = (bed_y0 + bed_y1) / 2, bed_y1 - bed_y0
        parts.append(box("bed_floor", (0, by, belt + 0.015), (W * 0.84, bl - 0.12, 0.04), dark))
        for s in (-1, 1):
            parts.append(box("bed_wall", (s * (W / 2 - 0.06), by, belt + 0.17), (0.11, bl, 0.32), paint))
        parts.append(box("tailgate", (0, bed_y1 - 0.06, belt + 0.16), (W * 0.9, 0.10, 0.30), paint))

    body = join("body", parts)

    # separate brake light object
    brakes = join("brake_lights", tail_parts) if len(tail_parts) > 1 else tail_parts[0]
    brakes.name = "brake_lights"
    brakes.data.name = "brake_lights"
    parent_keep(brakes, body)

    # wheels
    wx = W / 2 - 0.13
    wheels = [wheel("wheel_FL", (-wx, -wb / 2, r), r), wheel("wheel_FR", (wx, -wb / 2, r), r),
              wheel("wheel_RL", (-wx, wb / 2, r), r), wheel("wheel_RR", (wx, wb / 2, r), r)]
    for wob in wheels:
        parent_keep(wob, body)

    if kind == "taxi":
        sign = box("sign", (0, 0.30, 1.585), (0.80, 0.30, 0.24), mat("sign", 0xFFE066, emit=0.9), top=(0.9, 0.8))
        sign_base = box("sign_base", (0, 0.30, 1.47), (0.92, 0.36, 0.05), dark)
        txt = []
        try:
            tm = mat("sign_text", 0x151515)
            txt.append(text_mesh("sign_txt_f", "TAXI", 0.15, tm, (0, 0.147, 1.585), "front", 0.012))
            txt.append(text_mesh("sign_txt_b", "TAXI", 0.15, tm, (0, 0.453, 1.585), "back", 0.012))
        except Exception as e:  # font conversion is optional
            print("text skipped:", e)
        s = join("roof_sign", [sign, sign_base] + txt)
        parent_keep(s, body)
    return body


def taxi_lod1():
    """Very light taxi for far distances (< 800 tris)."""
    L, W, belt, roof = 4.4, 1.82, 0.92, 1.47
    r = 0.34
    paint = mat("paint_taxi", 0xF6C21B, rough=0.45, metal=0.1)
    glass = mat("glass", 0x1E3A5F, rough=0.15)
    dark = mat("trim", 0x2B2F36)
    parts = [box("lower", (0, 0, (0.30 + belt) / 2), (W, L, belt - 0.30), paint),
             box("cabin", (0, 0.05, belt + 0.245), (W * 0.86, 2.05, 0.49), glass, top=(0.80, 0.62), top_shift=0.16),
             box("roof", (0, 0.29, roof - 0.03), (W * 0.66, 1.18, 0.07), paint),
             box("sign", (0, 0.30, 1.585), (0.8, 0.3, 0.24), mat("sign", 0xFFE066, emit=0.9), top=(0.9, 0.8)),
             box("sign_base", (0, 0.30, 1.47), (0.92, 0.36, 0.05), dark),
             box("bumper_f", (0, -L / 2 - 0.02, 0.44), (W * 0.95, 0.14, 0.2), dark),
             box("bumper_r", (0, L / 2 + 0.02, 0.44), (W * 0.95, 0.14, 0.2), dark)]
    for s in (-1, 1):
        parts.append(box("head", (s * W * 0.34, -L / 2 - 0.005, 0.72), (0.34, 0.05, 0.13), mat("headlight", 0xFFF6D5, emit=1.6)))
        parts.append(box("tail", (s * W * 0.36, L / 2 + 0.005, 0.73), (0.3, 0.05, 0.12), mat("taillight", 0xE11D2E, emit=1.3)))
        for i in range(6):
            parts.append(box("chk", (s * (W / 2 + 0.01), -1.0 + i * 0.4, 0.76), (0.012, 0.4, 0.15),
                             mat("checker_black", 0x111111) if i % 2 == 0 else mat("checker_white", 0xF5F5F5)))
    body = join("body", parts)
    wx = W / 2 - 0.13
    for nm, x, y in (("wheel_FL", -wx, -1.35), ("wheel_FR", wx, -1.35), ("wheel_RL", -wx, 1.35), ("wheel_RR", wx, 1.35)):
        w = wheel(nm, (x, y, r), r, 0.24, n=8)
        parent_keep(w, body)
    return body


def bus():
    """City bus 10.5 x 2.5 x 2.8 m, destination sign emissive, front = -Y."""
    L, W, H = 10.5, 2.5, 2.80
    r = 0.46
    paint = mat("paint_bus", 0x0E7490, rough=0.5)
    white = mat("bus_white", 0xE7EEF2, rough=0.6)
    glass = mat("glass", 0x1E3A5F, rough=0.15, alpha=0.6)
    dark = mat("trim", 0x2B2F36)
    parts = []
    # body shell (0.42 .. 2.72), slight taper
    parts.append(box("shell", (0, 0, (0.42 + 2.72) / 2), (W, L, 2.30), paint, top=(0.97, 0.985)))
    # white belt band
    parts.append(box("band", (0, 0, 1.32), (W + 0.03, L - 0.06, 0.28), white))
    parts.append(box("roof_unit", (0, 0.4, 2.80), (1.6, 3.2, 0.16), white, top=(0.9, 0.92)))
    # window band (proud strips both sides)
    for s in (-1, 1):
        parts.append(box("win_band", (s * (W / 2 + 0.012), 0.20, 1.92), (0.03, L - 1.1, 0.86), glass))
        # window pillars
        for k in range(9):
            y = -L / 2 + 0.72 + k * 1.13
            parts.append(box("win_post", (s * (W / 2 + 0.03), y, 1.92), (0.04, 0.09, 0.90), dark))
        parts.append(box("door_front", (s * (W / 2 + 0.035), -L / 2 + 1.35, 1.28), (0.03, 1.0, 1.55), glass))
        parts.append(box("door_mid", (s * (W / 2 + 0.035), 0.9, 1.28), (0.03, 1.2, 1.55), glass))
        parts.append(box("mirror", (s * (W / 2 + 0.13), -L / 2 + 0.35, 2.35), (0.26, 0.12, 0.42), dark))
        parts.append(box("head", (s * W * 0.33, -L / 2 - 0.02, 0.88), (0.38, 0.06, 0.18), mat("headlight", 0xFFF6D5, emit=1.6)))
        parts.append(box("tail", (s * W * 0.34, L / 2 + 0.02, 0.95), (0.32, 0.06, 0.22), mat("taillight", 0xE11D2E, emit=1.3)))
        for wy in (-3.25, 3.15):
            parts.append(box("arch", (s * (W / 2 + 0.01), wy, r + 0.28), (0.05, 1.18, 0.24), dark))
    # windshield + rear glass
    parts.append(box("windshield", (0, -L / 2 - 0.02, 1.92), (W * 0.86, 0.06, 1.05), glass, top=(0.94, 1.0), top_shift=0.10))
    parts.append(box("rear_glass", (0, L / 2 + 0.02, 2.05), (W * 0.78, 0.06, 0.70), glass))
    # destination sign
    ds = box("dest_sign", (0, -L / 2 - 0.07, 2.55), (W * 0.62, 0.06, 0.30), mat("dest_sign", 0xFFB020, emit=1.4))
    try:
        tm = mat("dest_text", 0x1A1208)
        t = text_mesh("dest_text", "CITY 12", 0.19, tm, (0, -L / 2 - 0.108, 2.55), "front", 0.01)
        parent_keep(t, ds)
    except Exception as e:
        print("bus text skipped:", e)
    # bumpers + plates
    parts.append(box("bumper_f", (0, -L / 2 - 0.04, 0.55), (W * 1.0, 0.20, 0.26), dark))
    parts.append(box("bumper_r", (0, L / 2 + 0.04, 0.55), (W * 1.0, 0.20, 0.26), dark))
    parts.append(box("grille", (0, -L / 2 - 0.03, 0.95), (W * 0.45, 0.06, 0.16), dark))
    # driver + a few passengers silhouettes behind the glass
    parts.append(box("driver_torso", (0.62, -L / 2 + 0.75, 1.65), (0.42, 0.28, 0.52), mat("driver_shirt", 0x31506B)))
    parts.append(sphere("driver_head", (0.62, -L / 2 + 0.72, 2.02), 0.12, 0.13, 0.14, mat("driver_skin", 0xB98562), seg=8, rings=4))
    body = join("body", parts)
    wx = W / 2 - 0.18
    for nm, x, y in (("wheel_FL", -wx, -3.25), ("wheel_FR", wx, -3.25), ("wheel_RL", -wx, 3.15), ("wheel_RR", wx, 3.15)):
        w = wheel(nm, (x, y, r), r, 0.30, n=16)
        parent_keep(w, body)
    return body


# --------------------------------------------------------------------------- #
#  road tiles (10 x 10 m, centred, asphalt top at z = 0)
#  canonical openings: straight N+S | corner S+E | t S+E+W | cross all four
# --------------------------------------------------------------------------- #
DIRS = {"N": (0, 1), "S": (0, -1), "E": (1, 0), "W": (-1, 0)}


def _mark(parts, cx, cy, w, l, z=0.004, material=None):
    """Flat road marking box at asphalt height."""
    parts.append(box("mark", (cx, cy, z + 0.004), (w, l, 0.008), material))


def road_tile(kind):
    asphalt = mat("asphalt", 0x3A3D42, rough=0.95)
    side = mat("sidewalk", 0xC9C6BE, rough=0.9)
    curb = mat("curb", 0xE1DED6, rough=0.85)
    white = mat("road_paint", 0xF2F2F2, rough=0.7)
    parts = [box("asphalt", (0, 0, -0.05), (10, 10, 0.10), asphalt)]
    opens = {"straight": "NS", "corner": "SE", "t": "SEW", "cross": "NESW"}[kind]

    # --- sidewalks + curbs on the closed sides ---------------------------------
    sw_h = 0.16
    if kind == "straight":
        for s in (-1, 1):
            parts.append(box("sidewalk", (s * 4.25, 0, sw_h / 2), (1.5, 10, sw_h), side))
            parts.append(box("curb", (s * 3.53, 0, 0.09), (0.14, 10, 0.18), curb))
    elif kind == "corner":
        # closed N and W
        parts.append(box("sidewalk", (-4.25, 0, sw_h / 2), (1.5, 10, sw_h), side))
        parts.append(box("sidewalk", (0.75, 4.25, sw_h / 2), (8.5, 1.5, sw_h), side))
        parts.append(box("curb", (-3.53, -1.5, 0.09), (0.14, 7.0, 0.18), curb))
        parts.append(box("curb", (1.5, 3.53, 0.09), (7.0, 0.14, 0.18), curb))
        # rounded corner pad
        parts.append(box("corner_pad", (-3.8, 3.8, sw_h / 2 + 0.005), (1.0, 1.0, sw_h + 0.01), side))
    elif kind == "t":
        # closed N
        parts.append(box("sidewalk", (0, 4.25, sw_h / 2), (10, 1.5, sw_h), side))
        parts.append(box("curb", (0, 3.53, 0.09), (7.0, 0.14, 0.18), curb))
        for s in (-1, 1):
            parts.append(box("sidewalk_corner", (s * 4.25, -4.25, sw_h / 2), (1.5, 1.5, sw_h), side))
    else:  # cross: four corner pads
        for sx in (-1, 1):
            for sy in (-1, 1):
                parts.append(box("sidewalk", (sx * 4.25, sy * 4.25, sw_h / 2), (1.5, 1.5, sw_h), side))
                parts.append(box("curb_x", (sx * 3.53, sy * 3.75, 0.09), (0.14, 1.0, 0.18), curb))
                parts.append(box("curb_y", (sx * 3.75, sy * 3.53, 0.09), (1.0, 0.14, 0.18), curb))

    # --- lane edge lines & centre dashes on every open arm ---------------------
    for d in opens:
        ax, ay = DIRS[d]
        if ax == 0:  # vertical arm
            for s in (-1, 1):
                _mark(parts, s * 3.05, ay * 2.55, 0.10, 3.4, material=white)
            for k in range(2):
                _mark(parts, 0, ay * (1.55 + k * 1.35), 0.13, 0.75, material=white)
            _mark(parts, 0, ay * 4.25, 0.13, 0.5, material=white)
        else:
            for s in (-1, 1):
                _mark(parts, ax * 2.55, s * 3.05, 3.4, 0.10, material=white)
            for k in range(2):
                _mark(parts, ax * (1.55 + k * 1.35), 0, 0.75, 0.13, material=white)
            _mark(parts, ax * 4.25, 0, 0.5, 0.13, material=white)
        # zebra crossing near the tile edge
        if kind in ("t", "cross", "corner"):
            for k in range(6):
                off = -2.5 + k * 1.0
                if ax == 0:
                    _mark(parts, off, ay * 4.15, 0.5, 1.1, material=white)
                else:
                    _mark(parts, ax * 4.15, off, 1.1, 0.5, material=white)

    # manhole cover + a few asphalt patches for texture
    parts.append(cyl("manhole", (1.9 if "E" in opens else -1.9, -1.8 if "S" in opens else 1.8, 0.002), 0.36, 0.012,
                     mat("manhole", 0x2B2E33, metal=0.4), n=12))
    if kind in ("straight", "corner", "t", "cross") and kind == "cross":
        # stop lines before each zebra
        for d in opens:
            ax, ay = DIRS[d]
            if ax == 0:
                _mark(parts, ay * 1.6, ay * 3.25, 3.2, 0.3, material=white) if False else None
    return join("road_" + kind, parts)


def block_sidewalk():
    """10 x 10 m sidewalk slab placed under every building block (top 0.16 m)."""
    base = mat("sidewalk", 0xC9C6BE, rough=0.9)
    curb = mat("curb", 0xE1DED6, rough=0.85)
    dark = mat("paving_line", 0xB4B1A9, rough=0.95)
    parts = [box("slab", (0, 0, 0.08), (10, 10, 0.16), base)]
    for s in (-1, 1):
        parts.append(box("curb_ns", (s * 4.82, 0, 0.085), (0.36, 10, 0.17), curb))
        parts.append(box("curb_ew", (0, s * 4.82, 0.085), (9.3, 0.36, 0.17), curb))
        for k in (-1, 0, 1):
            parts.append(box("line_v", (k * 2.4, 0, 0.161), (0.06, 8.8, 0.006), dark))
            parts.append(box("line_h", (0, k * 2.4, 0.161), (8.8, 0.06, 0.006), dark))
    return join("block_sidewalk", parts)


# --------------------------------------------------------------------------- #
#  landmarks (fill one 10 x 10 tile each)
# --------------------------------------------------------------------------- #
def rbox(name, loc, dims, rot_z, material, top=(1.0, 1.0), top_shift=0.0):
    o = box(name, (0, 0, 0), dims, material, top=top, top_shift=top_shift)
    o.data.transform(Matrix.Translation(Vector(loc)) @ Matrix.Rotation(rot_z, 4, "Z"))
    return o


def rsign(name, text, size, loc, color_hex=0xFFD43B, facing="front", emit=1.4, bg=0x14213D, pad=(1.25, 1.75), depth=0.22):
    """Emissive sign board + extruded text, joined into one object."""
    bgm = mat("signboard_" + name, bg, rough=0.5)
    tm = mat("signtext_" + name, color_hex, emit=emit, rough=0.4)
    txt = text_mesh(name + "_txt", text, size, tm, loc, facing, 0.03)
    tw = size * len(text) * 0.62
    th = size * 1.15
    if facing in ("front", "back"):
        board = box(name + "_bg", (loc[0], loc[1] + (0.04 if facing == "front" else -0.04), loc[2]), (tw * pad[0], depth, th * pad[1]), bgm)
    else:
        board = box(name + "_bg", (loc[0] + (-0.04 if facing == "x+" else 0.04), loc[1], loc[2]), (depth, tw * pad[0], th * pad[1]), bgm)
    return join(name, [board, txt])


def lm_hotel():
    plaza = mat("lm_plaza_warm", 0xCFC8B8, rough=0.9)
    wall = mat("lm_hotel_wall", 0xE9DFC8, rough=0.85)
    trim = mat("lm_hotel_trim", 0xF7EEDB, rough=0.8)
    glass, lit = WIN_GLASS(), WIN_LIT()
    gold = mat("lm_gold", 0xD9A441, rough=0.35, metal=0.5)
    navy = mat("lm_hotel_navy", 0x16243D, rough=0.5)
    red = mat("lm_red_carpet", 0xB91C1C, rough=0.9)
    dark = mat("trim", 0x2B2F36)
    parts = [box("plaza", (0, 0, 0.1), (9.6, 9.6, 0.2), plaza)]
    # tower
    tw, td, th = 7.0, 5.6, 21.0
    ty = 1.35
    z0 = 0.2
    parts.append(box("tower", (0, ty, z0 + th / 2), (tw, td, th), wall))
    parts.append(box("tower_base", (0, ty, z0 + 0.55), (tw + 0.3, td + 0.3, 1.1), navy))
    parts.append(box("cornice", (0, ty, z0 + th + 0.15), (tw + 0.4, td + 0.4, 0.4), trim))
    # windows + balconies on the front, windows on the sides/back
    ffront = ty - td / 2
    for f in range(7):
        wz = z0 + 3.2 + f * 2.75
        for k in range(4):
            x = (-1.5 + k) * 1.55
            parts.append(box("win", (x, ffront - 0.03, wz), (1.05, 0.08, 1.45), lit if (f + k) % 4 == 0 else glass))
            parts.append(box("win_frame", (x, ffront - 0.06, wz - 0.80), (1.25, 0.16, 0.10), trim))
            # balcony every floor on the middle two columns
            if k in (1, 2):
                parts.append(box("balcony", (x, ffront - 0.45, wz - 0.95), (1.42, 0.80, 0.10), trim))
                parts.append(box("balcony_rail", (x, ffront - 0.82, wz - 0.62), (1.42, 0.06, 0.62), gold))
        for k in range(3):
            y = ty + (-1.5 + k) * 1.55
            for s in (-1, 1):
                parts.append(box("win_s", (s * (tw / 2 + 0.03), y, wz), (0.08, 1.05, 1.45), lit if (f + k) % 5 == 1 else glass))
        for k in range(3):
            x = (-1 + k) * 1.8
            parts.append(box("win_b", (x, ty + td / 2 + 0.03, wz), (1.05, 0.08, 1.45), glass))
    # vertical gold fins
    for x in (-3.5, -0.78, 0.78, 3.5):
        if abs(x) > 3:
            parts.append(box("fin", (x, ffront - 0.08, z0 + th / 2 + 0.4), (0.22, 0.20, th - 1.4), gold))
    # entrance canopy, columns, doors, carpet
    parts.append(box("entrance_glass", (0, ffront - 0.06, z0 + 1.55), (3.4, 0.12, 2.7), mat("lm_door_glass", 0x1B2A3A, rough=0.1)))
    for x in (-0.9, 0.9):
        parts.append(box("door_post", (x, ffront - 0.12, z0 + 1.55), (0.10, 0.10, 2.7), gold))
    parts.append(box("canopy", (0, ffront - 1.25, z0 + 3.25), (4.8, 2.5, 0.22), navy))
    parts.append(box("canopy_trim", (0, ffront - 2.5, z0 + 3.25), (4.9, 0.14, 0.36), gold))
    for x in (-2.1, 2.1):
        parts.append(cyl("col", (x, ffront - 2.25, z0 + 1.62), 0.16, 3.2, gold, n=10))
    parts.append(box("carpet", (0, ffront - 1.6, z0 + 0.02), (1.6, 3.0, 0.04), red))
    # roof sign
    parts.append(rsign("hotel_sign", "HOTEL", 1.35, (0, ty - td / 2 - 0.18, z0 + th + 1.55), color_hex=0xFFC83D, emit=1.5, bg=0x16243D))
    for x in (-2.4, 2.4):
        parts.append(box("sign_leg", (x, ty - td / 2 + 0.25, z0 + th + 0.9), (0.16, 0.16, 1.4), dark))
    # penthouse + antenna
    parts.append(box("penthouse", (1.6, ty + 0.9, z0 + th + 1.0), (2.2, 1.8, 1.6), wall, top=(0.9, 0.9)))
    parts.append(cyl("antenna", (-1.8, ty + 1.2, z0 + th + 2.6), 0.06, 4.4, dark, n=6))
    parts.append(sphere("antenna_tip", (-1.8, ty + 1.2, z0 + th + 4.9), 0.14, 0.14, 0.14, mat("lm_beacon", 0xEF4444, emit=2.0), seg=6, rings=3))
    return join("lm_hotel", parts)


def lm_mall():
    plaza = mat("lm_plaza_warm", 0xCFC8B8, rough=0.9)
    wall = mat("lm_mall_wall", 0xF1EADF, rough=0.8)
    pink = mat("lm_mall_pink", 0xD9368A, rough=0.6)
    cyan = mat("lm_mall_cyan", 0x22D3EE, rough=0.4, emit=0.35)
    yellow = mat("lm_mall_yellow", 0xF5C518, rough=0.6)
    purple = mat("lm_mall_purple", 0x7C3AED, rough=0.6)
    glass = mat("lm_atrium_glass", 0x7CC7E8, rough=0.12, alpha=0.7)
    shop = SHOP_GLASS()
    trim = mat("lm_mall_trim", 0xFFFFFF, rough=0.7)
    dark = mat("trim", 0x2B2F36)
    parts = [box("plaza", (0, 0, 0.1), (9.6, 9.6, 0.2), plaza)]
    parts.append(box("mall_body", (0, 0.9, 2.9), (9.2, 7.2, 5.4), wall, top=(0.97, 0.96)))
    # roof fascia + sign
    parts.append(box("fascia_front", (0, -2.78, 4.85), (9.4, 0.35, 1.35), pink))
    parts.append(box("fascia_top", (0, 0.9, 5.72), (9.3, 7.3, 0.30), trim))
    parts.append(rsign("mall_sign", "MALL", 1.15, (0, -3.02, 4.85), color_hex=0xFFF6C2, emit=1.6, bg=0x0F172A))
    # glass atrium (front centre, tapered)
    parts.append(box("atrium", (0, -2.35, 3.15), (4.4, 2.6, 6.3), glass, top=(0.55, 0.45), top_shift=0.55))
    for s in (-1, 1):
        parts.append(box("atrium_rib", (s * 1.55, -3.10, 3.15), (0.14, 0.14, 6.3), trim, top=(1, 1), top_shift=0.48, shift_x=-s * 0.55))
    parts.append(box("atrium_rib_c", (0, -3.68, 3.15), (0.14, 0.14, 6.3), trim))
    # colourful shop bands + windows left and right of the atrium
    for s in (-1, 1):
        parts.append(box("shop_win", (s * 3.15, -2.86, 1.95), (2.5, 0.12, 2.6), shop))
        parts.append(box("shop_band", (s * 3.15, -2.88, 3.55), (2.7, 0.22, 0.5), cyan if s < 0 else yellow))
        parts.append(box("shop_door", (s * 2.45, -2.88, 1.45), (0.10, 0.14, 2.5), trim))
        parts.append(box("shop_top_win", (s * 3.15, -2.86, 4.35) if False else (s * 3.15, -2.86, 4.25), (2.5, 0.10, 0.0), wall))
        # side banners
        parts.append(box("banner_s", (s * 4.66, -0.9, 3.3), (0.12, 1.6, 2.4), purple if s < 0 else cyan))
        parts.append(box("wing_win", (s * 4.63, 0.9, 2.3), (0.10, 3.6, 1.7), shop))
    # rooftop skylights + AC
    parts.append(box("skylight", (0, 1.6, 6.05), (4.2, 1.6, 0.5), glass, top=(0.85, 0.7)))
    parts.append(box("skylight2", (2.4, 0.9, 6.02), (1.6, 1.4, 0.42), glass, top=(0.85, 0.7)))
    parts.append(box("ac", (-2.6, 2.4, 6.05), (1.4, 1.0, 0.6), mat("ac_unit", 0xB9BEC4, rough=0.6, metal=0.2)))
    # entrance steps + queue posts + two flag poles
    parts.append(box("step1", (0, -3.25, 0.31), (5.6, 1.0, 0.22), trim))
    parts.append(box("step2", (0, -3.7, 0.20), (6.4, 1.2, 0.16), plaza))
    for s in (-1, 1):
        parts.append(cyl("flag_pole", (s * 4.4, -3.9, 2.6), 0.05, 4.8, dark, n=6))
        parts.append(box("flag", (s * 4.4 + 0.45, -3.9, 4.5), (0.85, 0.06, 0.55), pink if s < 0 else cyan))
        for k in range(3):
            parts.append(box("bollard", (s * (1.6 + k * 0.7), -4.35, 0.42), (0.16, 0.16, 0.5), yellow))
    return join("lm_mall", parts)


def lm_station():
    plaza = mat("lm_station_plaza", 0xD6CDBB, rough=0.9)
    brick = mat("lm_station_wall", 0xC98F6B, rough=0.85)
    trim = mat("lm_station_trim", 0xF3E9D8, rough=0.8)
    roofm = mat("lm_station_roof", 0x8C3B2E, rough=0.8)
    teal = mat("lm_station_teal", 0x2F6F73, rough=0.4, metal=0.3)
    amber = mat("lm_station_amber", 0xF5B324, rough=0.5)
    glass, shop = WIN_GLASS(), SHOP_GLASS()
    dark = mat("trim", 0x2B2F36)
    parts = [box("plaza", (0, 0, 0.1), (9.6, 9.6, 0.2), plaza)]
    # main hall
    hy, hw, hd, hh = 1.5, 7.2, 4.8, 5.6
    z0 = 0.2
    parts.append(box("hall", (0, hy, z0 + hh / 2), (hw, hd, hh), brick))
    parts.append(box("hall_base", (0, hy, z0 + 0.35), (hw + 0.3, hd + 0.3, 0.7), trim))
    parts.append(box("hall_cornice", (0, hy, z0 + hh + 0.12), (hw + 0.35, hd + 0.35, 0.3), trim))
    parts.append(gable("hall_roof", (0, hy, z0 + hh + 0.27), hw + 0.9, hd + 0.9, 2.3, roofm))
    # roof ridge stripes
    parts.append(box("ridge", (0, hy, z0 + hh + 2.62), (0.35, hd + 0.95, 0.18), teal))
    # arched entrance: glass + arch window + columns
    fy = hy - hd / 2
    parts.append(box("entry_glass", (0, fy - 0.05, z0 + 1.7), (3.4, 0.10, 3.0), shop))
    for x in (-1.1, 0, 1.1):
        parts.append(box("entry_mull", (x, fy - 0.11, z0 + 1.7), (0.10, 0.08, 3.0), trim))
    parts.append(cyl("arch_top", (0, fy - 0.05, z0 + 3.25), 1.75, 0.10, shop, axis="Y", n=16))
    for x in (-2.4, 2.4):
        parts.append(cyl("entry_col", (x, fy - 0.45, z0 + 1.75), 0.22, 3.5, trim, n=10))
    parts.append(box("entry_steps", (0, fy - 0.9, z0 + 0.11), (4.6, 1.4, 0.22), trim))
    # hall upper windows
    for x in (-2.4, 2.4):
        parts.append(box("hall_win", (x, fy - 0.04, z0 + 4.55), (1.2, 0.10, 1.0), glass))
        parts.append(box("hall_win_top", (x, fy - 0.04, z0 + 4.55), (1.3, 0.08, 0.12), trim))
    # corner clock tower (left front)
    tx, ty = -3.15, hy - hd / 2 + 0.7
    th = 10.5
    parts.append(box("tower", (tx, ty, z0 + th / 2), (2.2, 2.2, th), brick))
    parts.append(box("tower_band", (tx, ty, z0 + th * 0.45), (2.35, 2.35, 0.3), trim))
    parts.append(box("tower_top", (tx, ty, z0 + th + 0.12), (2.6, 2.6, 0.34), trim))
    parts.append(dome("tower_dome", (tx, ty, z0 + th + 0.29), 1.5, 1.5, 1.9, teal, n=12, rings=3))
    parts.append(cyl("spire", (tx, ty, z0 + th + 2.45), 0.06, 0.9, dark, n=6))
    # clock faces (front and right side)
    for axis, loc in (("Y", (tx, ty - 1.12, z0 + th - 1.55)), ("X", (tx + 1.12, ty, z0 + th - 1.55))):
        parts.append(cyl("clock_face", loc, 0.74, 0.10, mat("clock_face", 0xFFFDF5, rough=0.4), axis=axis, n=16))
        parts.append(cyl("clock_rim", loc, 0.82, 0.06, dark, axis=axis, n=16))
    parts.append(box("clock_hand_h", (tx, ty - 1.19, z0 + th - 1.42), (0.08, 0.05, 0.55), dark))
    parts.append(box("clock_hand_m", (tx + 0.20, ty - 1.19, z0 + th - 1.62), (0.45, 0.05, 0.07), dark))
    # platform canopy on the right side
    cx, cy = 2.65, 0.6
    parts.append(box("platform", (cx, cy, z0 + 0.17), (4.1, 7.4, 0.34), trim))
    for px, py in ((0.95, -2.6), (4.35, -2.6), (0.95, 3.7), (4.35, 3.7)):
        parts.append(cyl("canopy_post", (px, py, z0 + 0.34 + 1.95), 0.11, 3.9, teal, n=8))
    parts.append(box("canopy_roof", (cx, cy, z0 + 4.25), (4.4, 7.9, 0.20), roofm, top=(0.92, 0.96)))
    parts.append(box("canopy_edge", (cx - 2.15, cy, z0 + 4.18), (0.16, 7.9, 0.42), amber))
    parts.append(rsign("station_sign", "STATION", 0.72, (cx - 2.45, cy - 3.5, z0 + 4.62), color_hex=0xFFE08A, emit=1.4, bg=0x1F2937, pad=(1.25, 1.7), depth=0.18))
    # benches under canopy + lamps
    for by in (-1.4, 1.4):
        parts.append(box("bench_seat", (cx, by, z0 + 0.62), (1.9, 0.5, 0.10), mat("lm_wood", 0x9A6B3F, rough=0.8)))
        parts.append(box("bench_back", (cx + 0.9, by, z0 + 0.95), (0.08, 1.9, 0.55), mat("lm_wood", 0x9A6B3F, rough=0.8)))
        for lx in (-0.8, 0.8):
            parts.append(box("bench_leg", (cx + lx, by, z0 + 0.4), (0.08, 0.42, 0.4), dark))
    for px in (0.4, 4.9):
        parts.append(cyl("lamp_post", (px, cy, z0 + 2.0), 0.06, 3.6, dark, n=6))
        parts.append(sphere("lamp_globe", (px, cy, z0 + 3.95), 0.24, 0.24, 0.26, mat("lamp_glow", 0xFFF3C4, emit=1.4), seg=8, rings=4))
    return join("lm_station", parts)


def lm_stadium():
    plaza = mat("lm_stadium_plaza", 0xC8C4B8, rough=0.9)
    pitch = mat("lm_pitch", 0x2F8F46, rough=0.95)
    line = mat("lm_pitch_line", 0xF5F5F0, rough=0.8)
    teal = mat("lm_stadium_teal", 0x0F766E, rough=0.6)
    white = mat("lm_stadium_white", 0xEEF2F5, rough=0.6)
    orange = mat("lm_stadium_orange", 0xF97316, rough=0.55)
    dark = mat("trim", 0x2B2F36)
    parts = [box("plaza", (0, 0, 0.1), (9.6, 9.6, 0.2), plaza)]
    # pitch (ellipse) + markings
    parts.append(cyl("pitch", (0, 0, 0.235), 3.05, 0.07, pitch, n=24))
    parts.append(cyl("pitch_ring", (0, 0, 0.273), 0.70, 0.012, line, n=20))
    parts.append(cyl("pitch_ring_in", (0, 0, 0.279), 0.50, 0.012, pitch, n=20))
    parts.append(box("halfway", (0, 0, 0.272), (5.6, 0.10, 0.012), line))
    for s in (-1, 1):
        parts.append(box("pen_box", (s * 2.05, 0, 0.272), (1.55, 0.10, 0.012), line))
        parts.append(box("pen_box2", (s * 2.05, 0, 0.272), (0.10, 2.6, 0.012), line))
    # stand ring: two tiers, 18 segments
    n = 18
    for i in range(n):
        ang = 2 * math.pi * i / n
        # gap at the front (south, ang = -pi/2) for the entrance
        if abs(((ang + math.pi * 1.5) + math.pi) % (2 * math.pi) - math.pi) < 0.20:
            continue
        for tier, (rad, zc, hh, matr) in enumerate(((4.20, 0.2 + 1.15, 2.3, teal), (3.85, 0.2 + 2.3 + 1.1, 2.2, orange if i % 3 == 0 else white))):
            x, y = math.sin(ang) * rad, -math.cos(ang) * rad
            w = 2 * math.pi * rad / n * 0.98
            parts.append(rbox("stand", (x, y, zc), (w, 1.15 if tier == 0 else 0.9, hh), ang, matr))
    # rim ring segments (roof rail)
    for i in range(n):
        ang = 2 * math.pi * i / n
        if abs(((ang + math.pi * 1.5) + math.pi) % (2 * math.pi) - math.pi) < 0.20:
            continue
        rad = 4.15
        x, y = math.sin(ang) * rad, -math.cos(ang) * rad
        parts.append(rbox("rim", (x, y, 0.2 + 4.72), (2 * math.pi * rad / n * 0.98, 1.5, 0.22), ang, teal))
    # entrance arch at the south
    parts.append(box("gate_p1", (-1.25, -4.25, 1.35), (0.6, 0.7, 2.5), teal))
    parts.append(box("gate_p2", (1.25, -4.25, 1.35), (0.6, 0.7, 2.5), teal))
    parts.append(box("gate_top", (0, -4.25, 2.75), (3.4, 0.8, 0.55), orange))
    parts.append(rsign("stadium_sign", "ARENA", 0.62, (0, -4.68, 2.75), color_hex=0xFFF2B0, emit=1.4, bg=0x0B2545, pad=(1.22, 2.0), depth=0.16))
    # floodlight towers
    for sx in (-1, 1):
        for sy in (-1, 1):
            x, y = sx * 4.45, sy * 4.45
            parts.append(cyl("flood_pole", (x, y, 0.2 + 4.4), 0.09, 8.8, dark, n=8))
            parts.append(box("flood_head", (x - sx * 0.35, y - sy * 0.35, 9.15), (1.3, 0.5, 0.62), dark))
            parts.append(box("flood_face", (x - sx * 0.35, y - sy * 0.35, 9.15), (1.1, 0.54, 0.44), mat("flood_glow", 0xFFF8DC, emit=1.8)))
    return join("lm_stadium", parts)


def lm_palace():
    stone = mat("lm_palace_stone", 0xE7D7B6, rough=0.85)
    wall = mat("lm_palace_wall", 0xF4E9D2, rough=0.8)
    gold = mat("lm_palace_gold", 0xE7B416, rough=0.32, metal=0.6)
    teal = mat("lm_palace_teal", 0x0E7490, rough=0.5)
    red = mat("lm_palace_red", 0x9F1239, rough=0.7)
    dark = mat("trim", 0x2B2F36)
    shop = SHOP_GLASS()
    green = mat("lm_leaf", 0x2E7D4F, rough=0.9)
    wood = mat("lm_trunk", 0x6B4A2F, rough=0.9)
    parts = [box("courtyard", (0, 0, 0.125), (9.6, 9.6, 0.25), stone)]
    # perimeter walls (west, east, north) with corner posts
    wall_h = 1.15
    for s in (-1, 1):
        parts.append(box("wall_w", (s * 4.65, 0, 0.25 + wall_h / 2), (0.3, 9.6, wall_h), wall))
        parts.append(box("wall_n", (0, s * 4.65, 0.25 + wall_h / 2), (9.6, 0.3, wall_h), wall))
        for sy in (-4.5, 4.5):
            parts.append(box("post", (s * 4.65, sy, 0.25 + 0.95), (0.62, 0.62, 1.9), wall))
            parts.append(dome("post_dome", (s * 4.65, sy, 2.15), 0.38, 0.38, 0.42, gold, n=8, rings=2))
    # front gate posts + open gate leaves
    for s in (-1, 1):
        parts.append(box("gate_post", (s * 1.7, -4.4, 0.25 + 1.05), (0.62, 0.62, 2.1), wall))
        parts.append(dome("gate_dome", (s * 1.7, -4.4, 2.35), 0.4, 0.4, 0.46, gold, n=8, rings=2))
        parts.append(box("gate_leaf", (s * 1.0, -4.3, 0.25 + 0.8), (1.25, 0.10, 1.5), teal))
        parts.append(box("gate_leaf_trim", (s * 1.0, -4.36, 0.25 + 1.3), (1.0, 0.08, 0.16), gold))
    # main block
    z0 = 0.25
    hw, hd, hh, hy = 6.2, 4.0, 4.3, 1.25
    parts.append(box("palace", (0, hy, z0 + hh / 2), (hw, hd, hh), wall))
    parts.append(box("palace_base", (0, hy, z0 + 0.30), (hw + 0.35, hd + 0.35, 0.60), stone))
    parts.append(box("palace_cornice", (0, hy, z0 + hh - 0.12), (hw + 0.45, hd + 0.45, 0.35), gold))
    parts.append(box("palace_goldband", (0, hy, z0 + 2.65), (hw + 0.12, hd + 0.12, 0.18), gold))
    fy = hy - hd / 2
    # arched entrance: 3 dark glass portals with gold frames
    for k in (-1, 0, 1):
        x = k * 1.75
        parts.append(box("portal", (x, fy - 0.06, z0 + 1.45), (1.05, 0.12, 2.25), shop))
        parts.append(cyl("portal_arch", (x, fy - 0.06, z0 + 2.55), 0.56, 0.12, shop, axis="Y", n=12))
        for s in (-1, 1):
            parts.append(box("portal_col", (x + s * 0.60, fy - 0.12, z0 + 1.55), (0.16, 0.18, 2.6), gold))
        parts.append(box("portal_top", (x, fy - 0.12, z0 + 3.18), (1.42, 0.20, 0.18), gold))
    for s in (-1, 1):
        parts.append(box("palace_win", (s * 2.5, fy - 0.05, z0 + 3.35), (0.6, 0.10, 0.75), shop))
    # domes
    parts.append(cyl("drum", (0, hy, z0 + hh + 0.40), 1.55, 0.80, wall, n=16))
    parts.append(cyl("drum_band", (0, hy, z0 + hh + 0.74), 1.68, 0.22, gold, n=16))
    parts.append(dome("main_dome", (0, hy, z0 + hh + 0.80), 1.62, 1.62, 1.75, gold, n=16, rings=4))
    parts.append(cyl("finial", (0, hy, z0 + hh + 0.80 + 1.75 + 0.35), 0.05, 0.8, gold, n=6))
    parts.append(sphere("finial_ball", (0, hy, z0 + hh + 2.65), 0.16, 0.16, 0.16, gold, seg=8, rings=4))
    for s in (-1, 1):
        parts.append(cyl("s_drum", (s * 2.2, hy + 0.2, z0 + hh + 0.35), 0.78, 0.70, wall, n=12))
        parts.append(dome("s_dome", (s * 2.2, hy + 0.2, z0 + hh + 0.70), 0.82, 0.82, 0.95, gold, n=12, rings=3))
    # corner towers
    for sx in (-1, 1):
        for sy, ty in ((-1, -0.55), (1, 3.05)):
            tx = sx * 3.25
            parts.append(cyl("tower", (tx, ty, z0 + 3.05), 0.56, 6.1, wall, n=12))
            parts.append(cyl("tower_band", (tx, ty, z0 + 4.5), 0.70, 0.24, teal, n=12))
            parts.append(cyl("tower_balcony", (tx, ty, z0 + 6.15), 0.76, 0.22, gold, n=12))
            parts.append(dome("tower_dome", (tx, ty, z0 + 6.26), 0.68, 0.68, 0.95, gold, n=12, rings=3))
            parts.append(cyl("tower_spike", (tx, ty, z0 + 7.45), 0.035, 0.5, gold, n=6))
            parts.append(box("tower_win", (tx, ty - 0.57, z0 + 3.6), (0.26, 0.10, 0.62), shop))
    # red carpet + two flags
    parts.append(box("carpet", (0, -2.75, z0 + 0.02), (1.4, 2.6, 0.04), red))
    for s in (-1, 1):
        parts.append(cyl("flag_pole", (s * 2.9, -2.2, z0 + 1.9), 0.045, 3.8, dark, n=6))
        parts.append(box("flag", (s * 2.9 + 0.45, -2.2, z0 + 3.5), (0.85, 0.05, 0.55), red if s < 0 else teal))
    # two small trees in the courtyard
    for s in (-1, 1):
        parts.append(cyl("trunk", (s * 3.95, -3.1, z0 + 0.55), 0.10, 1.1, wood, n=6))
        parts.append(sphere("crown", (s * 3.95, -3.1, z0 + 1.65), 0.62, 0.62, 0.7, green, seg=8, rings=4))
    return join("lm_palace", parts)


def lm_fountain():
    plaza = mat("lm_fountain_plaza", 0xD8D2C4, rough=0.9)
    stone = mat("lm_fountain_stone", 0xC9C4BA, rough=0.85)
    light = mat("lm_fountain_light", 0xEDE8DC, rough=0.8)
    water = mat("lm_water", 0x38BDF8, rough=0.15, alpha=0.85, emit=0.25)
    jet = mat("lm_water_jet", 0xD8F3FF, rough=0.2, emit=0.9)
    green = mat("lm_leaf", 0x2E7D4F, rough=0.9)
    wood = mat("lm_trunk", 0x6B4A2F, rough=0.9)
    dark = mat("trim", 0x2B2F36)
    parts = [box("plaza", (0, 0, 0.08), (9.6, 9.6, 0.16), plaza)]
    parts.append(cyl("plaza_disc", (0, 0, 0.17), 4.35, 0.03, stone, n=20))
    # basin
    parts.append(cyl("basin_wall", (0, 0, 0.60), 3.05, 0.86, stone, n=24))
    parts.append(cyl("basin_rim", (0, 0, 1.05), 3.25, 0.16, light, n=24))
    parts.append(cyl("water", (0, 0, 0.99), 2.86, 0.05, water, n=24))
    # central pedestal + bowls
    parts.append(cyl("pedestal", (0, 0, 1.85), 0.55, 1.6, light, n=14))
    parts.append(cyl("bowl_mid", (0, 0, 2.72), 1.25, 0.20, light, n=18, r2=0.95))
    parts.append(cyl("bowl_mid_water", (0, 0, 2.83), 0.92, 0.04, water, n=18))
    parts.append(cyl("stem", (0, 0, 3.25), 0.30, 0.9, light, n=12))
    parts.append(cyl("bowl_top", (0, 0, 3.78), 0.72, 0.16, light, n=14, r2=0.55))
    parts.append(cyl("bowl_top_water", (0, 0, 3.87), 0.54, 0.04, water, n=14))
    parts.append(cyl("jet_top", (0, 0, 4.35), 0.07, 0.85, jet, n=8, r2=0.02))
    for k in range(6):
        a = 2 * math.pi * k / 6
        parts.append(cyl("jet_mid", (math.cos(a) * 0.95, math.sin(a) * 0.95, 3.05), 0.05, 0.5, jet, n=6, r2=0.015))
        parts.append(cyl("jet_low", (math.cos(a + 0.5) * 2.2, math.sin(a + 0.5) * 2.2, 1.35), 0.055, 0.7, jet, n=6, r2=0.02))
    # 4 benches around the basin (on the diagonals)
    for k in range(4):
        a = math.pi / 4 + k * math.pi / 2
        x, y = math.cos(a) * 4.05, math.sin(a) * 4.05
        rot = a + math.pi / 2
        parts.append(rbox("bench_seat", (x, y, 0.55), (1.5, 0.45, 0.10), rot, wood))
        parts.append(rbox("bench_back", (x + math.cos(a) * 0.22, y + math.sin(a) * 0.22, 0.86), (1.5, 0.08, 0.52), rot, wood))
        for s in (-1, 1):
            parts.append(rbox("bench_leg", (x - math.sin(rot) * s * 0.6, y + math.cos(rot) * s * 0.6, 0.38), (0.08, 0.42, 0.44), rot, dark))
    # 4 trees + 4 lamp posts at the corners
    for sx in (-1, 1):
        for sy in (-1, 1):
            x, y = sx * 4.15, sy * 4.15
            parts.append(cyl("trunk", (x, y, 0.16 + 0.8), 0.13, 1.6, wood, n=7))
            parts.append(sphere("crown", (x, y, 0.16 + 2.55), 0.95, 0.95, 1.0, green, seg=8, rings=4))
            parts.append(sphere("crown2", (x + 0.3 * sx, y - 0.25 * sy, 0.16 + 2.1), 0.62, 0.62, 0.62, green, seg=6, rings=3))
    for s in (-1, 1):
        for y in (-2.0, 2.0):
            x = s * 3.75
            parts.append(cyl("lamp_post", (x, y, 0.16 + 1.55), 0.055, 3.0, dark, n=6))
            parts.append(sphere("lamp_globe", (x, y, 0.16 + 3.2), 0.22, 0.22, 0.24, mat("lamp_glow", 0xFFF3C4, emit=1.4), seg=8, rings=4))
    return join("lm_fountain", parts)


# --------------------------------------------------------------------------- #
#  street props
# --------------------------------------------------------------------------- #
def traffic_light():
    metal = mat("metal_dark", 0x2E3440, rough=0.55, metal=0.5)
    housing = mat("signal_housing", 0x1A1E26, rough=0.6)
    yellow = mat("signal_band", 0xF6C21B, rough=0.55)
    parts = []
    px = 0.62
    parts.append(cyl("tl_base", (px, 0, 0.25), 0.17, 0.5, metal, n=8, r2=0.12))
    parts.append(cyl("tl_pole", (px, 0, 2.24), 0.075, 3.48, metal, n=8))
    parts.append(cyl("tl_band0", (px, 0, 0.82), 0.088, 0.26, yellow, n=8))
    parts.append(cyl("tl_band1", (px, 0, 1.42), 0.088, 0.26, yellow, n=8))
    parts.append(box("tl_arm", (px - 1.36, 0, 3.9), (2.9, 0.12, 0.12), metal))
    parts.append(box("tl_bracket", (px, 0, 3.84), (0.2, 0.2, 0.2), metal))
    parts.append(box("tl_hanger", (-2.05, 0, 3.82), (0.16, 0.16, 0.18), metal))
    hx, hz = -2.05, 3.18
    parts.append(box("tl_housing", (hx, 0, hz), (0.46, 0.34, 1.24), housing))
    parts.append(box("tl_backplate", (hx, 0.19, hz), (0.68, 0.05, 1.48), yellow))
    for k, dz in enumerate((0.4, 0.0, -0.4)):
        parts.append(box("tl_visor%d" % k, (hx, -0.285, hz + dz + 0.17), (0.36, 0.2, 0.04), housing))
    o = join("traffic_light", parts)
    cols = (("lamp_red", 0xFF3B30), ("lamp_yellow", 0xFFCC00), ("lamp_green", 0x34C759))
    for k, dz in enumerate((0.4, 0.0, -0.4)):
        m = mat(cols[k][0], cols[k][1], rough=0.3, emit=2.2)
        # separate lamp objects so the game can light the right bulb
        cyl("lamp_%d" % k, (hx, -0.19, hz + dz), 0.145, 0.05, m, axis="Y", n=12)
    return o


def street_lamp():
    metal = mat("lamp_metal", 0x3B4654, rough=0.5, metal=0.5)
    warm = mat("lamp_warm", 0xFFE9A8, rough=0.3, emit=2.2)
    parts = [
        cyl("sl_base", (0, 0, 0.24), 0.18, 0.48, metal, n=8, r2=0.13),
        cyl("sl_pole", (0, 0, 2.54), 0.07, 4.12, metal, n=8),
        box("sl_arm", (0.72, 0, 4.9), (1.55, 0.09, 0.10), metal),
        box("sl_brace", (0.28, 0, 4.68), (0.62, 0.06, 0.06), metal),
        box("sl_head", (1.50, 0, 5.02), (0.6, 0.28, 0.15), metal, top=(0.8, 0.85)),
        box("sl_lens", (1.50, 0, 4.935), (0.44, 0.2, 0.03), warm),
    ]
    return join("street_lamp", parts)


def tree():
    bark = mat("bark", 0x6B4A2F)
    lv0 = mat("leaf_dark", 0x1F6B3A)
    lv1 = mat("leaf_green", 0x2E8B4F)
    lv2 = mat("leaf_light", 0x49A85F)
    parts = [cyl("trunk", (0, 0, 0.75), 0.14, 1.5, bark, n=8, r2=0.1)]
    for (z0, z1, r, m) in ((1.05, 2.55, 1.08, lv0), (1.85, 3.15, 0.84, lv1), (2.55, 3.70, 0.6, lv2)):
        parts.append(cyl("tier", (0, 0, (z0 + z1) / 2), r, z1 - z0, m, n=8, r2=0.03))
    return join("tree", parts)


def tree_round():
    bark = mat("bark", 0x6B4A2F)
    lv1 = mat("leaf_green", 0x2E8B4F)
    lv2 = mat("leaf_light", 0x49A85F)
    parts = [
        cyl("trunk", (0, 0, 0.85), 0.15, 1.7, bark, n=8, r2=0.11),
        cyl("branch", (0.24, 0.08, 1.62), 0.07, 0.8, bark, n=6, r2=0.05),
        sphere("crown", (0, 0, 2.72), 1.12, 1.12, 0.98, lv1, seg=9, rings=5),
        sphere("crown_b", (-0.72, -0.35, 2.35), 0.66, 0.66, 0.6, lv2, seg=7, rings=4),
        sphere("crown_c", (0.75, 0.4, 2.42), 0.62, 0.62, 0.56, lv2, seg=7, rings=4),
    ]
    return join("tree_round", parts)


def bench():
    wood = mat("bench_wood", 0xA0673A, rough=0.8)
    metal = mat("metal_dark", 0x2E3440, rough=0.55, metal=0.5)
    parts = [
        box("seat", (0, 0, 0.46), (1.82, 0.5, 0.08), wood),
        box("back_top", (0, 0.27, 0.92), (1.82, 0.07, 0.17), wood),
        box("back_mid", (0, 0.27, 0.69), (1.82, 0.07, 0.17), wood),
    ]
    for sx in (-0.78, 0.78):
        parts.append(box("leg", (sx, 0.2, 0.23), (0.08, 0.08, 0.46), metal))
        parts.append(box("leg_f", (sx, -0.18, 0.23), (0.08, 0.08, 0.46), metal))
        parts.append(box("back_post", (sx, 0.25, 0.7), (0.07, 0.07, 0.6), metal))
        parts.append(box("arm", (sx, -0.02, 0.66), (0.08, 0.5, 0.06), metal))
        parts.append(box("arm_post", (sx, -0.24, 0.57), (0.07, 0.07, 0.18), metal))
        parts.append(box("rail", (sx, 0.03, 0.34), (0.06, 0.44, 0.06), metal))
    return join("bench", parts)


def bus_stop():
    frame = mat("stop_frame", 0x2C3E50, rough=0.5, metal=0.4)
    glass = mat("glass_panel", 0x9FD8E8, rough=0.1, alpha=0.45)
    panel = mat("stop_panel", 0x1F6FA8, rough=0.6)
    white = mat("white", 0xF2F4F7, rough=0.7)
    wood = mat("bench_wood", 0xA0673A, rough=0.8)
    sign_m = mat("stop_sign", 0x1D4ED8, rough=0.5)
    parts = [
        box("roof", (0, 0, 2.5), (3.3, 1.55, 0.12), panel, top=(0.94, 0.86)),
        box("roof_trim", (0, -0.78, 2.45), (3.34, 0.1, 0.18), white),
        box("back_glass", (0, 0.62, 1.42), (2.9, 0.04, 1.85), glass),
        box("back_rail", (0, 0.62, 0.5), (2.9, 0.08, 0.08), frame),
        box("back_top", (0, 0.62, 2.36), (2.9, 0.08, 0.08), frame),
        box("side_panel", (-1.5, 0.03, 1.42), (0.05, 1.1, 1.85), panel),
        box("ad_white", (-1.53, 0.03, 1.55), (0.02, 0.8, 0.9), white),
        box("ad_strip1", (-1.548, 0.03, 1.78), (0.012, 0.6, 0.14), panel),
        box("ad_strip2", (-1.548, 0.03, 1.42), (0.012, 0.6, 0.1), panel),
        box("bench_seat", (0.1, 0.36, 0.48), (1.9, 0.42, 0.07), wood),
        box("bench_leg_a", (-0.6, 0.36, 0.24), (0.08, 0.36, 0.48), frame),
        box("bench_leg_b", (0.8, 0.36, 0.24), (0.08, 0.36, 0.48), frame),
        cyl("sign_pole", (1.5, 1.0, 1.45), 0.055, 2.9, frame, n=8),
        box("sign_board", (1.5, 1.0, 2.78), (0.72, 0.1, 0.5), sign_m),
    ]
    for x in (-1.5, 1.5):
        for y in (0.62, -0.55):
            parts.append(box("post", (x, y, 1.25), (0.1, 0.1, 2.5), frame))
    parts.append(text_mesh("bus_txt", "BUS", 0.24, white, (1.5, 0.938, 2.78), "front", 0.012))
    return join("bus_stop", parts)


def taxi_stand():
    metal = mat("stand_metal", 0x2E3440, rough=0.5, metal=0.5)
    yellow = mat("sign_yellow", 0xF6C21B, rough=0.5)
    dark = mat("sign_dark", 0x14213D, rough=0.6)
    parts = [
        cyl("stand_base", (0, 0, 0.08), 0.36, 0.16, metal, n=10, r2=0.28),
        cyl("stand_pole", (0, 0, 1.35), 0.075, 2.4, metal, n=8),
        cyl("stand_disc", (0, 0, 2.32), 0.62, 0.14, yellow, axis="Y", n=16),
        cyl("stand_inner", (0, 0, 2.32), 0.53, 0.17, dark, axis="Y", n=16),
        sphere("stand_finial", (0, 0, 2.97), 0.09, 0.09, 0.09, yellow, seg=6, rings=3),
        box("stand_cap", (0, 0, 2.9), (0.2, 0.2, 0.1), metal),
    ]
    parts.append(text_mesh("taxi_txt_f", "TAXI", 0.28, yellow, (0, -0.09, 2.32), "front", 0.02))
    parts.append(text_mesh("taxi_txt_b", "TAXI", 0.28, yellow, (0, 0.09, 2.32), "back", 0.02))
    return join("taxi_stand", parts)


def cone():
    orange = mat("cone_orange", 0xF97316, rough=0.6)
    white = mat("cone_white", 0xF8FAFC, rough=0.5)
    base = mat("cone_base", 0x2B2F36, rough=0.8)
    parts = [
        box("cone_base", (0, 0, 0.025), (0.42, 0.42, 0.05), base),
        cyl("cone_body", (0, 0, 0.37), 0.17, 0.64, orange, n=8, r2=0.035),
        cyl("cone_band", (0, 0, 0.40), 0.118, 0.12, white, n=8, r2=0.088),
    ]
    return join("cone", parts)


def barrier():
    orange = mat("barrier_orange", 0xF97316, rough=0.7)
    white = mat("barrier_white", 0xF8FAFC, rough=0.7)
    metal = mat("metal_dark", 0x2E3440, rough=0.55, metal=0.5)
    parts = [box("board", (0, 0, 0.72), (1.7, 0.07, 0.32), orange)]
    for x in (-0.48, 0.48):
        parts.append(box("stripe_f", (x, -0.042, 0.72), (0.3, 0.02, 0.28), white))
        parts.append(box("stripe_b", (x, 0.042, 0.72), (0.3, 0.02, 0.28), white))
    for x in (-0.66, 0.66):
        parts.append(box("leg", (x, 0.0, 0.48), (0.08, 0.08, 0.96), metal))
        parts.append(box("foot", (x, 0.0, 0.04), (0.12, 0.56, 0.08), metal))
        parts.append(box("brace", (x, 0, 0.98), (0.08, 0.2, 0.08), metal))
    return join("barrier", parts)


def hydrant():
    red = mat("hydrant_red", 0xD62828, rough=0.5)
    darkred = mat("hydrant_cap", 0x9B1C1C, rough=0.5)
    parts = [
        cyl("hyd_base", (0, 0, 0.04), 0.19, 0.08, darkred, n=8),
        cyl("hyd_body", (0, 0, 0.33), 0.125, 0.5, red, n=8, r2=0.12),
        dome("hyd_top", (0, 0, 0.58), 0.135, 0.135, 0.16, red, n=8, rings=2),
        box("hyd_nut", (0, 0, 0.76), (0.08, 0.08, 0.07), darkred),
        cyl("hyd_noz_l", (0.16, 0, 0.45), 0.06, 0.12, darkred, axis="X", n=8),
        cyl("hyd_noz_r", (-0.16, 0, 0.45), 0.06, 0.12, darkred, axis="X", n=8),
        cyl("hyd_noz_f", (0, -0.16, 0.42), 0.075, 0.12, darkred, axis="Y", n=8),
    ]
    return join("hydrant", parts)


def trash_bin():
    green = mat("bin_green", 0x2F6B4F, rough=0.6, metal=0.2)
    dark = mat("bin_dark", 0x1E3A2F, rough=0.6)
    parts = [
        cyl("bin_body", (0, 0, 0.42), 0.24, 0.72, green, n=10, r2=0.28),
        cyl("bin_rim", (0, 0, 0.79), 0.3, 0.07, dark, n=10),
        dome("bin_lid", (0, 0, 0.825), 0.26, 0.26, 0.11, dark, n=10, rings=2),
        cyl("bin_band", (0, 0, 0.3), 0.255, 0.06, dark, n=10),
        cyl("bin_base", (0, 0, 0.03), 0.235, 0.06, dark, n=10),
    ]
    return join("trash_bin", parts)


def mailbox():
    blue = mat("mail_blue", 0x1D4ED8, rough=0.45)
    dark = mat("mail_dark", 0x1E3A8A, rough=0.5)
    white = mat("white", 0xF2F4F7, rough=0.7)
    parts = [
        box("mb_foot", (0, 0, 0.04), (0.42, 0.42, 0.08), dark),
        box("mb_pole", (0, 0, 0.55), (0.13, 0.13, 1.0), dark),
        box("mb_body", (0, 0, 1.22), (0.56, 0.48, 0.42), blue),
        box("mb_top", (0, 0, 1.46), (0.6, 0.52, 0.1), dark),
        dome("mb_cap", (0, 0, 1.51), 0.27, 0.23, 0.13, blue, n=10, rings=2),
        box("mb_slot", (0, -0.245, 1.3), (0.34, 0.03, 0.06), mat("mb_slot", 0x0B1220)),
        box("mb_plate", (0, -0.25, 1.14), (0.34, 0.03, 0.16), white),
    ]
    parts.append(text_mesh("mb_txt", "POST", 0.1, blue, (0, -0.27, 1.14), "front", 0.008))
    return join("mailbox", parts)


# --------------------------------------------------------------------------- #
#  gameplay helpers
# --------------------------------------------------------------------------- #
def pickup_ring():
    n = 24
    r_in, r_out, z0, z1 = 1.8, 2.0, 0.02, 0.07
    verts, faces = [], []
    for i in range(n):
        a = 2 * math.pi * i / n
        ca, sa = math.cos(a), math.sin(a)
        verts += [(ca * r_in, sa * r_in, z0), (ca * r_out, sa * r_out, z0),
                  (ca * r_out, sa * r_out, z1), (ca * r_in, sa * r_in, z1)]
    for i in range(n):
        a0, a1 = i * 4, ((i + 1) % n) * 4
        # outer wall
        faces += [(a0 + 1, a1 + 1, a1 + 2), (a0 + 1, a1 + 2, a0 + 2)]
        # top
        faces += [(a0 + 3, a0 + 2, a1 + 2), (a0 + 3, a1 + 2, a1 + 3)]
        # inner wall
        faces += [(a0, a0 + 3, a1 + 3), (a0, a1 + 3, a1)]
    o = mesh_obj("pickup_ring", verts, faces, mat("pickup_ring", 0x5CE1E6, rough=0.4, emit=1.6))
    return o


def arrow_3d():
    glow = mat("arrow_glow", 0xFFD43B, rough=0.4, emit=2.0)
    P = [(-0.21, 0.95), (-0.21, -0.05), (-0.62, -0.05), (0.0, -0.95),
         (0.62, -0.05), (0.21, -0.05), (0.21, 0.95)]
    n = len(P)
    verts = [(x, y, 0.0) for x, y in P] + [(x, y, 0.14) for x, y in P]
    top = [(0, 1, 5), (0, 5, 6), (2, 3, 1), (1, 3, 5), (5, 3, 4)]
    faces = [(a + 7, b + 7, c + 7) for a, b, c in top]
    faces += [(c, b, a) for a, b, c in top]
    for k in range(n):
        a, b = k, (k + 1) % n
        faces += [(a, b, b + n), (a, b + n, a + n)]
    return mesh_obj("arrow_3d", verts, faces, glow)


def garage():
    wall = mat("garage_wall", 0xE9E3D6, rough=0.85)
    trim = mat("garage_trim", 0x39424E, rough=0.7)
    roofm = mat("garage_roof", 0x32506E, rough=0.8)
    accent = mat("garage_accent", 0xD6453B, rough=0.6)
    floor_m = mat("garage_floor", 0x5B6470, rough=0.9)
    apron = mat("garage_apron", 0x4B5563, rough=0.9)
    door = mat("garage_door", 0x8C97A6, rough=0.5, metal=0.35)
    neon = mat("neon_yellow", 0xFFD43B, rough=0.3, emit=2.4)
    navy = mat("sign_navy", 0x14213D, rough=0.6)
    lamp = mat("garage_light", 0xFFF7E0, rough=0.3, emit=2.2)
    tire = mat("tire", 0x1F2328, rough=0.9)
    hub = mat("hub", 0xC9CED6, rough=0.4, metal=0.6)
    wood = mat("bench_wood", 0xA0673A, rough=0.8)
    yellow = mat("hazard_yellow", 0xF6C21B, rough=0.6)
    dark = mat("metal_dark", 0x2E3440, rough=0.55, metal=0.5)
    tool = mat("tool_red", 0xB91C1C, rough=0.5)
    grey = mat("tool_grey", 0xAAB4C2, rough=0.5, metal=0.3)
    parts = []
    # floor + entrance apron + hazard strip
    parts.append(box("g_floor", (0, 0, 0.06), (10.0, 7.0, 0.12), floor_m))
    parts.append(box("g_apron", (0, -3.42, 0.03), (7.2, 0.5, 0.06), apron))
    for k in range(7):
        parts.append(box("g_hz%d" % k, (-3.0 + k, -3.05, 0.124), (0.5, 0.16, 0.012),
                         yellow if k % 2 == 0 else trim))
    # walls + skirt
    parts.append(box("g_wall_l", (-4.85, 0.15, 1.92), (0.3, 6.7, 3.6), wall))
    parts.append(box("g_wall_r", (4.85, 0.15, 1.92), (0.3, 6.7, 3.6), wall))
    parts.append(box("g_wall_b", (0, 3.35, 1.92), (10.0, 0.3, 3.6), wall))
    parts.append(box("g_skirt_l", (-4.685, 0.15, 0.42), (0.06, 6.6, 0.6), trim))
    parts.append(box("g_skirt_r", (4.685, 0.15, 0.42), (0.06, 6.6, 0.6), trim))
    parts.append(box("g_skirt_b", (0, 3.185, 0.42), (9.4, 0.06, 0.6), trim))
    # roof
    parts.append(box("g_roof", (0, 0.02, 3.86), (10.5, 7.5, 0.28), roofm))
    parts.append(box("g_fascia", (0, -3.74, 3.86), (10.5, 0.12, 0.34), trim))
    # front pillars
    for sx in (-1, 1):
        parts.append(box("g_pillar", (sx * 4.72, -3.28, 1.92), (0.56, 0.56, 3.6), accent))
        parts.append(box("g_pillar_base", (sx * 4.72, -3.28, 0.3), (0.62, 0.62, 0.36), trim))
        for k in range(3):
            parts.append(box("g_pillar_stripe", (sx * 4.72, -3.575, 0.72 + k * 0.36),
                             (0.48, 0.03, 0.16), yellow if k % 2 == 0 else trim))
    # header + rolled shutter + tracks
    parts.append(box("g_header", (0, -3.26, 3.46), (9.0, 0.42, 0.5), trim))
    parts.append(cyl("g_roll", (0, -3.05, 3.02), 0.2, 8.4, door, axis="X", n=10))
    for sx in (-1, 1):
        parts.append(box("g_track", (sx * 4.28, -3.03, 1.68), (0.14, 0.18, 3.0), dark))
    # roof neon sign
    parts.append(box("g_sign_board", (0, -3.64, 4.27), (7.8, 0.2, 0.62), navy))
    parts.append(box("g_sign_trim_t", (0, -3.72, 4.585), (7.9, 0.08, 0.05), neon))
    parts.append(box("g_sign_trim_b", (0, -3.72, 3.955), (7.9, 0.08, 0.05), neon))
    parts.append(text_mesh("g_sign_text", "TAXI GARAGE", 0.44, neon, (0, -3.75, 4.27), "front", 0.025))
    for sx in (-2.6, 2.6):
        parts.append(box("g_sign_post", (sx, -3.62, 3.98), (0.12, 0.12, 0.26), dark))
    # ceiling lights
    for x in (-2.7, 0.0, 2.7):
        parts.append(box("g_light", (x, 0.3, 3.68), (1.5, 0.5, 0.07), lamp))
    # two-post lift
    for sx in (-1.25, 1.25):
        parts.append(box("g_lift_post", (sx, 0.6, 1.42), (0.24, 0.32, 2.6), accent))
        parts.append(box("g_lift_plate", (sx, 0.6, 0.15), (0.5, 0.6, 0.06), dark))
        for sy in (-1, 1):
            parts.append(box("g_lift_arm", (sx, 0.6 + sy * 0.75, 0.36), (0.14, 1.3, 0.1), yellow))
    parts.append(box("g_lift_beam", (0, 0.6, 2.7), (2.85, 0.32, 0.24), accent))
    parts.append(box("g_lift_ctrl", (-1.25, 0.4, 1.35), (0.3, 0.12, 0.42), yellow))
    # tool cabinet with drawers
    parts.append(box("g_cabinet", (2.7, 3.0, 0.995), (2.0, 0.55, 1.75), tool))
    for k, z in enumerate((0.52, 0.92, 1.32, 1.66)):
        parts.append(box("g_drawer%d" % k, (2.7, 2.715, z), (1.86, 0.03, 0.06), grey))
        parts.append(box("g_handle%d" % k, (2.7, 2.69, z), (0.7, 0.04, 0.04), yellow))
    # workbench + toolbox
    parts.append(box("g_bench_top", (-2.9, 3.0, 1.0), (1.9, 0.62, 0.1), wood))
    for sx in (-0.82, 0.82):
        parts.append(box("g_bench_leg", (-2.9 + sx, 3.0, 0.55), (0.1, 0.56, 0.86), trim))
    parts.append(box("g_bench_shelf", (-2.9, 3.0, 0.35), (1.75, 0.5, 0.06), trim))
    parts.append(box("g_toolbox", (-3.1, 3.0, 1.17), (0.5, 0.3, 0.24), accent))
    parts.append(box("g_toolbox_handle", (-3.1, 3.0, 1.31), (0.24, 0.05, 0.04), dark))
    # pegboard + tools on the left wall
    parts.append(box("g_pegboard", (-4.67, 0.4, 2.05), (0.05, 2.6, 1.1), mat("pegboard", 0xC9A26B, rough=0.8)))
    for k, y in enumerate((-0.55, -0.15, 0.35, 0.85)):
        parts.append(box("g_tool_bar%d" % k, (-4.64, y, 2.12), (0.04, 0.09, 0.52), dark))
        parts.append(box("g_tool_head%d" % k, (-4.64, y + 0.06, 2.36), (0.04, 0.22, 0.1), grey if k % 2 else dark))
    # tire stack
    for k in range(3):
        parts.append(cyl("g_tire%d" % k, (3.8, 2.35, 0.235 + k * 0.23), 0.42, 0.23, tire, n=12))
    parts.append(cyl("g_tire_hub", (3.8, 2.35, 0.84), 0.2, 0.04, hub, n=10))
    # oil drums
    parts.append(cyl("g_drum_a", (4.18, 0.3, 0.53), 0.27, 0.82, mat("barrel_blue", 0x2563EB, rough=0.5), n=10))
    parts.append(cyl("g_drum_b", (4.18, -0.32, 0.53), 0.27, 0.82, mat("barrel_red", 0xB91C1C, rough=0.5), n=10))
    return join("garage", parts)


# --------------------------------------------------------------------------- #
#  passengers (armature + vertex groups + 5 actions)
# --------------------------------------------------------------------------- #
X_AXIS, Y_AXIS, Z_AXIS = (1, 0, 0), (0, 1, 0), (0, 0, 1)


def qworld(bone, rots):
    """Bone-local quaternion equivalent to applying world-space rotations in order."""
    R = bone.matrix_local.to_3x3()
    q = Quaternion()
    for axis, deg in rots:
        q = Quaternion(Vector(axis), math.radians(deg)) @ q
    return (R.inverted() @ q.to_matrix() @ R).to_quaternion()


def passenger(name, cfg):
    H = cfg["H"]
    style = cfg["style"]
    skin = mat("skin", cfg["skin"], rough=0.75)
    top = mat("cloth_top", cfg["top"], rough=0.85)
    legs = mat("cloth_legs", cfg["legs"], rough=0.85)
    shoes = mat("cloth_shoes", cfg["shoes"], rough=0.7)
    hair = mat("hair", cfg["hair"], rough=0.9)
    eye = mat("eye_dark", 0x1B1B1B, rough=0.4)
    mouth = mat("mouth", 0x9B4A4A, rough=0.7)
    sleeve = cfg.get("sleeve", "long")
    upper_m = top if sleeve in ("long", "short") else skin
    lower_m = top if sleeve == "long" else skin
    pieces = []

    def part(o, bone):
        vg = o.vertex_groups.new(name=bone)
        vg.add(list(range(len(o.data.vertices))), 1.0, "REPLACE")
        pieces.append(o)
        return o

    def front(o, bone="spine"):
        return part(o, bone)

    # ---- pelvis / torso / neck / head -------------------------------------
    part(box("hips", (0, 0, 0.985), (0.36, 0.23, 0.21), legs, top=(0.95, 0.95)), "hips")
    part(box("torso", (0, 0, 1.26), (0.40, 0.235, 0.38), top, top=(1.05, 0.92)), "spine")
    part(cyl("neck", (0, 0, 1.465), 0.062, 0.12, skin, n=8), "neck")
    part(sphere("head", (0, 0, 1.645), 0.15, 0.16, 0.165, skin, seg=10, rings=6), "head")
    part(sphere("nose", (0, -0.166, 1.63), 0.03, 0.035, 0.04, skin, seg=6, rings=3), "head")
    for sx in (-1, 1):
        part(box("eye", (sx * 0.057, -0.148, 1.675), (0.035, 0.025, 0.042), eye), "head")
        part(box("brow", (sx * 0.057, -0.152, 1.712), (0.05, 0.02, 0.014), hair), "head")
        part(sphere("ear", (sx * 0.152, 0.005, 1.645), 0.028, 0.035, 0.045, skin, seg=6, rings=3), "head")
    part(box("mouth", (0, -0.152, 1.578), (0.065, 0.025, 0.018), mouth), "head")

    # hair (cap + back); fringe is skipped when a hat covers the head
    part(sphere("hair_cap", (0, 0.03, 1.675), 0.162, 0.168, 0.15, hair, seg=10, rings=5), "head")
    part(box("hair_back", (0, 0.135, 1.62), (0.28, 0.07, 0.22), hair, top=(0.9, 0.8)), "head")
    if not cfg.get("hat"):
        part(box("fringe", (0, -0.135, 1.762), (0.27, 0.05, 0.075), hair), "head")
        for sx in (-1, 1):
            part(box("sideburn", (sx * 0.147, -0.03, 1.69), (0.032, 0.09, 0.115), hair), "head")

    # ---- arms ---------------------------------------------------------------
    for sx, side in ((1, "L"), (-1, "R")):
        ax = sx * 0.265
        sh_m = top if sleeve != "none" else skin
        part(sphere("shoulder_" + side, (ax, 0, 1.405), 0.078, 0.08, 0.078, sh_m, seg=7, rings=4), "upper_arm." + side)
        part(box("uarm_" + side, (ax + sx * 0.012, 0, 1.265), (0.10, 0.125, 0.30), upper_m, top=(0.95, 1.05)), "upper_arm." + side)
        if sleeve == "short":
            part(box("sleeve_" + side, (ax + sx * 0.012, 0, 1.345), (0.122, 0.145, 0.17), top, top=(0.95, 1.0)), "upper_arm." + side)
        part(box("larm_" + side, (sx * 0.282, 0, 0.99), (0.09, 0.11, 0.28), lower_m), "lower_arm." + side)
        part(sphere("hand_" + side, (sx * 0.285, -0.005, 0.825), 0.052, 0.058, 0.072, skin, seg=7, rings=4), "lower_arm." + side)

    # ---- legs ---------------------------------------------------------------
    thigh_m = mat("cloth_shorts", cfg.get("shorts", cfg["legs"]), rough=0.85) if cfg.get("shorts") is not None else legs
    shin_m = skin if cfg.get("bare_shins") else legs
    sole_m = mat("sole", cfg.get("sole", 0xE5E7EB), rough=0.7)
    for sx, side in ((1, "L"), (-1, "R")):
        lx = sx * 0.105
        part(box("thigh_" + side, (lx, 0, 0.71), (0.145, 0.16, 0.46), thigh_m), "thigh." + side)
        part(box("shin_" + side, (lx, 0.005, 0.29), (0.115, 0.125, 0.40), shin_m, top=(0.95, 0.95)), "shin." + side)
        if cfg.get("socks"):
            socks = mat("socks", cfg["socks"], rough=0.8)
            part(box("sock_" + side, (lx, 0.005, 0.165), (0.123, 0.133, 0.12), socks), "shin." + side)
        part(box("shoe_" + side, (lx, -0.045, 0.058), (0.128, 0.275, 0.10), shoes, top=(0.9, 0.85)), "shin." + side)
        part(box("sole_" + side, (lx, -0.045, 0.016), (0.136, 0.29, 0.032), sole_m), "shin." + side)

    # ---- styles -------------------------------------------------------------
    if style == "suit":
        white = mat("shirt_white", 0xF5F5F5, rough=0.8)
        red = mat("tie_red", cfg.get("tie", 0xC0392B), rough=0.7)
        navy = mat("suit_lapel", 0x16293F, rough=0.85)
        gold = mat("brass", 0xD4A017, rough=0.4, metal=0.6)
        front(box("shirt", (0, -0.118, 1.34), (0.15, 0.03, 0.25), white, top=(1.25, 1.0)))
        front(box("tie", (0, -0.137, 1.33), (0.045, 0.022, 0.21), red))
        front(box("tie_knot", (0, -0.14, 1.45), (0.06, 0.03, 0.045), red))
        for sx in (-1, 1):
            front(box("lapel", (sx * 0.105, -0.122, 1.385), (0.06, 0.03, 0.11), navy))
        for k, z in enumerate((1.23, 1.14)):
            front(box("button%d" % k, (0.03, -0.122, z), (0.026, 0.02, 0.026), gold))
        part(box("belt", (0, 0, 1.085), (0.375, 0.245, 0.05), mat("belt", 0x11151B, rough=0.5)), "hips")
        # briefcase in the right hand
        bc = mat("briefcase", 0x6B4226, rough=0.7)
        part(box("case", (-0.36, 0.0, 0.63), (0.10, 0.36, 0.27), bc), "lower_arm.R")
        part(box("case_handle", (-0.36, 0.0, 0.80), (0.045, 0.13, 0.05), mat("case_dark", 0x3B2416)), "lower_arm.R")
        part(box("case_lock", (-0.414, 0.0, 0.66), (0.012, 0.07, 0.05), gold), "lower_arm.R")

    elif style == "tourist":
        straw = mat("straw", 0xE9C46A, rough=0.85)
        coral = mat("coral", 0xE76F51, rough=0.8)
        part(cyl("hat_brim", (0, 0.0, 1.762), 0.255, 0.028, straw, n=14), "head")
        part(dome("hat_crown", (0, 0.0, 1.775), 0.14, 0.145, 0.115, straw, n=12, rings=2), "head")
        part(cyl("hat_ribbon", (0, 0.0, 1.80), 0.146, 0.035, coral, n=12), "head")
        # long hair down the back and sides
        part(box("hair_long", (0, 0.15, 1.55), (0.27, 0.075, 0.32), hair, top=(0.92, 1.0)), "head")
        for sx in (-1, 1):
            part(box("hair_side", (sx * 0.15, 0.035, 1.575), (0.05, 0.15, 0.28), hair), "head")
        # sunglasses
        dark = mat("sunglass", 0x11151B, rough=0.3)
        part(box("glasses", (0, -0.168, 1.672), (0.215, 0.035, 0.062), dark), "head")
        for sx in (-1, 1):
            part(box("glass_arm", (sx * 0.145, -0.06, 1.673), (0.02, 0.19, 0.025), dark), "head")
        # camera on a neck strap
        cam = mat("camera", 0x263238, rough=0.5)
        front(box("camera", (0, -0.14, 1.235), (0.15, 0.055, 0.095), cam))
        front(cyl("camera_lens", (0, -0.178, 1.235), 0.042, 0.035, mat("lens", 0x90A4AE, rough=0.2, metal=0.5), axis="Y", n=10))
        strap = mat("strap", 0x37474F, rough=0.8)
        for sx in (-1, 1):
            front(box("cam_strap", (sx * 0.09, -0.122, 1.37), (0.03, 0.022, 0.24), strap))
        # flower print dots on the top
        flower = mat("flower", 0xFDE68A, rough=0.8)
        for (fx, fz) in ((-0.12, 1.32), (0.1, 1.4), (0.14, 1.24), (-0.05, 1.16), (-0.15, 1.2)):
            front(box("flower", (fx, -0.119, fz), (0.05, 0.02, 0.05), flower))
        part(box("shorts", (0, 0, 0.985), (0.37, 0.24, 0.2), coral, top=(0.95, 0.95)), "hips")

    elif style == "granny":
        bun = mat("hair_grey", cfg["hair"], rough=0.9)
        part(sphere("bun", (0, 0.165, 1.745), 0.085, 0.085, 0.085, bun, seg=8, rings=4), "head")
        dark = mat("glasses_frame", 0x3E2723, rough=0.5)
        for sx in (-1, 1):
            part(box("specs", (sx * 0.06, -0.164, 1.668), (0.075, 0.022, 0.06), dark), "head")
            part(box("specs_glass", (sx * 0.06, -0.172, 1.668), (0.055, 0.012, 0.04), mat("lens_clear", 0xCFE8F5, rough=0.1, alpha=0.55)), "head")
        part(box("specs_bridge", (0, -0.166, 1.672), (0.05, 0.02, 0.018), dark), "head")
        # white blouse collar + cardigan buttons
        white = mat("blouse", 0xF3EFE6, rough=0.8)
        front(box("collar", (0, -0.12, 1.43), (0.17, 0.03, 0.07), white, top=(0.6, 1.0)))
        for k, z in enumerate((1.3, 1.2, 1.1)):
            front(box("card_btn%d" % k, (0, -0.122, z), (0.035, 0.02, 0.035), white))
        # plaid skirt hint: side strips
        stripe = mat("skirt_stripe", 0x9C7BC0, rough=0.85)
        for sx in (-1, 1):
            part(box("skirt_stripe", (sx * 0.105, 0.0, 0.71), (0.148, 0.163, 0.44), stripe, top=(0.96, 0.96)), "thigh." + ("L" if sx > 0 else "R"))
        # cane in the right hand
        wood = mat("cane_wood", 0x7B4B2A, rough=0.7)
        part(cyl("cane", (-0.345, -0.03, 0.46), 0.02, 0.9, wood, n=6), "lower_arm.R")
        part(box("cane_handle", (-0.30, -0.03, 0.915), (0.17, 0.045, 0.045), wood), "lower_arm.R")

    elif style == "hoodie":
        hd = mat("hood_cloth", cfg.get("hood", cfg["top"]), rough=0.85)
        part(sphere("hood", (0, 0.115, 1.46), 0.175, 0.115, 0.13, hd, seg=8, rings=4), "spine")
        white = mat("cord_white", 0xF1F5F9, rough=0.7)
        for sx in (-1, 1):
            front(box("cord", (sx * 0.045, -0.125, 1.36), (0.018, 0.022, 0.16), white))
        front(box("pocket", (0, -0.122, 1.14), (0.24, 0.025, 0.11), mat("pocket_cloth", cfg.get("pocket", cfg["top"]), rough=0.85)))
        cap_m = mat("beanie", cfg.get("hat_color", cfg["top"]), rough=0.85)
        part(dome("beanie", (0, 0.012, 1.74), 0.166, 0.172, 0.125, cap_m, n=12, rings=3), "head")
        part(cyl("beanie_cuff", (0, 0.012, 1.752), 0.17, 0.06, mat("beanie_cuff", cfg.get("cuff", cfg["top"]), rough=0.9), n=12), "head")

    elif style == "athlete":
        white = mat("kit_white", 0xF8FAFC, rough=0.8)
        blue = mat("shorts_blue", cfg["shorts"], rough=0.8)
        for sx in (-1, 1):
            front(box("jersey_trim", (sx * 0.17, -0.118, 1.25), (0.05, 0.024, 0.3), white))
        parts_txt = text_mesh("jersey_num", "10", 0.2, white, (0, -0.126, 1.285), "front", 0.012)
        part(parts_txt, "spine")
        part(box("headband", (0, 0.01, 1.738), (0.328, 0.336, 0.052), white), "head")
        part(box("shorts_cuff_l", (0.105, 0, 0.505), (0.152, 0.166, 0.05), white), "thigh.L")
        part(box("shorts_cuff_r", (-0.105, 0, 0.505), (0.152, 0.166, 0.05), white), "thigh.R")

    elif style == "student":
        hd = mat("hood_cloth", cfg.get("hood", cfg["top"]), rough=0.85)
        part(sphere("hood", (0, 0.115, 1.46), 0.175, 0.115, 0.13, hd, seg=8, rings=4), "spine")
        white = mat("cord_white", 0xF1F5F9, rough=0.7)
        for sx in (-1, 1):
            front(box("cord", (sx * 0.045, -0.125, 1.36), (0.018, 0.022, 0.16), white))
        front(box("pocket", (0, -0.122, 1.14), (0.24, 0.025, 0.11), mat("pocket_cloth", cfg.get("pocket", cfg["top"]), rough=0.85)))
        cap_m = mat("cap_blue", cfg["hat_color"], rough=0.75)
        part(dome("cap", (0, 0.012, 1.74), 0.168, 0.174, 0.1, cap_m, n=12, rings=3), "head")
        part(box("cap_brim", (0, -0.235, 1.752), (0.25, 0.16, 0.03), cap_m, top=(0.8, 0.9)), "head")
        part(sphere("cap_button", (0, 0.012, 1.842), 0.028, 0.028, 0.022, cap_m, seg=6, rings=3), "head")

    # backpack for hoodie / student styles
    if cfg.get("backpack"):
        bp = mat("backpack", cfg["backpack"], rough=0.8)
        part(box("backpack", (0, 0.17, 1.27), (0.30, 0.15, 0.36), bp, top=(0.9, 0.85)), "spine")
        part(box("bp_pocket", (0, 0.252, 1.19), (0.21, 0.035, 0.15), mat("backpack_pocket", cfg.get("backpack_pocket", cfg["backpack"]), rough=0.8)), "spine")
        part(box("bp_zip", (0, 0.25, 1.38), (0.24, 0.03, 0.025), mat("zip_dark", 0x1F2937, rough=0.6)), "spine")

    body = join(name + "_mesh", pieces)
    body.data.update()

    # scale to the exact target height
    zmax = max(v.co.z for v in body.data.vertices)
    s = H / zmax
    body.data.transform(Matrix.Scale(s, 4))
    body.data.update()

    # ---- armature -----------------------------------------------------------
    BONES = [
        ("root", None, (0, 0, 0), (0, 0, 0.12)),
        ("hips", "root", (0, 0, 0.95), (0, 0, 1.08)),
        ("spine", "hips", (0, 0, 1.08), (0, 0, 1.44)),
        ("neck", "spine", (0, 0, 1.44), (0, 0, 1.52)),
        ("head", "neck", (0, 0, 1.52), (0, 0, 1.80)),
        ("upper_arm.L", "spine", (0.265, 0, 1.40), (0.28, 0, 1.12)),
        ("lower_arm.L", "upper_arm.L", (0.28, 0, 1.12), (0.29, 0, 0.84)),
        ("upper_arm.R", "spine", (-0.265, 0, 1.40), (-0.28, 0, 1.12)),
        ("lower_arm.R", "upper_arm.R", (-0.28, 0, 1.12), (-0.29, 0, 0.84)),
        ("thigh.L", "hips", (0.105, 0, 0.94), (0.105, 0, 0.48)),
        ("shin.L", "thigh.L", (0.105, 0, 0.48), (0.105, 0, 0.06)),
        ("thigh.R", "hips", (-0.105, 0, 0.94), (-0.105, 0, 0.48)),
        ("shin.R", "thigh.R", (-0.105, 0, 0.48), (-0.105, 0, 0.06)),
    ]
    arm_data = bpy.data.armatures.new(name + "_rig")
    arm = bpy.data.objects.new(name + "_rig", arm_data)
    bpy.context.scene.collection.objects.link(arm)
    bpy.context.view_layer.objects.active = arm
    arm.select_set(True)
    bpy.ops.object.mode_set(mode="EDIT")
    for bn, parent, head, tail in BONES:
        eb = arm_data.edit_bones.new(bn)
        eb.head = Vector(head) * s
        eb.tail = Vector(tail) * s
        if parent:
            eb.parent = arm_data.edit_bones[parent]
    bpy.ops.object.mode_set(mode="OBJECT")

    body.parent = arm
    body.matrix_parent_inverse = Matrix.Identity(4)
    mod = body.modifiers.new("Armature", "ARMATURE")
    mod.object = arm

    # ---- animations ---------------------------------------------------------
    build_passenger_actions(arm, name)
    return arm, body


def _a_idle():
    return 60, {
        "spine": [(0, [(X_AXIS, 0)]), (30, [(X_AXIS, -2.5)]), (60, [(X_AXIS, 0)])],
        "head": [(0, [(Z_AXIS, 0), (X_AXIS, 0)]), (15, [(Z_AXIS, 5), (X_AXIS, 2)]), (30, [(Z_AXIS, 0), (X_AXIS, 0)]),
                 (45, [(Z_AXIS, -5), (X_AXIS, 2)]), (60, [(Z_AXIS, 0), (X_AXIS, 0)])],
        "upper_arm.L": [(0, [(X_AXIS, 3)]), (30, [(X_AXIS, -3)]), (60, [(X_AXIS, 3)])],
        "upper_arm.R": [(0, [(X_AXIS, -3)]), (30, [(X_AXIS, 3)]), (60, [(X_AXIS, -3)])],
        "lower_arm.L": [(0, [(X_AXIS, -6)]), (30, [(X_AXIS, -12)]), (60, [(X_AXIS, -6)])],
        "lower_arm.R": [(0, [(X_AXIS, -6)]), (30, [(X_AXIS, -12)]), (60, [(X_AXIS, -6)])],
    }


def _a_wave():
    return 30, {
        "upper_arm.R": [(0, [(Y_AXIS, 150), (X_AXIS, -10)]), (30, [(Y_AXIS, 150), (X_AXIS, -10)])],
        "lower_arm.R": [(0, [(Y_AXIS, -28)]), (8, [(Y_AXIS, 24)]), (15, [(Y_AXIS, -28)]), (22, [(Y_AXIS, 24)]), (30, [(Y_AXIS, -28)])],
        "upper_arm.L": [(0, [(X_AXIS, 0)]), (15, [(X_AXIS, 5)]), (30, [(X_AXIS, 0)])],
        "lower_arm.L": [(0, [(X_AXIS, -8)]), (15, [(X_AXIS, -16)]), (30, [(X_AXIS, -8)])],
        "spine": [(0, [(X_AXIS, 0), (Z_AXIS, -4)]), (15, [(X_AXIS, -2), (Z_AXIS, -8)]), (30, [(X_AXIS, 0), (Z_AXIS, -4)])],
        "head": [(0, [(Z_AXIS, -6), (Y_AXIS, 5)]), (15, [(Z_AXIS, -9), (Y_AXIS, 8)]), (30, [(Z_AXIS, -6), (Y_AXIS, 5)])],
    }


def _a_walk():
    return 24, {
        "thigh.L": [(0, [(X_AXIS, -26)]), (6, [(X_AXIS, 2)]), (12, [(X_AXIS, 30)]), (18, [(X_AXIS, 2)]), (24, [(X_AXIS, -26)])],
        "thigh.R": [(0, [(X_AXIS, 30)]), (6, [(X_AXIS, 2)]), (12, [(X_AXIS, -26)]), (18, [(X_AXIS, 2)]), (24, [(X_AXIS, 30)])],
        "shin.L": [(0, [(X_AXIS, 8)]), (6, [(X_AXIS, 6)]), (12, [(X_AXIS, 14)]), (18, [(X_AXIS, 48)]), (24, [(X_AXIS, 8)])],
        "shin.R": [(0, [(X_AXIS, 14)]), (6, [(X_AXIS, 48)]), (12, [(X_AXIS, 8)]), (18, [(X_AXIS, 6)]), (24, [(X_AXIS, 14)])],
        "upper_arm.L": [(0, [(X_AXIS, 24)]), (12, [(X_AXIS, -24)]), (24, [(X_AXIS, 24)])],
        "upper_arm.R": [(0, [(X_AXIS, -24)]), (12, [(X_AXIS, 24)]), (24, [(X_AXIS, -24)])],
        "lower_arm.L": [(0, [(X_AXIS, -12)]), (12, [(X_AXIS, -28)]), (24, [(X_AXIS, -12)])],
        "lower_arm.R": [(0, [(X_AXIS, -28)]), (12, [(X_AXIS, -12)]), (24, [(X_AXIS, -28)])],
        "spine": [(0, [(X_AXIS, 4), (Z_AXIS, 5)]), (12, [(X_AXIS, 4), (Z_AXIS, -5)]), (24, [(X_AXIS, 4), (Z_AXIS, 5)])],
        "head": [(0, [(X_AXIS, -2), (Z_AXIS, -3)]), (12, [(X_AXIS, -2), (Z_AXIS, 3)]), (24, [(X_AXIS, -2), (Z_AXIS, -3)])],
    }


def _a_enter():
    return 20, {
        "spine": [(0, [(X_AXIS, 0)]), (6, [(X_AXIS, 26)]), (13, [(X_AXIS, 34)]), (20, [(X_AXIS, 0)])],
        "head": [(0, [(X_AXIS, 0)]), (6, [(X_AXIS, 8)]), (13, [(X_AXIS, 14)]), (20, [(X_AXIS, 0)])],
        "upper_arm.R": [(0, [(X_AXIS, 0)]), (6, [(X_AXIS, -70), (Z_AXIS, 12)]), (13, [(X_AXIS, -82), (Z_AXIS, 20)]), (20, [(X_AXIS, 0)])],
        "lower_arm.R": [(0, [(X_AXIS, 0)]), (6, [(X_AXIS, -25)]), (13, [(X_AXIS, -15)]), (20, [(X_AXIS, 0)])],
        "upper_arm.L": [(0, [(X_AXIS, 0)]), (6, [(X_AXIS, -20)]), (13, [(X_AXIS, -32), (Z_AXIS, -14)]), (20, [(X_AXIS, 0)])],
        "lower_arm.L": [(0, [(X_AXIS, 0)]), (6, [(X_AXIS, -10)]), (13, [(X_AXIS, -18)]), (20, [(X_AXIS, 0)])],
        "thigh.L": [(0, [(X_AXIS, 0)]), (6, [(X_AXIS, -22)]), (13, [(X_AXIS, -30)]), (20, [(X_AXIS, 0)])],
        "thigh.R": [(0, [(X_AXIS, 0)]), (6, [(X_AXIS, -16)]), (13, [(X_AXIS, -24)]), (20, [(X_AXIS, 0)])],
        "shin.L": [(0, [(X_AXIS, 0)]), (6, [(X_AXIS, 34)]), (13, [(X_AXIS, 48)]), (20, [(X_AXIS, 0)])],
        "shin.R": [(0, [(X_AXIS, 0)]), (6, [(X_AXIS, 26)]), (13, [(X_AXIS, 40)]), (20, [(X_AXIS, 0)])],
    }


def _a_cheer():
    return 24, {
        "upper_arm.L": [(0, [(Y_AXIS, -150), (X_AXIS, -8)]), (6, [(Y_AXIS, -168), (X_AXIS, -8)]), (12, [(Y_AXIS, -148), (X_AXIS, -8)]),
                        (18, [(Y_AXIS, -168), (X_AXIS, -8)]), (24, [(Y_AXIS, -150), (X_AXIS, -8)])],
        "upper_arm.R": [(0, [(Y_AXIS, 150), (X_AXIS, -8)]), (6, [(Y_AXIS, 168), (X_AXIS, -8)]), (12, [(Y_AXIS, 148), (X_AXIS, -8)]),
                        (18, [(Y_AXIS, 168), (X_AXIS, -8)]), (24, [(Y_AXIS, 150), (X_AXIS, -8)])],
        "lower_arm.L": [(0, [(Y_AXIS, -22)]), (6, [(Y_AXIS, 10)]), (12, [(Y_AXIS, -22)]), (18, [(Y_AXIS, 10)]), (24, [(Y_AXIS, -22)])],
        "lower_arm.R": [(0, [(Y_AXIS, 22)]), (6, [(Y_AXIS, -10)]), (12, [(Y_AXIS, 22)]), (18, [(Y_AXIS, -10)]), (24, [(Y_AXIS, 22)])],
        "spine": [(0, [(X_AXIS, -6), (Z_AXIS, 4)]), (6, [(X_AXIS, -8), (Z_AXIS, 0)]), (12, [(X_AXIS, -6), (Z_AXIS, -4)]),
                  (18, [(X_AXIS, -8), (Z_AXIS, 0)]), (24, [(X_AXIS, -6), (Z_AXIS, 4)])],
        "head": [(0, [(X_AXIS, -10)]), (6, [(X_AXIS, -14)]), (12, [(X_AXIS, -10)]), (18, [(X_AXIS, -14)]), (24, [(X_AXIS, -10)])],
        "thigh.L": [(0, [(X_AXIS, -5)]), (24, [(X_AXIS, -5)])],
        "thigh.R": [(0, [(X_AXIS, -5)]), (24, [(X_AXIS, -5)])],
        "shin.L": [(0, [(X_AXIS, 8)]), (24, [(X_AXIS, 8)])],
        "shin.R": [(0, [(X_AXIS, 8)]), (24, [(X_AXIS, 8)])],
    }


def build_passenger_actions(arm, name):
    if arm.animation_data is None:
        arm.animation_data_create()
    for pb in arm.pose.bones:
        pb.rotation_mode = "QUATERNION"
    specs = [("Idle", _a_idle), ("Wave", _a_wave), ("Walk", _a_walk), ("Enter", _a_enter), ("Cheer", _a_cheer)]
    for act_name, fn in specs:
        end, keys = fn()
        act = bpy.data.actions.new(act_name)
        act.use_fake_user = True
        arm.animation_data.action = act
        # reset pose
        for pb in arm.pose.bones:
            pb.rotation_quaternion = Quaternion((1, 0, 0, 0))
            pb.location = (0, 0, 0)
        for bone_name, kf in keys.items():
            pb = arm.pose.bones[bone_name]
            for frame, rots in kf:
                pb.rotation_quaternion = qworld(pb.bone, rots)
                pb.keyframe_insert(data_path="rotation_quaternion", frame=frame, group=bone_name)
        # keep the slot binding tidy on slotted-action Blender builds
        try:
            if hasattr(arm.animation_data, "action_slot") and act.slots:
                arm.animation_data.action_slot = act.slots[0]
        except Exception:
            pass
    arm.animation_data.action = None
    for pb in arm.pose.bones:
        pb.rotation_quaternion = Quaternion((1, 0, 0, 0))
        pb.location = (0, 0, 0)
    try:
        bpy.context.scene.frame_start = 0
        bpy.context.scene.frame_end = 60
        bpy.context.scene.render.fps = FPS
    except Exception:
        pass


def passenger_a():
    return passenger("passenger_a", dict(H=1.81, skin=0xF0C29B, hair=0x3A2A1E, top=0x1E3A5F, legs=0x1F2937,
                                          shoes=0x11151B, sole=0x0B0E14, sleeve="long", style="suit", tie=0xC0392B))


def passenger_b():
    return passenger("passenger_b", dict(H=1.70, skin=0xE8B48C, hair=0x4A2C1A, top=0xE76F51, legs=0xE9E2CF,
                                          shoes=0x8D5524, sole=0x5D3A1A, sleeve="short", style="tourist", hat=True,
                                          shorts=0xF4A261, bare_shins=True, socks=None))


def passenger_c():
    return passenger("passenger_c", dict(H=1.85, skin=0xC98E63, hair=0x1F1A17, top=0x2E7D32, legs=0x4E342E,
                                          shoes=0xF1F5F9, sole=0xCBD5E1, sleeve="long", style="hoodie", hat=True,
                                          hood=0x256628, pocket=0x3C9140, hat_color=0xE76F51, cuff=0xC85A3F,
                                          backpack=0x4B5320, backpack_pocket=0x5C6630))


def passenger_d():
    return passenger("passenger_d", dict(H=1.62, skin=0xF3D0B6, hair=0xBFC5CC, top=0xB497D5, legs=0x6B4E8E,
                                          shoes=0x4A3B32, sole=0x2B211B, sleeve="long", style="granny", hat=True))


def passenger_e():
    return passenger("passenger_e", dict(H=1.78, skin=0x8D5524, hair=0x14110F, top=0xF97316, legs=0x1D4ED8,
                                          shoes=0xF8FAFC, sole=0xE2E8F0, sleeve="none", style="athlete", hat=True,
                                          shorts=0x1D4ED8, bare_shins=True, socks=0xF8FAFC))


def passenger_f():
    return passenger("passenger_f", dict(H=1.66, skin=0xF7D7B5, hair=0x5B3A1E, top=0xF4B400, legs=0x2563EB,
                                          shoes=0xDC2626, sole=0xF1F5F9, sleeve="long", style="student", hat=True,
                                          hood=0xE0A100, pocket=0xF7C531, hat_color=0x1D4ED8,
                                          backpack=0x0D9488, backpack_pocket=0x14B8A6))


# --------------------------------------------------------------------------- #
#  build registry + entry point
# --------------------------------------------------------------------------- #
if HERE not in sys.path:
    sys.path.insert(0, HERE)
import building_kit  # noqa: E402  (needs mat/join/mesh_obj defined above)

BUILD = {
    "taxi": lambda: car("taxi", 0xF6C21B), "taxi_lod1": taxi_lod1,
    "car_sedan": lambda: car("sedan", 0x3B82F6), "car_hatch": lambda: car("hatch", 0xEF4444),
    "car_van": lambda: car("van", 0xF1F5F9), "car_pickup": lambda: car("pickup", 0x10B981),
    "bus": bus,
    "road_straight": lambda: road_tile("straight"), "road_corner": lambda: road_tile("corner"),
    "road_t": lambda: road_tile("t"), "road_cross": lambda: road_tile("cross"),
    "block_sidewalk": block_sidewalk,
    **{"building_" + chr(97 + i): (lambda k=chr(97 + i): getattr(building_kit, "building_" + k)()) for i in range(20)},
    "lm_hotel": lm_hotel, "lm_mall": lm_mall, "lm_station": lm_station,
    "lm_stadium": lm_stadium, "lm_palace": lm_palace, "lm_fountain": lm_fountain,
    "traffic_light": traffic_light, "street_lamp": street_lamp, "tree": tree, "tree_round": tree_round,
    "bench": bench, "bus_stop": bus_stop, "taxi_stand": taxi_stand, "cone": cone, "barrier": barrier,
    "hydrant": hydrant, "trash_bin": trash_bin, "mailbox": mailbox,
    "passenger_a": passenger_a, "passenger_b": passenger_b, "passenger_c": passenger_c,
    "passenger_d": passenger_d, "passenger_e": passenger_e, "passenger_f": passenger_f,
    "pickup_ring": pickup_ring, "arrow_3d": arrow_3d, "garage": garage,
}

if __name__ == "__main__":
    only = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else list(BUILD)
    bad = [n for n in only if n not in BUILD]
    if bad:
        print("UNKNOWN models:", ", ".join(bad))
        sys.exit(1)
    os.makedirs(OUT, exist_ok=True)
    for model_name in only:
        wipe()
        BUILD[model_name]()
        export_model(model_name)
    print("BUILT %d models" % len(only))
