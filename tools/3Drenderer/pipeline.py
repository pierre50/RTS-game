"""3Drenderer CLI: prepare a GLB, render with Blender, pack a Pixi atlas."""
import argparse
import base64
import hashlib
import io
import json
import os
from pathlib import Path
import shutil
import struct
import subprocess
import sys
import tempfile

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent


def read_glb(path):
    data = Path(path).read_bytes()
    if len(data) < 20 or struct.unpack_from('<III', data) != (0x46546C67, 2, len(data)):
        raise ValueError('Expected a valid glTF 2 binary (.glb).')
    chunks = []
    offset = 12
    while offset < len(data):
        size, kind = struct.unpack_from('<II', data, offset)
        chunks.append((kind, data[offset + 8:offset + 8 + size]))
        offset += 8 + size
    if offset != len(data) or chunks[0][0] != 0x4E4F534A:
        raise ValueError('Invalid GLB chunks.')
    return json.loads(chunks[0][1]), chunks[1:]


def write_glb(path, document, chunks):
    encoded = json.dumps(document, ensure_ascii=False, separators=(',', ':')).encode()
    encoded += b' ' * (-len(encoded) % 4)
    payload = b''.join(struct.pack('<II', len(body), kind) + body
                       for kind, body in [(0x4E4F534A, encoded), *chunks])
    Path(path).write_bytes(struct.pack('<III', 0x46546C67, 2, len(payload) + 12) + payload)


def prepare_glb(source, target, animation, equipment, rig, texture=None):
    doc, chunks = read_glb(source)
    selected = [a for a in doc.get('animations', []) if a.get('name') == animation]
    if len(selected) != 1:
        raise ValueError(f'Animation {animation!r} not found or ambiguous. Use inspect to list animations.')
    # Override the original body image before import: the supplied Buddy GLB
    # refers to a texture outside the GLB, which need not exist on this machine.
    if texture:
        Image, _, _ = pillow()
        encoded = png_data(Image.open(texture).convert('RGBA'))
        for material in doc.get('materials', []):
            if material.get('name') in rig['body_materials']:
                info = material.get('pbrMetallicRoughness', {}).get('baseColorTexture')
                if info:
                    source_index = doc['textures'][info['index']]['source']
                    doc['images'][source_index] = {'uri': encoded}
    # Embedded assets make the staged import independent of the source directory.
    for item in doc.get('buffers', []) + doc.get('images', []):
        if item.get('uri') and not item['uri'].startswith('data:'):
            raise ValueError('External GLB resources are unsupported; embed them in the GLB first.')
    doc['animations'] = selected
    nodes = doc.get('nodes', [])
    prefix = rig.get('equipment_prefix')
    candidates = {i for i, n in enumerate(nodes) if prefix and n.get('name', '').startswith(prefix) and 'mesh' in n}
    keep = set()
    groups = rig.get('equipment_groups', {})
    requested = [] if equipment == 'none' else equipment.split(',')
    for name in requested:
        patterns = groups.get(name, [name])
        matched = {i for i in candidates if nodes[i].get('name') in patterns}
        if not matched:
            raise ValueError(f'Unknown equipment {name!r}. Define it in rig.equipment_groups or use an exact node name.')
        keep |= matched
    hidden = candidates - keep
    for i in hidden:
        del nodes[i]['mesh']
    inputs = [doc['accessors'][s['input']] for s in selected[0]['samplers']]
    if not all('min' in a and 'max' in a for a in inputs):
        raise ValueError('Animation time accessors must include min/max bounds.')
    start = min(a['min'][0] for a in inputs)
    end = max(a['max'][0] for a in inputs)
    if end <= start:
        raise ValueError('Animation must have a positive duration.')
    write_glb(target, doc, chunks)
    return {'start_seconds': start, 'end_seconds': end,
            'hidden_equipment_count': len(hidden), 'selected_equipment': [nodes[i]['name'] for i in sorted(keep)]}


def load_profile(name):
    path = Path(name)
    if not path.is_file():
        path = HERE / 'profiles' / f'{name}.json'
    config = json.loads(path.read_text())
    if len(config['directions']) != len(config['yaw_degrees']) or len(config['directions']) not in (5, 8):
        raise ValueError('Profiles need 5 or 8 directions with corresponding yaw_degrees.')
    if len(set(config['directions'])) != len(config['directions']):
        raise ValueError('Directions must be unique.')
    for key in ('frames_per_direction', 'supersampling', 'samples'):
        if not isinstance(config[key], int) or config[key] < 1:
            raise ValueError(f'{key} must be a positive integer.')
    if config['animation_speed'] <= 0 or config['body_height_pixels'] <= 0:
        raise ValueError('Animation speed and body height must be positive.')
    if not 0 < config['elevation_degrees'] < 90:
        raise ValueError('Camera elevation must be between 0 and 90 degrees.')
    if len(config['canvas']) != 2 or any(not isinstance(n, int) or n < 8 for n in config['canvas']):
        raise ValueError('canvas must contain two integer dimensions of at least 8 pixels.')
    if len(config['ground_anchor']) != 2 or any(not 0 < a < n for a, n in zip(config['ground_anchor'], config['canvas'])):
        raise ValueError('ground_anchor must be inside the canvas.')
    config['reference'] = str((ROOT / config['reference']).resolve()) if config.get('reference') else None
    return config


