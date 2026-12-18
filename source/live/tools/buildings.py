"""Rebuild the ODbL building footprints used by Dewalla's local Baku map.

Requires Python >= 3.10 and osmium 4.4.0. With a downloaded Geofabrik Azerbaijan
.osm.pbf, run from the project root:
    python3 source/live/tools/buildings.py azerbaijan-261214.osm.pbf
Only OSM building outlines inside the map projection are processed. No Fleet
records, vehicle coordinates, credentials or other application files are read.
"""
from argparse import ArgumentParser
from collections import Counter
import gzip
import hashlib
import math
from pathlib import Path
import re
import struct
import osmium

# Existing baku.dwr coordinates. The latitude cutoff is derived, not a crop
# around any particular route or vehicle.
WEST, NORTH, SCALE, MAX = 49.3, 40.89, 50000, 65535
ORIGIN_Y = math.degrees(math.asinh(math.tan(math.radians(NORTH))))
SOUTH = math.degrees(math.atan(math.sinh(math.radians(ORIGIN_Y - MAX / SCALE))))
EAST = WEST + MAX / SCALE
SKIP = {'no', 'demolished', 'destroyed', 'razed', 'ruins', 'proposed', 'construction'}


def project(lon, lat):
    y = math.degrees(math.asinh(math.tan(math.radians(lat))))
    return round((lon - WEST) * SCALE), round((ORIGIN_Y - y) * SCALE)


def elevation(tags):
    # Unknown is a true zero sentinel, not an asserted building height.
    value = tags.get('height', '').strip().lower().replace(',', '.')
    match = re.fullmatch(r'(\d+(?:\.\d+)?)\s*(m|metres?|meters?|ft|feet)?', value)
    if match:
        metres = float(match[1]) * (0.3048 if match[2] in ('ft', 'feet') else 1)
        if 0 < metres <= 255:
            return max(1, round(metres)), 'height'
    levels = tags.get('building:levels', '').strip().replace(',', '.')
    if re.fullmatch(r'\d+(?:\.\d+)?', levels) and 0 < float(levels) <= 85:
        return max(1, round(3 * float(levels))), 'levels'
    return 0, 'unknown'


def outline(ring):
    points = []
    for node in ring:
        if not node.location.valid():
            return None
        lon, lat = node.lon, node.lat
        if not (WEST <= lon <= EAST and SOUTH <= lat <= NORTH):
            return None
        p = project(lon, lat)
        if not points or p != points[-1]:
            points.append(p)
    if points and points[0] == points[-1]:
        points.pop()
    # A grid unit is about 1.7 m at Baku. Remove collinear points and very
    # small deviations from a long straight edge, retaining original corners.
    if len(points) > 4:
        out = []
        for i, b in enumerate(points):
            a = out[-1] if out else points[-1]
            c = points[(i+1) % len(points)]
            dx, dy = c[0] - a[0], c[1] - a[1]
            u, v = b[0] - a[0], b[1] - a[1]
            width = dx*dx + dy*dy
            if 0 < dx*u+dy*v < width and (dx*v-dy*u)**2 <= 0.16 * width:
                continue
            out.append(b)
        points = out
    if not 3 <= len(points) <= 1024:
        return None
    area2 = sum(points[i-1][0]*p[1] - p[0]*points[i-1][1] for i,p in enumerate(points))
    if abs(area2) < 3:
        return None
    if area2 < 0:
        points.reverse()
    first = points.index(min(points))
    return tuple(points[first:] + points[:first])


def area_stream(source):
    stream = osmium.FileProcessor(str(source)).with_areas()
    stream.with_filter(osmium.filter.EntityFilter(osmium.osm.AREA))
    stream.with_filter(osmium.filter.KeyFilter('building'))
    print('OSM timestamp', stream.header.get('osmosis_replication_timestamp'), flush=True)
    for area in stream:
        if area.tags.get('building', 'no') in SKIP or area.tags.get('location') == 'underground':
            continue
        for ring in area.outer_rings():
            polygon = outline(ring)
            if polygon:
                yield polygon, elevation(area.tags)


def encode(source):
    footprints = {}
    rank = {'unknown': 0, 'levels': 1, 'height': 2}
    for path, meta in area_stream(source):
        if path not in footprints or rank[meta[1]] > rank[footprints[path][1]]:
            footprints[path] = meta
    if not footprints:
        raise ValueError('No buildings found')
    print('Number of outlines',len(footprints), Counter(v[1] for v in footprints.values()))
    print('Vertices',sum(map(len, footprints)),'maximum',max(map(len, footprints)))
    # Group spatial neighbours before compression for a smaller download.
    def key(shape):
        x,y = shape[0]
        return y >> 8, x >> 8, y, x
    pairs = struct.Struct('<HH')
    raw = bytearray()
    for path in sorted(footprints, key=key):
        raw.extend(struct.pack('<BH', footprints[path][0], len(path)))
        for x,y in path:
            raw.extend(pairs.pack(x,y))
    packed = gzip.compress(raw, compresslevel=8, mtime=0)
    print('Bytes',len(raw),'gzip',len(packed),'sha256',hashlib.sha256(packed).hexdigest())
    return packed


if __name__ == '__main__':
    parser = ArgumentParser(description=__doc__)
    parser.add_argument('pbf', type=Path)
    parser.add_argument('--output', type=Path, default=Path('dist/client/city/baku.bin'))
    args = parser.parse_args()
    data = encode(args.pbf)
    args.output.parent.mkdir(exist_ok=True, parents=True)
    args.output.write_bytes(data)
