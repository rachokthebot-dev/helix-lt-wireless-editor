"""Studio renders of the housing in glossy white, with Blender (Cycles).

    openscad -D 'part="cover"' -o cover.stl bridge.scad && openscad -D 'part="plate"' -o plate.stl bridge.scad
    /Applications/Blender.app/Contents/MacOS/Blender -b -P render.py -- [shot ...] [--samples N] [--res WxH]

Shots: front, back, top, under, exploded (default: all). PNGs go to renders/.
The STLs are in millimetres in the assembled position (z = 0 is the cover's bottom).
"""
import math, os, sys
import bpy
from mathutils import Vector

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "renders")
CENTRE = Vector((25.0, 24.8, 0.0))  # cavity centre in bridge.scad
MM = 0.001

argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
def opt(name, default):
    if name in argv:
        i = argv.index(name); v = argv[i + 1]; del argv[i:i + 2]; return v
    return default
SAMPLES = int(opt("--samples", 256))
RES = [int(x) for x in opt("--res", "1600x1200").split("x")]
SHOTS = argv or ["front", "back", "top", "under", "exploded"]


def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    sc = bpy.context.scene
    sc.render.engine = "CYCLES"
    sc.cycles.samples = SAMPLES
    sc.cycles.use_denoising = True
    try:  # GPU on Apple silicon
        prefs = bpy.context.preferences.addons["cycles"].preferences
        prefs.compute_device_type = "METAL"
        prefs.get_devices()
        for d in prefs.devices: d.use = True
        sc.cycles.device = "GPU"
    except Exception:
        pass
    sc.render.resolution_x, sc.render.resolution_y = RES
    sc.render.film_transparent = False
    sc.view_settings.view_transform = "AgX"
    sc.view_settings.look = "AgX - Base Contrast"
    sc.view_settings.exposure = 0.0
    world = bpy.data.worlds.new("studio"); sc.world = world
    world.use_nodes = True
    world.node_tree.nodes["Background"].inputs["Color"].default_value = (0.9, 0.92, 0.95, 1)
    world.node_tree.nodes["Background"].inputs["Strength"].default_value = 0.05
    return sc


def material(name, color, roughness, coat=0.0, subsurface=0.0):
    m = bpy.data.materials.new(name); m.use_nodes = True
    b = m.node_tree.nodes["Principled BSDF"]
    b.inputs["Base Color"].default_value = (*color, 1)
    b.inputs["Roughness"].default_value = roughness
    if coat:
        b.inputs["Coat Weight"].default_value = coat
        b.inputs["Coat Roughness"].default_value = 0.04
    if subsurface:  # a little light through the plastic, like a real white part
        b.inputs["Subsurface Weight"].default_value = subsurface
        b.inputs["Subsurface Radius"].default_value = (1.0, 0.9, 0.8)
        b.inputs["Subsurface Scale"].default_value = 0.002
    return m


def load(stl, mat, offset=(0, 0, 0)):
    bpy.ops.wm.stl_import(filepath=os.path.join(HERE, stl), global_scale=MM)
    o = bpy.context.selected_objects[0]
    o.location = ((-CENTRE + Vector(offset)) * MM)
    o.data.materials.append(mat)
    bpy.ops.object.shade_auto_smooth(angle=math.radians(35))
    return o


def backdrop():
    """A white sweep: floor curving up into a wall behind, so there is no horizon."""
    r, w, depth, height, n = 0.25, 1.6, 0.6, 0.8, 24
    prof = [(-depth, 0.0), (0.4 - r, 0.0)]
    prof += [(0.4 - r + r * math.sin(math.pi / 2 * i / n), r - r * math.cos(math.pi / 2 * i / n)) for i in range(1, n + 1)]
    prof += [(0.4, height)]
    verts = [(x, y, z) for x in (-w / 2, w / 2) for (y, z) in prof]
    k = len(prof)
    faces = [(i, i + 1, k + i + 1, k + i) for i in range(k - 1)]
    me = bpy.data.meshes.new("sweep"); me.from_pydata(verts, [], faces); me.update()
    o = bpy.data.objects.new("sweep", me); bpy.context.collection.objects.link(o)
    for p in me.polygons: p.use_smooth = True
    o.data.materials.append(material("backdrop", (0.010, 0.011, 0.014), 0.45))
    return o


def area(name, loc, target, size, power, color=(1, 1, 1)):
    l = bpy.data.lights.new(name, "AREA"); l.shape = "DISK"; l.size = size; l.energy = power; l.color = color
    o = bpy.data.objects.new(name, l); bpy.context.collection.objects.link(o)
    o.location = loc
    o.rotation_euler = (Vector(target) - Vector(loc)).to_track_quat("-Z", "Y").to_euler()


def lights(rot=0.0):
    c, s = math.cos(rot), math.sin(rot)
    R = lambda x, y, z: (c * x - s * y, s * x + c * y, z)
    area("key", R(-0.25, -0.22, 0.30), (0, 0, 0.01), 0.30, 9)
    area("fill", R(0.30, -0.10, 0.12), (0, 0, 0.01), 0.40, 2, (0.95, 0.97, 1.0))
    area("rim", R(0.05, 0.30, 0.22), (0, 0, 0.02), 0.25, 8)
    area("top", (0, 0, 0.45), (0, 0, 0), 0.5, 2)


def camera(loc, target, lens=85):
    cam = bpy.data.cameras.new("cam"); cam.lens = lens
    cam.dof.use_dof = True; cam.dof.aperture_fstop = 11
    o = bpy.data.objects.new("cam", cam); bpy.context.collection.objects.link(o)
    o.location = loc
    o.rotation_euler = (Vector(target) - Vector(loc)).to_track_quat("-Z", "Y").to_euler()
    cam.dof.focus_distance = (Vector(target) - Vector(loc)).length
    bpy.context.scene.camera = o


def shot(name):
    sc = reset()
    white = material("glossy white", (0.85, 0.85, 0.84), 0.18, coat=0.6)
    rot = 0.0
    if name == "under":
        # the base on its own, upside down, to show the address and the feet
        p = load("plate.stl", white)
        p.rotation_euler = (0, math.pi, 0)  # flipped about y so the address reads the right way round
        p.location = (CENTRE.x * MM, -CENTRE.y * MM, 0.0132)  # resting on its clip tips (plate top + CLIP_L)
        target, loc = (0, 0, 0.002), (0.0, -0.17, 0.25)
    else:
        load("cover.stl", white)
        if name == "exploded":
            load("plate.stl", white, (0, 0, -24)).location.z += 0.026
            for o in bpy.data.objects:
                if o.type == "MESH" and o.name.startswith("cover"): o.location.z += 0.030
        target = (0, 0, 0.016 if name != "exploded" else 0.03)
        loc = {"front": (-0.20, -0.30, 0.17), "back": (0.20, 0.30, 0.15), "top": (-0.12, -0.18, 0.33),
               "exploded": (-0.26, -0.36, 0.20)}[name]
        if name == "back":
            rot = math.pi
    backdrop() if name != "back" else backdrop().rotation_euler.__setitem__(2, math.pi)
    lights(rot)
    camera(loc, target)
    os.makedirs(OUT, exist_ok=True)
    sc.render.filepath = os.path.join(OUT, f"{name}.png")
    bpy.ops.render.render(write_still=True)
    print("wrote", sc.render.filepath)


for s in SHOTS:
    shot(s)