def pillow():
    try:
        from PIL import Image, ImageDraw, ImageFont
        return Image, ImageDraw, ImageFont
    except ImportError as exc:
        raise ValueError('Install Pillow: python3 -m pip install -r tools/3Drenderer/requirements.txt') from exc


def pack_frames(images, anchor):
    Image, _, _ = pillow()
    crops = []
    for index, image in enumerate(images):
        box = image.getchannel('A').getbbox()
        if box is None:
            raise ValueError(f'Frame {index} is empty.')
        if box[0] == 0 or box[1] == 0 or box[2] == image.width or box[3] == image.height:
            raise ValueError(f'Frame {index} touches the render edge; enlarge profile.canvas or reduce body_height_pixels.')
        crops.append((image.crop(box), box))
    atlas = Image.new('RGBA', (sum(i.width + 2 for i, _ in crops), max(i.height for i, _ in crops) + 2))
    frames = {}
    x = 1
    for index, (image, box) in enumerate(crops):
        w, h = image.size
        atlas.paste(image, (x, 1))
        frames[f'{index:03d}.png'] = {
            'frame': {'x': x, 'y': 1, 'w': w, 'h': h}, 'rotated': False, 'trimmed': False,
            'spriteSourceSize': {'x': 0, 'y': 0, 'w': w, 'h': h}, 'sourceSize': {'w': w, 'h': h},
            'anchor': {'x': (anchor[0] - box[0]) / w, 'y': (anchor[1] - box[1]) / h},
        }
        x += w + 2
    return atlas, frames


def read_reference(path, config):
    Image, _, _ = pillow()
    doc = json.loads(Path(path).read_text())
    atlas = Image.open(Path(path).parent / doc['meta']['image']).convert('RGBA')
    names = sorted(doc['frames'], key=lambda n: int(n.split('.')[0].split('_')[0]))
    count = len(config['directions']) * config['frames_per_direction']
    if len(names) != count:
        raise ValueError(f'Reference contains {len(names)} frames; profile expects {count}.')
    images = []
    for name in names:
        entry = doc['frames'][name]
        f = entry['frame']
        crop = atlas.crop((f['x'], f['y'], f['x'] + f['w'], f['y'] + f['h']))
        anchor = entry['anchor']
        canvas = Image.new('RGBA', tuple(config['canvas']))
        pos = tuple(round(config['ground_anchor'][i] - anchor[k] * crop.size[i]) for i, k in enumerate(('x', 'y')))
        canvas.paste(crop, pos)
        images.append(canvas)
    return images


def png_data(image):
    buffer = io.BytesIO()
    image.save(buffer, format='PNG')
    return 'data:image/png;base64,' + base64.b64encode(buffer.getvalue()).decode()


