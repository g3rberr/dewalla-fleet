"""Generate offline ODbL street labels for the Baku map.

Requires Python >=3.10, osmium 4.4.0, and buildings.py in the same directory.
Run from the project root using the same Geofabrik Azerbaijan .osm.pbf:
    python3 source/live/tools/streets.py azerbaijan-261214.osm.pbf
"""
from argparse import ArgumentParser
from bisect import bisect_right
from collections import Counter, defaultdict
import gzip
import json
import math
from pathlib import Path
import unicodedata
import osmium
from buildings import WEST, SOUTH, EAST, NORTH, project


PRIORITY = {
    'motorway': 0, 'trunk': 0, 'primary': 1, 'secondary': 2, 'tertiary': 3,
    'residential': 4, 'living_street': 4, 'unclassified': 4,
}
# Label spacing on long straight roads in baku.dwr units (about 1.7 m).
STEP = (180, 180, 125, 100, 120)


def paths(source):
    stream = osmium.FileProcessor(str(source)).with_locations()
    stream.with_filter(osmium.filter.EntityFilter(osmium.osm.WAY))
    stream.with_filter(osmium.filter.KeyFilter('highway'))
    stream.with_filter(osmium.filter.KeyFilter('name'))
    print('OSM timestamp', stream.header.get('osmosis_replication_timestamp'))
    for way in stream:
        rank = PRIORITY.get(way.tags['highway'])
        if rank is None or way.tags.get('area') == 'yes' or way.tags.get('tunnel') == 'yes':
            continue
        name = unicodedata.normalize('NFC', ' '.join(way.tags['name'].split()))
        if not name or len(name) > 90 or not name.isprintable():
            continue
        pts = []
        for node in way.nodes:
            if node.location.valid() and WEST <= node.lon <= EAST and SOUTH <= node.lat <= NORTH:
                p = project(node.lon, node.lat)
                if not pts or pts[-1] != p:
                    pts.append(p)
            else:
                if len(pts) >= 2:
                    yield name, rank, pts
                pts = []
        if len(pts) >= 2:
            yield name, rank, pts


def anchors(pts, step):
    distances = [0]
    for a, b in zip(pts, pts[1:]):
        distances.append(distances[-1] + math.dist(a, b))
    length = distances[-1]
    if length < 7:
        return

    def at(offset):
        i = min(len(pts) - 2, bisect_right(distances, offset) - 1)
        t = (offset - distances[i]) / (distances[i + 1] - distances[i])
        x, y = pts[i]
        u, v = pts[i + 1]
        return x + (u - x)*t, y + (v - y)*t

    count = max(1, round(length / step))
    width = length / count
    for i in range(count):
        middle = width * (i + 0.5)
        x, y = at(middle)
        # On winding streets, shorten the tangent to follow the local segment.
        radius = min(width / 2, step / 3)
        while radius >= 3.5:
            a, b = at(middle - radius), at(middle + radius)
            straight = math.dist(a, b) / (radius * 2)
            if straight >= 0.94:
                break
            radius /= 2
        else:
            continue
        angle = math.atan2(b[1] - a[1], b[0] - a[0])
        angle = (angle + math.pi/2) % math.pi - math.pi/2
        # Prefer long, straight segments when nearby carriageways have the same name.
        yield -radius * straight**6, round(x), round(y), max(-1.57, min(1.57, round(angle, 3)))


def encode(source):
    choices = defaultdict(list)
    for name, rank, pts in paths(source):
        choices[name].extend((rank, *sample) for sample in anchors(pts, STEP[rank]))
    labels = []
    for name, samples in sorted(choices.items()):
        selected = []
        for rank, score, x, y, angle in sorted(samples):
            if any((u-x)**2 + (v-y)**2 < (0.66 * STEP[r])**2 for u, v, r in selected):
                continue
            selected.append((x, y, rank))
            labels.append([name, x, y, angle, rank])
    if not labels:
        raise ValueError('No street labels found')
    labels.sort(key=lambda row: row[4])
    raw = json.dumps(labels, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
    packed = gzip.compress(raw, compresslevel=9, mtime=0)
    print('Labels', len(labels), 'unique names', len({row[0] for row in labels}),
          'by priority', Counter(row[4] for row in labels))
    print('Bytes', len(raw), 'gzip', len(packed))
    return packed


if __name__ == '__main__':
    parser = ArgumentParser(description=__doc__)
    parser.add_argument('pbf', type=Path)
    parser.add_argument('--output', type=Path, default=Path('dist/client/city/streets.bin'))
    args = parser.parse_args()
    data = encode(args.pbf)
    args.output.parent.mkdir(exist_ok=True, parents=True)
    args.output.write_bytes(data)
