"""Runs inside Blender. All render settings come from the resolved job JSON."""
import json
import math
from pathlib import Path
import sys

import bpy
from bpy_extras.object_utils import world_to_camera_view
from mathutils import Vector


def activate_clip(name):
    selected = 0
    for obj in bpy.context.scene.objects:
        data = obj.animation_data
        if not data:
            continue
        strips = [s for t in data.nla_tracks for s in t.strips if t.name == name]
        for track in data.nla_tracks:
            track.mute = True
        if strips:
            strip = strips[0]
            data.action = strip.action
            if hasattr(strip, 'action_slot_handle'):
                data.action_slot_handle = strip.action_slot_handle
            selected += 1
        elif not data.action or data.action.name != name:
            data.action = None
    if not selected:
        raise RuntimeError(f'No NLA bindings for animation {name!r}.')
    return selected


def vertices(objects):
    graph = bpy.context.evaluated_depsgraph_get()
    result = []
    for obj in objects:
        evaluated = obj.evaluated_get(graph)
        mesh = evaluated.to_mesh()
        result.extend(evaluated.matrix_world @ v.co for v in mesh.vertices)
        evaluated.to_mesh_clear()
    return result


def sun(name, energy, rotation):
    light = bpy.data.lights.new(name, 'SUN')
    light.energy = energy
    light.angle = math.radians(15)
    obj = bpy.data.objects.new(name, light)
    bpy.context.scene.collection.objects.link(obj)
    obj.rotation_euler = tuple(math.radians(a) for a in rotation)
    return obj