def make_previews(output, images, masters, config):
    Image, ImageDraw, ImageFont = pillow()
    n = config['frames_per_direction']
    directions = config['directions']
    refs = read_reference(config['reference'], config) if config.get('reference') else None
    scale = 4
    cw, ch = config['canvas']
    panel_w, panel_h = cw * scale, ch * scale
    labels = {'south': 'SUD', 'southwest': 'SUD-OUEST', 'west': 'OUEST', 'northwest': 'NORD-OUEST', 'north': 'NORD',
              'northeast': 'NORD-EST', 'east': 'EST', 'southeast': 'SUD-EST'}
    font = ImageFont.load_default(size=17)
    small = ImageFont.load_default(size=13)
    rows = 2 if refs else 1
    previews = []
    for frame in range(n):
        sheet = Image.new('RGB', (panel_w * len(directions), 96 + rows * (panel_h + 28)), '#17221e')
        draw = ImageDraw.Draw(sheet)
        draw.text((20, 15), '3Drenderer / Buddy walking', fill='#f5ecd9', font=font)
        draw.text((20, 43), f'{len(directions)} directions | {n} poses | sans equipement | pixels x4 | meme cadence', fill='#b9c9b9', font=small)
        for row, source in enumerate(([refs, images] if refs else [images])):
            y0 = 96 + row * (panel_h + 28)
            draw.text((20, y0 - 20), 'VILLAGER ACTUEL' if refs and row == 0 else 'BUDDY / TEXTURE FOURNIE', fill='#e8cc8e', font=small)
            for d, name in enumerate(directions):
                x0 = d * panel_w
                draw.rectangle((x0 + 8, y0, x0 + panel_w - 8, y0 + panel_h - 5), fill='#24362c')
                draw.text((x0 + 18, y0 + 10), labels[name], fill='#8eaa95', font=small)
                ax, ay = config['ground_anchor']
                draw.line((x0 + 18, y0 + ay * scale, x0 + panel_w - 18, y0 + ay * scale), fill='#3c5544')
                draw.line((x0 + ax * scale, y0 + ay * scale - 5, x0 + ax * scale, y0 + ay * scale + 5), fill='#8eaa95')
                sprite = source[d * n + frame].resize((panel_w, panel_h), Image.Resampling.NEAREST)
                sheet.paste(sprite, (x0, y0), sprite)
        previews.append(sheet)
    previews[0].save(output / 'comparison.png')
    # GIF stores centiseconds; distribute rounding to preserve the cycle duration.
    durations = [10 * (round((i + 1) * 100 / (config['animation_speed'] * 60)) - round(i * 100 / (config['animation_speed'] * 60))) for i in range(n)]
    previews[0].save(output / 'comparison.gif', save_all=True, append_images=previews[1:], duration=durations, loop=0, disposal=2)
    # A full-cycle contact sheet makes limb motion and loop continuity inspectable.
    contact = Image.new('RGB', (config['canvas'][0] * 2 * n, 40 + len(directions) * (config['canvas'][1] * 2 + 24)), '#17221e')
    draw = ImageDraw.Draw(contact)
    draw.text((12, 10), 'BUDDY / cycle complet / pixels x2', fill='#f5ecd9', font=small)
    for d, name in enumerate(directions):
        y = 40 + d * (config['canvas'][1] * 2 + 24)
        draw.text((12, y), labels[name], fill='#e8cc8e', font=small)
        for i in range(n):
            sprite = images[d * n + i].resize((config['canvas'][0] * 2, config['canvas'][1] * 2), Image.Resampling.NEAREST)
            contact.paste(sprite, (i * sprite.width, y + 24), sprite)
    contact.save(output / 'contact-sheet.png')
    data = {
        'frames': [png_data(im) for im in images], 'masters': [png_data(im) for im in masters],
        'reference': [png_data(im) for im in refs] if refs else None,
        'directions': directions, 'count': n, 'fps': config['animation_speed'] * 60,
        'canvas': config['canvas'], 'anchor': config['ground_anchor'], 'animation': config['animation'],
    }
    template = (HERE / 'preview.html').read_text()
    (output / 'comparison.html').write_text(template.replace('/*RENDER_DATA*/null', json.dumps(data).replace('<', '\\u003c')))


def finish_render(output, config, manifest):
    Image, _, _ = pillow()
    total = len(config['directions']) * config['frames_per_direction']
    masters = [Image.open(output / 'frames' / f'{i:03d}.png').convert('RGBA') for i in range(total)]
    for index, master in enumerate(masters):
        box = master.getchannel('A').getbbox()
        if box is None or box[0] == 0 or box[1] == 0 or box[2] == master.width or box[3] == master.height:
            raise ValueError(f'Master frame {index} is empty or clipped.')
    images = [im.resize(tuple(config['canvas']), Image.Resampling.LANCZOS) for im in masters]
    # Remove sub-visible filter halos so cropping and pivots remain reproducible.
    for im in images:
        im.putalpha(im.getchannel('A').point(lambda a: 0 if a < 4 else a))
    atlas, frames = pack_frames(images, config['ground_anchor'])
    atlas.save(output / 'texture.png')
    atlas_json = {'frames': frames, 'animationSpeed': config['animation_speed'],
                  'meta': {'app': '3Drenderer', 'version': '1.0.0', 'image': 'texture.png',
                           'format': 'RGBA8888', 'size': {'w': atlas.width, 'h': atlas.height}, 'scale': 1}}
    (output / 'texture.json').write_text(json.dumps(atlas_json, indent=2) + '\n')
    make_previews(output, images, masters, config)
    manifest['checks'] = {'frame_count': total, 'frames_per_direction': config['frames_per_direction'],
                          'nonempty_and_unclipped': True, 'transparent_background': True,
                          'unique_frames_per_direction': [len({im.tobytes() for im in images[i:i + config['frames_per_direction']]})
                                                         for i in range(0, total, config['frames_per_direction'])]}
    if any(n < 2 for n in manifest['checks']['unique_frames_per_direction']):
        raise ValueError('At least one direction is static; animation selection failed.')
    manifest['render'] = json.loads((output / 'render-info.json').read_text())
    manifest['profile'] = config
    (output / 'manifest.json').write_text(json.dumps(manifest, indent=2, ensure_ascii=False) + '\n')


