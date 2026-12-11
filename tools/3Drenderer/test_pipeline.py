import json
from pathlib import Path
import tempfile
import unittest

from PIL import Image

import pipeline


class RendererTests(unittest.TestCase):
    def test_crop_preserves_world_pivot(self):
        image = Image.new('RGBA', (64, 64))
        image.paste((200, 150, 100, 255), (12, 10, 40, 54))
        atlas, frames = pipeline.pack_frames([image], (32, 48))
        entry = frames['000.png']
        self.assertAlmostEqual(entry['anchor']['x'] * entry['frame']['w'] + 12, 32)
        self.assertAlmostEqual(entry['anchor']['y'] * entry['frame']['h'] + 10, 48)
        self.assertEqual(atlas.getpixel((1, 1)), (200, 150, 100, 255))
        self.assertEqual(atlas.getpixel((0, 0)), (0, 0, 0, 0))

    def test_empty_and_clipped_frames_fail(self):
        for image in [Image.new('RGBA', (64, 64)), Image.new('RGBA', (64, 64), 'red')]:
            with self.assertRaises(ValueError):
                pipeline.pack_frames([image], (32, 48))

    def test_prepared_glb_keeps_skin_and_only_requested_clip(self):
        source = pipeline.ROOT / 'assets/3Drenderer/buddy-equipped.glb'
        profile = pipeline.load_profile('villager-walking')
        with tempfile.TemporaryDirectory() as temp:
            target = Path(temp) / 'prepared.glb'
            info = pipeline.prepare_glb(source, target, 'Walk Empty', 'none', profile['rig'],
                                        pipeline.ROOT / 'assets/3Drenderer/villager.png')
            doc, chunks = pipeline.read_glb(target)
            original, original_chunks = pipeline.read_glb(source)
            self.assertEqual([a['name'] for a in doc['animations']], ['Walk Empty'])
            self.assertEqual(doc['skins'], original['skins'])
            self.assertEqual(chunks, original_chunks)
            self.assertEqual(len([n for n in doc['nodes'] if 'mesh' in n]), 4)
            self.assertEqual(info['hidden_equipment_count'], 261)
            self.assertEqual(info['selected_equipment'], [])
            self.assertTrue(doc['images'][0]['uri'].startswith('data:image/png;base64,'))
            self.assertEqual((info['start_seconds'], info['end_seconds']), (0, 1))

    def test_invalid_animation_and_equipment_fail(self):
        profile = pipeline.load_profile('villager-walking')
        with tempfile.TemporaryDirectory() as temp:
            for clip, equipment in [('missing', 'none'), ('Walk Empty', 'missing')]:
                with self.assertRaises(ValueError):
                    pipeline.prepare_glb(pipeline.ROOT / 'assets/3Drenderer/buddy-equipped.glb',
                                         Path(temp) / 'prepared.glb', clip, equipment, profile['rig'],
                                         pipeline.ROOT / 'assets/3Drenderer/villager.png')

    def test_reference_contract(self):
        profile = pipeline.load_profile('villager-walking')
        self.assertEqual(profile['directions'], ['south', 'southwest', 'west', 'northwest', 'north'])
        self.assertEqual(profile['frames_per_direction'], 15)
        self.assertEqual(len(pipeline.read_reference(profile['reference'], profile)), 75)
        profile['frames_per_direction'] = 16
        with self.assertRaises(ValueError):
            pipeline.read_reference(profile['reference'], profile)


if __name__ == '__main__':
    unittest.main()
