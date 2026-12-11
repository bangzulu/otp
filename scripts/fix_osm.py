#!/usr/bin/env python3
"""Rättar OSM-taggning som OTP tolkar fel, innan grafen byggs.

Hissar inlagda som linje (way med highway=elevator, t.ex. hiss 31671 och 31672 i Stadshagen)
där linjens punkter OCKSÅ är taggade highway=elevator. OTP gör då punkterna till egna
hisspunkter i stället för korsningar, så hisslinjen får färre än två korsningspunkter och
hoppas över (FewerThanTwoIntersectionNodesInElevatorWay). Resultat: stegfritt hittar ingen
väg mellan planen. Vi tar bort highway=elevator från sådana punkter, övriga taggar behålls.

    python3 scripts/fix_osm.py in.osm.pbf out.osm.pbf
"""
import sys

import osmium


class ElevatorWayNodes(osmium.SimpleHandler):
    def __init__(self):
        super().__init__()
        self.nodes = set()

    def way(self, w):
        if w.tags.get("highway") != "elevator" or len(w.nodes) < 2:
            return
        if w.nodes[0].ref == w.nodes[-1].ref:   # sluten = yta, inte en hisslinje
            return
        self.nodes.update(n.ref for n in w.nodes)


class Fix(osmium.SimpleHandler):
    def __init__(self, writer, nodes):
        super().__init__()
        self.writer, self.targets, self.fixed = writer, nodes, []

    def node(self, n):
        if n.id in self.targets and n.tags.get("highway") == "elevator":
            tags = {t.k: t.v for t in n.tags if t.k != "highway"}
            self.writer.add_node(n.replace(tags=tags))
            self.fixed.append((n.id, n.tags.get("ref", "")))
        else:
            self.writer.add_node(n)

    def way(self, w):
        self.writer.add_way(w)

    def relation(self, r):
        self.writer.add_relation(r)


def main(src, dst):
    ways = ElevatorWayNodes()
    ways.apply_file(src)
    writer = osmium.SimpleWriter(dst, overwrite=True)
    try:
        fix = Fix(writer, ways.nodes)
        fix.apply_file(src)
    finally:
        writer.close()
    print(f"fix_osm: {len(fix.fixed)} hisspunkter på hisslinjer rättade"
          + (f" (nod-id: {', '.join(str(i) for i, _ in fix.fixed[:12])}{' …' if len(fix.fixed) > 12 else ''})" if fix.fixed else ""))


if __name__ == "__main__":
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    main(sys.argv[1], sys.argv[2])