def render(args):
    pillow()
    config = load_profile(args.profile)
    source, texture, output = (Path(p).expanduser().resolve() for p in (args.model, args.texture, args.output))
    if not source.is_file() or not texture.is_file():
        raise ValueError('Model and texture must be existing local files.')
    if output.exists():
        raise ValueError(f'Output already exists: {output}. Choose a new directory to preserve previous renders.')
    blender = args.blender or os.environ.get('BLENDER') or shutil.which('blender')
    if not blender and Path('/Applications/Blender.app/Contents/MacOS/Blender').is_file():
        blender = '/Applications/Blender.app/Contents/MacOS/Blender'
    if not blender:
        raise ValueError('Blender not found. Set BLENDER or pass --blender /path/to/blender.')
    if args.reference:
        config['reference'] = str(Path(args.reference).resolve())
    if config.get('reference'):
        read_reference(config['reference'], config)
    config.update(animation=args.animation, texture=str(texture))
    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='.3drenderer-', dir=output.parent) as temp:
        work = Path(temp)
        model = work / 'prepared.glb'
        manifest = prepare_glb(source, model, args.animation, args.equipment, config['rig'], texture)
        manifest['inputs'] = {key: {'path': str(path), 'sha256': hashlib.sha256(path.read_bytes()).hexdigest()}
                              for key, path in [('model', source), ('texture', texture)]}
        result_dir = work / 'result'
        result_dir.mkdir()
        job = {**config, 'model': str(model), 'output': str(result_dir), 'clip': manifest}
        job_path = work / 'job.json'
        job_path.write_text(json.dumps(job))
        command = [str(blender), '--background', '--factory-startup', '--threads', str(args.threads),
                   '--python-exit-code', '1', '--python', str(HERE / 'render.py'), '--', str(job_path)]
        print(f'3Drenderer: {args.animation}, {len(config["directions"])} directions × {config["frames_per_direction"]} frames', flush=True)
        print(f'Blender log: {result_dir / "blender.log"}', flush=True)
        with (result_dir / 'blender.log').open('w') as log:
            process = subprocess.run(command, stdout=log, stderr=subprocess.STDOUT)
        if process.returncode:
            tail = (result_dir / 'blender.log').read_text(errors='replace')[-5000:]
            raise ValueError(f'Blender exited with {process.returncode}.\n{tail}')
        finish_render(result_dir, config, manifest)
        result_dir.rename(output)
    print(f'Exported {output}\nCompare: {output / "comparison.html"}', flush=True)


def main():
    parser = argparse.ArgumentParser(description='3Drenderer — GLB animations to transparent Pixi sprite atlases')
    sub = parser.add_subparsers(dest='command', required=True)
    inspect = sub.add_parser('inspect', help='List animations, materials and equipment node names')
    inspect.add_argument('--model', required=True)
    run = sub.add_parser('render', help='Render and compare a sprite animation')
    run.add_argument('--model', required=True)
    run.add_argument('--texture', required=True, help='Local PNG/JPEG texture matching the model UVs')
    run.add_argument('--animation', required=True, help='Exact GLB clip name, e.g. "Walk Empty"')
    run.add_argument('--equipment', default='none', help='none, or comma-separated profile groups / exact equipment node names')
    run.add_argument('--profile', default='villager-walking', help='Built-in name or JSON profile path')
    run.add_argument('--reference', help='Override the reference atlas JSON')
    run.add_argument('--output', required=True, help='New output directory (existing results are never overwritten)')
    run.add_argument('--blender', help='Blender executable (otherwise BLENDER, PATH, or macOS app)')
    run.add_argument('--threads', type=int, default=4)
    args = parser.parse_args()
    try:
        if args.command == 'inspect':
            doc, _ = read_glb(args.model)
            print(json.dumps({'animations': [a.get('name') for a in doc.get('animations', [])],
                              'materials': [m.get('name') for m in doc.get('materials', [])],
                              'mesh_nodes': [n.get('name') for n in doc.get('nodes', []) if 'mesh' in n]}, ensure_ascii=False, indent=2))
        else:
            if args.threads < 1:
                raise ValueError('--threads must be positive.')
            render(args)
    except (ValueError, KeyError, OSError) as exc:
        parser.exit(1, f'3Drenderer: {exc}\n')


if __name__ == '__main__':
    main()
