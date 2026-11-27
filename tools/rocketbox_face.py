# Lyra's 3D body for the phone (all of her, with a moving face): Microsoft Rocketbox Female_Adult_01 (MIT licence, free to share), with the face
# shapes the app moves: the 15 mouth shapes (visemes), the jaw, blinks and a smile. Textures are shrunk for phones.
#   blender -b --python tools/rocketbox_face.py -- <out.glb>
import bpy, os, sys

OUT = sys.argv[sys.argv.index('--') + 1:][0]
SRC = r"D:/microsoft avatar and animations/Assets/Avatars/Adults/Female_Adult_01"
KEEP = {f'AA_VI_{i:02d}' for i in range(15)} | {'AK_09_EyeBlinkLeft', 'AK_10_EyeBlinkRight', 'AK_25_JawOpen', 'AK_44_MouthSmileLeft', 'AK_45_MouthSmileRight'}
TEX = 1024

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.fbx(filepath=f"{SRC}/Export/Female_Adult_01_facial.fbx")
mesh = next(o for o in bpy.data.objects if o.type == 'MESH')

# the textures sit beside the FBX, not where it says: point at them, and shrink them
for m in mesh.data.materials:
    for n in m.node_tree.nodes:
        if n.type == 'TEX_IMAGE' and n.image:
            p = os.path.join(SRC, 'Textures', os.path.basename(n.image.filepath))
            if os.path.exists(p):
                n.image.filepath = p
                n.image.reload()
                w, h = n.image.size
                if w > TEX: n.image.scale(TEX, int(h * TEX / w))
            # specular and wrinkle maps don't matter at phone size
            if any(k in os.path.basename(p) for k in ('specular', 'wrinkle', 'normal')):
                n.image = None

# only the face shapes the app uses (each one is a full copy of her vertices in the file)
keys = mesh.data.shape_keys.key_blocks
for k in [k for k in keys if k.name != keys[0].name and not any(k.name.startswith(x) for x in KEEP)]:
    mesh.shape_key_remove(k)
print('shape keys kept:', [k.name for k in mesh.data.shape_keys.key_blocks])

bpy.ops.export_scene.gltf(filepath=OUT, export_format='GLB', export_animations=False, export_morph=True, export_morph_normal=False,
                          export_skins=True, export_image_format='WEBP', export_yup=True, export_apply=False)
print('wrote', OUT, os.path.getsize(OUT) // 1024, 'KB')