def main(job):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.render.fps = 24
    bpy.ops.import_scene.gltf(filepath=job['model'])
    bindings = activate_clip(job['animation'])
    body_materials = job['rig']['body_materials']
    body = [o for o in scene.objects if o.type == 'MESH' and any(m and m.name in body_materials for m in o.data.materials)]
    if not body:
        raise RuntimeError(f'No body meshes using {body_materials}. Update profile.rig.body_materials.')
    image = bpy.data.images.load(job['texture'], check_existing=True)
    image.colorspace_settings.name = 'sRGB'
    for name in body_materials:
        material = bpy.data.materials.get(name)
        if material is None:
            raise RuntimeError(f'Missing body material: {name}')
        material.use_nodes = True
        nodes = material.node_tree.nodes
        nodes.clear()
        output = nodes.new('ShaderNodeOutputMaterial')
        shader = nodes.new('ShaderNodeBsdfPrincipled')
        shader.inputs['Roughness'].default_value = 0.9
        shader.inputs['Metallic'].default_value = 0
        shader.inputs['Specular IOR Level'].default_value = 0.15
        texture = nodes.new('ShaderNodeTexImage')
        texture.image = image
        texture.interpolation = 'Linear'
        material.node_tree.links.new(texture.outputs['Color'], shader.inputs['Base Color'])
        # UV atlas alpha outside the islands is not body transparency.
        material.node_tree.links.new(shader.outputs['BSDF'], output.inputs['Surface'])
    equipment = set(job['clip']['selected_equipment'])
    for obj in list(scene.objects):
        if obj.type == 'MESH' and obj not in body and obj.name not in equipment:
            obj.hide_render = True
    render_meshes = body + [o for o in scene.objects if o.type == 'MESH' and o.name in equipment]
    start = job['clip']['start_seconds'] * scene.render.fps
    duration = (job['clip']['end_seconds'] - job['clip']['start_seconds']) * scene.render.fps
    count = job['frames_per_direction']
    times = [start + ((i / count + job.get('phase_offset', 0)) % 1) * duration for i in range(count)]

    def frame(value):
        integer = math.floor(value)
        scene.frame_set(integer, subframe=value - integer)
        bpy.context.view_layer.update()

    frame(start)
    orientation = bpy.data.objects.get(job['rig']['orientation_node'])
    motion_root = bpy.data.objects.get(job['rig']['motion_root'])
    if orientation is None or motion_root is None:
        raise RuntimeError('Rig orientation_node or motion_root is missing.')
    forward = orientation.matrix_world.to_3x3() @ Vector(job['rig']['forward_axis'])
    if math.hypot(forward.x, forward.y) < 1e-6:
        raise RuntimeError('Rig forward axis must be horizontal in world coordinates.')
    yaw = -math.pi / 2 - math.atan2(forward.y, forward.x)
    ground, top = float('inf'), -float('inf')
    for time in times:
        frame(time)
        points = vertices(body)
        ground = min(ground, min(v.z for v in points))
        top = max(top, max(v.z for v in points))
    height = top - ground
    if height < 1e-6:
        raise RuntimeError('Body has zero height.')
    frame(start)
    roots = [o for o in scene.objects if o.parent is None]
    normalization = bpy.data.objects.new('3Drenderer normalization', None)
    scene.collection.objects.link(normalization)
    for obj in roots:
        transform = obj.matrix_world.copy()
        obj.parent = normalization
        obj.matrix_world = transform
    normalization.rotation_euler.z = yaw
    normalization.scale = (1 / height,) * 3
    base = Vector((0, 0, -ground / height))

    def pose(value):
        normalization.location = base
        frame(value)
        # Remove horizontal root motion, retaining the body's vertical walk bounce.
        displacement = motion_root.matrix_world.translation.copy()
        normalization.location.x -= displacement.x
        normalization.location.y -= displacement.y
        bpy.context.view_layer.update()

    pose(start)
    camera_data = bpy.data.cameras.new('3Drenderer orthographic camera')
    camera = bpy.data.objects.new('3Drenderer camera', camera_data)
    scene.collection.objects.link(camera)
    scene.camera = camera
    camera_data.type = 'ORTHO'
    width, height_px = job['canvas']
    elevation = math.radians(job['elevation_degrees'])
    # Blender ortho_scale is the horizontal span for landscape images.
    vertical_span = math.cos(elevation) * height_px / job['body_height_pixels']
    camera_data.ortho_scale = vertical_span * max(1, width / height_px)
    camera_data.clip_start = 0.01
    camera_data.clip_end = 100
    anchor_x, anchor_y = job['ground_anchor']
    target_up = (anchor_y / height_px - 0.5) * vertical_span
    target_right = (0.5 - anchor_x / width) * vertical_span * width / height_px

    scene.render.engine = 'CYCLES'
    scene.cycles.device = 'CPU'
    scene.cycles.samples = job['samples']
    scene.cycles.use_denoising = True
    scene.cycles.seed = 0
    scene.cycles.use_animated_seed = False
    scene.render.film_transparent = True
    scene.render.resolution_x = width * job['supersampling']
    scene.render.resolution_y = height_px * job['supersampling']
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = 'PNG'
    scene.render.image_settings.color_mode = 'RGBA'
    scene.render.image_settings.color_depth = '8'
    scene.view_settings.view_transform = 'Standard'
    scene.view_settings.look = 'None'
    scene.view_settings.exposure = 0
    scene.view_settings.gamma = 1
    scene.world = bpy.data.worlds.new('3Drenderer ambient')
    scene.world.use_nodes = True
    scene.world.node_tree.nodes['Background'].inputs['Color'].default_value = (1, 1, 1, 1)
    scene.world.node_tree.nodes['Background'].inputs['Strength'].default_value = job['lighting']['ambient']
    key = sun('3Drenderer key', job['lighting']['key_energy'], (30, -25, -30))
    fill = sun('3Drenderer fill', job['lighting']['fill_energy'], (55, 20, 140))
    output = Path(job['output'])
    (output / 'frames').mkdir()
    frames_info = []
    for d, (direction, degrees) in enumerate(zip(job['directions'], job['yaw_degrees'])):
        angle = math.radians(degrees)
        view = Vector((math.sin(angle) * math.cos(elevation), -math.cos(angle) * math.cos(elevation), math.sin(elevation)))
        right = Vector((math.cos(angle), math.sin(angle), 0))
        up = view.cross(right)
        target = up * target_up + right * target_right
        camera.location = target + view * 8
        camera.rotation_euler = (-view).to_track_quat('-Z', 'Y').to_euler()
        # Keep the studio light direction fixed relative to the camera in every view.
        key.rotation_euler.z = math.radians(-30) + angle
        fill.rotation_euler.z = math.radians(140) + angle
        for i, time in enumerate(times):
            pose(time)
            projected = world_to_camera_view(scene, camera, Vector((0, 0, 0)))
            pivot = [projected.x * width, (1 - projected.y) * height_px]
            if max(abs(pivot[j] - job['ground_anchor'][j]) for j in range(2)) > 0.01:
                raise RuntimeError(f'Incorrect camera anchor: {pivot}')
            index = d * count + i
            scene.render.filepath = str(output / 'frames' / f'{index:03d}.png')
            bpy.ops.render.render(write_still=True)
            frames_info.append({'index': index, 'direction': direction, 'phase': i / count, 'source_frame': time, 'pivot': pivot})
            print(f'3Drenderer frame {index + 1}/{count * len(job["directions"])}: {direction}', flush=True)
    info = {'blender_version': bpy.app.version_string, 'engine': 'CYCLES CPU', 'animation_bindings': bindings,
            'body_meshes': [o.name for o in body], 'visible_meshes': [o.name for o in render_meshes],
            'source_ground_z': ground, 'source_height': height, 'source_heading_correction_degrees': math.degrees(yaw),
            'camera_elevation_degrees': job['elevation_degrees'], 'camera_ortho_scale': camera_data.ortho_scale,
            'frames': frames_info}
    (output / 'render-info.json').write_text(json.dumps(info, indent=2, ensure_ascii=False) + '\n')


main(json.loads(Path(sys.argv[sys.argv.index('--') + 1]).read_text()))
