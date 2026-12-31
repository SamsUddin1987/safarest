"""Extract vector paths and text from a PDF page for SAFAR EDGE CAD."""
import math
import base64
import re
from pathlib import Path
import fitz


def _xy(point):
    return float(point.x), float(point.y)


def _color_hex(value):
    if not value or len(value) < 3:
        return 0xFFFFFF
    r, g, b = value[:3]
    return (max(0, min(255, round(r * 255))) << 16) | (max(0, min(255, round(g * 255))) << 8) | max(0, min(255, round(b * 255)))


def _cubic(p0, p1, p2, p3, steps=16):
    result = []
    for i in range(1, steps + 1):
        t = i / steps
        mt = 1.0 - t
        x = mt**3*p0.x + 3*mt**2*t*p1.x + 3*mt*t**2*p2.x + t**3*p3.x
        y = mt**3*p0.y + 3*mt**2*t*p1.y + 3*mt*t**2*p2.y + t**3*p3.y
        result.append((x, y))
    return result


def _convert_xy(point, page_height, scale):
    # PDF coordinates start at the top-left; SAFAR EDGE's XY plane uses +Y upward.
    return {"x": round(float(point[0]) * scale, 6),
            "y": round((page_height - float(point[1])) * scale, 6),
            "z": 0.0}



def _dash_info(value):
    """Normalize PyMuPDF's PDF dash descriptor and classify common CAD styles."""
    raw = str(value or "").strip()
    numbers = []
    if raw:
        # PyMuPDF typically returns e.g. "[ 3 2 ] 0".
        match = re.search(r"\[([^\]]*)\]", raw)
        if match:
            numbers = [float(v) for v in re.findall(r"-?\d+(?:\.\d+)?", match.group(1))]
    if not numbers or all(abs(v) < 1e-9 for v in numbers):
        return "Continuous", []
    positive = [v for v in numbers if v > 1e-6]
    if len(numbers) >= 4 and len(numbers) % 2 == 0:
        linetype = "Center"
    elif positive and positive[0] <= 1.5:
        linetype = "Dotted"
    elif len(numbers) == 2:
        # A two-element PDF dash array is the common dashed/hidden family.
        # SAFAR EDGE exposes it as Dashed while retaining the exact source array.
        linetype = "Dashed"
    else:
        linetype = "Hidden"
    return linetype, numbers


def _merge_connected_paths(source_paths, tolerance=0.05):
    output = []
    groups = {}
    for index, path in enumerate(source_paths):
        if path["closed"]:
            output.append(path)
            continue
        key = (path["color"], path["layer"], path.get("linetype", "Continuous"), tuple(path.get("dash_pattern", ())), path.get("width", 0.0))
        groups.setdefault(key, []).append((index, path))

    def point_key(point):
        return (round(point[0] / tolerance), round(point[1] / tolerance))

    for _style, entries in groups.items():
        edges = []
        adjacency = {}
        for _source_index, path in entries:
            pts = path["points"]
            if len(pts) < 2:
                continue
            edge_id = len(edges)
            a_key, b_key = point_key(pts[0]), point_key(pts[-1])
            edges.append({"points": pts, "a": a_key, "b": b_key, "used": False,
                          "color": path["color"], "layer": path["layer"],
                          "linetype": path.get("linetype", "Continuous"),
                          "dash_pattern": path.get("dash_pattern", []), "width": path.get("width", 0.0)})
            adjacency.setdefault(a_key, []).append(edge_id)
            adjacency.setdefault(b_key, []).append(edge_id)

        def walk(edge_id, start_key):
            edge = edges[edge_id]
            edge["used"] = True
            pts = edge["points"] if edge["a"] == start_key else list(reversed(edge["points"]))
            chain = list(pts)
            end_key = edge["b"] if edge["a"] == start_key else edge["a"]
            while len(adjacency.get(end_key, ())) == 2:
                next_ids = [candidate for candidate in adjacency[end_key]
                            if not edges[candidate]["used"]]
                if not next_ids:
                    break
                next_id = next_ids[0]
                nxt = edges[next_id]
                nxt_points = nxt["points"] if nxt["a"] == end_key else list(reversed(nxt["points"]))
                # Avoid duplicating the shared endpoint.
                chain.extend(nxt_points[1:])
                nxt["used"] = True
                end_key = nxt["b"] if nxt["a"] == end_key else nxt["a"]
            return chain

        # Start chains at endpoints and junctions. Stop at every
        # junction (degree != 2), retaining branch topology.
        for node_key, edge_ids in adjacency.items():
            if len(edge_ids) == 2:
                continue
            for edge_id in edge_ids:
                if not edges[edge_id]["used"]:
                    chain = walk(edge_id, node_key)
                    edge = edges[edge_id]
                    output.append({"points": chain, "closed": False,
                                   "color": edge["color"], "layer": edge["layer"],
                                   "linetype": edge.get("linetype", "Continuous"),
                                   "dash_pattern": edge.get("dash_pattern", []), "width": edge.get("width", 0.0)})

        # Remaining edges form closed loops or isolated cycles.
        for edge_id, edge in enumerate(edges):
            if edge["used"]:
                continue
            chain = walk(edge_id, edge["a"])
            if len(chain) > 2 and point_key(chain[0]) == point_key(chain[-1]):
                chain[-1] = chain[0]
            output.append({"points": chain, "closed": len(chain) > 2 and
                           point_key(chain[0]) == point_key(chain[-1]),
                           "color": edge["color"], "layer": edge["layer"],
                                   "linetype": edge.get("linetype", "Continuous"),
                                   "dash_pattern": edge.get("dash_pattern", []), "width": edge.get("width", 0.0)})
    return output




def _solve_3x3(matrix, vector):
    """Solve a 3x3 linear system with pivoting; return None if singular."""
    a = [list(map(float, row)) + [float(vector[i])] for i, row in enumerate(matrix)]
    for col in range(3):
        pivot = max(range(col, 3), key=lambda row: abs(a[row][col]))
        if abs(a[pivot][col]) < 1e-12:
            return None
        a[col], a[pivot] = a[pivot], a[col]
        divisor = a[col][col]
        for j in range(col, 4):
            a[col][j] /= divisor
        for row in range(3):
            if row == col:
                continue
            factor = a[row][col]
            for j in range(col, 4):
                a[row][j] -= factor * a[col][j]
    return [a[i][3] for i in range(3)]


def _recognize_circular_path(points, closed, min_arc_degrees=12.0):
    """Fit a circle to sampled PDF geometry; conservative to avoid false positives."""
    pts = list(points or [])
    if len(pts) > 2 and math.dist(pts[0], pts[-1]) <= 1e-5:
        pts = pts[:-1]
    # A short PDF cubic fragment may be represented by only three sampled
    # points after path simplification. Permit a 3-point fit only for the
    # dedicated fragment pass (min_arc_degrees <= 5); normal whole-path
    # recognition remains deliberately conservative.
    min_points = 3 if min_arc_degrees <= 5.0 else 7
    if len(pts) < min_points:
        return None
    # Remove consecutive duplicate samples before fitting.
    clean = []
    for point in pts:
        if not clean or math.dist(point, clean[-1]) > 1e-7:
            clean.append(point)
    if len(clean) < min_points:
        return None
    # Algebraic least-squares fit: x^2+y^2 + D*x + E*y + F = 0.
    rows = [(x, y, 1.0) for x, y in clean]
    rhs = [-(x*x + y*y) for x, y in clean]
    matrix = [[sum(row[i]*row[j] for row in rows) for j in range(3)] for i in range(3)]
    vector = [sum(row[i]*v for row, v in zip(rows, rhs)) for i in range(3)]
    solution = _solve_3x3(matrix, vector)
    if not solution:
        return None
    d, e, f = solution
    cx, cy = -d/2.0, -e/2.0
    radius_sq = cx*cx + cy*cy - f
    if radius_sq <= 1e-12:
        return None
    radius = math.sqrt(radius_sq)
    residuals = [abs(math.hypot(x-cx, y-cy)-radius) for x, y in clean]
    # Tolerance is tight enough to reject ordinary polygonal loops, but allows
    # PDF cubic-curve approximation and coordinate quantisation.
    tolerance = max(0.025, radius * 0.0015)
    if max(residuals) > tolerance:
        return None
    angles = [math.atan2(y-cy, x-cx) for x, y in clean]
    unwrapped = [angles[0]]
    for angle in angles[1:]:
        delta = angle - (unwrapped[-1] % (2*math.pi))
        while delta > math.pi: delta -= 2*math.pi
        while delta < -math.pi: delta += 2*math.pi
        unwrapped.append(unwrapped[-1] + delta)
    deltas = [b-a for a, b in zip(unwrapped, unwrapped[1:]) if abs(b-a) > 1e-5]
    min_deltas = 2 if min_arc_degrees <= 5.0 else 5
    if len(deltas) < min_deltas:
        return None
    positive = sum(1 for value in deltas if value > 0)
    negative = sum(1 for value in deltas if value < 0)
    direction = 1 if positive >= negative else -1
    consistent = sum(1 for value in deltas if value * direction > 0) / len(deltas)
    if consistent < 0.92:
        return None
    sweep = abs(unwrapped[-1] - unwrapped[0])
    # Some PDF producers emit a complete circular stroke as an open path:
    # closePath=False and no repeated first point. Do not trust the PDF closure
    # flag alone. Infer a full circle only when angular coverage is near 360°
    # AND the two endpoints are geometrically close on the fitted circle.
    endpoint_gap = math.dist(clean[0], clean[-1])
    inferred_closed = (
        sweep >= math.radians(330.0) and
        endpoint_gap <= max(0.5, radius * 0.12)
    )
    if closed or inferred_closed:
        if sweep < math.radians(300):
            return None
        return {"kind": "circle", "center": (cx, cy), "radius": radius}
    if sweep < math.radians(min_arc_degrees) or sweep > math.radians(330):
        return None
    return {"kind": "arc", "center": (cx, cy), "radius": radius,
            "startAngle": unwrapped[0] % (2*math.pi),
            "sweep": min(sweep, 2*math.pi), "direction": direction}



def _group_fragmented_circular_paths(paths, center_tolerance=0.08, radius_relative_tolerance=0.003):
    """Combine separate short PDF arc fragments that lie on the same circle.

    This handles dashed/dotted circular geometry exported as many disconnected
    cubic-curve strokes. Groups are style-aware and require a consistent fitted
    centre/radius; ordinary polygons and unrelated crossings are not joined.
    Returns (reconstructed_groups, consumed_path_indices).
    """
    candidates = []
    for index, path in enumerate(paths):
        if path.get("closed"):
            continue
        fit = _recognize_circular_path(path.get("points", []), False, min_arc_degrees=3.0)
        if fit and fit.get("kind") == "arc":
            style = (path.get("color"), path.get("layer"), path.get("linetype", "Continuous"),
                     tuple(path.get("dash_pattern", ())), path.get("width", 0.0))
            candidates.append({"index": index, "path": path, "fit": fit, "style": style})

    groups = []
    for candidate in candidates:
        fit = candidate["fit"]
        match = None
        for group in groups:
            first = group[0]["fit"]
            if candidate["style"] != group[0]["style"]:
                continue
            radius_tol = max(0.035, ((fit["radius"] + first["radius"]) * 0.5) * radius_relative_tolerance)
            if (math.dist(fit["center"], first["center"]) <= max(center_tolerance, radius_tol) and
                    abs(fit["radius"] - first["radius"]) <= radius_tol):
                match = group
                break
        if match is None:
            groups.append([candidate])
        else:
            match.append(candidate)

    reconstructed, consumed = [], set()
    for group in groups:
        if len(group) < 2:
            continue
        # Average fitted centre/radius; reject a group whose aggregate residual
        # is inconsistent, preventing nearby concentric/parallel geometry joins.
        cx = sum(g["fit"]["center"][0] for g in group) / len(group)
        cy = sum(g["fit"]["center"][1] for g in group) / len(group)
        radius = sum(g["fit"]["radius"] for g in group) / len(group)
        all_points = [p for g in group for p in g["path"].get("points", [])]
        tolerance = max(0.04, radius * 0.0025)
        if any(abs(math.hypot(p[0]-cx, p[1]-cy)-radius) > tolerance for p in all_points):
            continue
        angles = sorted((math.atan2(p[1]-cy, p[0]-cx) % (2*math.pi)) for p in all_points)
        # Tiny dash fragments may contribute only three reliable samples.
        # Six aggregate angular samples are sufficient for a group-level
        # coverage estimate; the radial residual check above remains strict.
        if len(angles) < 6:
            continue
        gaps = [(angles[(i+1) % len(angles)] - angles[i]) % (2*math.pi) for i in range(len(angles))]
        gap_index = max(range(len(gaps)), key=lambda i: gaps[i])
        start = angles[(gap_index + 1) % len(angles)]
        coverage = max(0.0, 2*math.pi - gaps[gap_index])
        if coverage < math.radians(8):
            continue
        # For dashed rings, the source strokes may leave small gaps. A coverage
        # above 330 degrees is a full circle; otherwise preserve one analytic arc.
        if coverage >= math.radians(325):
            kind = "circle"
            sweep = 2*math.pi
        else:
            kind = "arc"
            sweep = coverage
        source = group[0]["path"]
        reconstructed.append({
            "kind": kind, "center": (cx, cy), "radius": radius,
            "startAngle": start, "sweep": sweep, "direction": 1,
            "path": source, "sourcePoints": all_points,
            # Separate same-radius strokes grouped along one curve are treated
            # as one logical dashed entity. The CAD renderer applies the dash
            # pattern to the reconstructed analytic path.
            "linetype": ("Dashed" if len(group) >= 2 else source.get("linetype", "Continuous")),
            "dash_pattern": source.get("dash_pattern", []),
            "fragmentCount": len(group), "indices": [g["index"] for g in group]
        })
        consumed.update(g["index"] for g in group)
    return reconstructed, consumed



def _group_progressive_chord_arcs(paths):
    """Reconstruct dashed arcs made from disconnected short chord fragments.

    First form local endpoint-neighbour components, then merge independently
    fitted components only when their circle centres/radii agree. This permits
    a genuine arc to contain a larger visual gap without joining crossings or
    unrelated nearby strokes.
    """
    style_groups = {}
    for index, path in enumerate(paths):
        if path.get("closed"):
            continue
        pts = path.get("points", [])
        if len(pts) < 2:
            continue
        length = sum(math.dist(a, b) for a, b in zip(pts, pts[1:]))
        if length <= 1e-5:
            continue
        style = (path.get("color"), path.get("layer"))
        style_groups.setdefault(style, []).append((index, path, length))

    fitted_components = []
    for _style, entries in style_groups.items():
        if len(entries) < 4:
            continue
        lengths = sorted(e[2] for e in entries)
        median_len = lengths[len(lengths) // 2]
        link_gap = max(1.0, median_len * 5.0)
        # Build a spatial index of path endpoints. The previous implementation
        # compared every path with every remaining path (quadratic complexity).
        # Nearby endpoint candidates are now found through a grid lookup.
        endpoint_cells = {}

        def cell_key(point):
            return (
                math.floor(point[0] / link_gap),
                math.floor(point[1] / link_gap)
            )

        for entry_index, (_, item, _) in enumerate(entries):
            pts = item["points"]
            for endpoint in (pts[0], pts[-1]):
                key = cell_key(endpoint)
                endpoint_cells.setdefault(key, set()).add(entry_index)

        remaining = set(range(len(entries)))

        while remaining:
            seed = remaining.pop()
            component = {seed}
            stack = [seed]

            while stack:
                cur = stack.pop()
                pcur = entries[cur][1]["points"]
                ends_cur = (pcur[0], pcur[-1])

                # A point within link_gap can only be in its own cell
                # or one of the eight neighbouring cells.
                candidate_ids = set()

                for endpoint in ends_cur:
                    cx, cy = cell_key(endpoint)

                    for dx in (-1, 0, 1):
                        for dy in (-1, 0, 1):
                            candidate_ids.update(
                                endpoint_cells.get((cx + dx, cy + dy), ())
                            )

                neighbours = []

                for j in candidate_ids.intersection(remaining):
                    pj = entries[j][1]["points"]
                    ends_j = (pj[0], pj[-1])

                    if min(
                        math.dist(a, b)
                        for a in ends_cur
                        for b in ends_j
                    ) <= link_gap:
                        neighbours.append(j)

                for j in neighbours:
                    remaining.remove(j)
                    component.add(j)
                    stack.append(j)

            if len(component) < 4:
                continue
            selected = [entries[i] for i in component]
            selected = [e for e in selected
                        if 0.25 * median_len <= e[2] <= 3.5 * median_len]
            if len(selected) < 4:
                continue
            points = [p for _, item, _ in selected for p in item["points"]]
            # Spatially deduplicate samples. The previous any(... unique)
            # scan became quadratic for large connected components.
            unique = []
            seen_cells = {}
            point_tolerance = 1e-5
            for point in points:
                cx = math.floor(point[0] / point_tolerance)
                cy = math.floor(point[1] / point_tolerance)
                duplicate = False
                for dx in (-1, 0, 1):
                    for dy in (-1, 0, 1):
                        for old in seen_cells.get((cx + dx, cy + dy), ()):
                            if math.dist(point, old) < point_tolerance:
                                duplicate = True
                                break
                        if duplicate:
                            break
                    if duplicate:
                        break
                if not duplicate:
                    unique.append(point)
                    seen_cells.setdefault((cx, cy), []).append(point)
            if len(unique) < 8:
                continue

            rows = [(x, y, 1.0) for x, y in unique]
            rhs = [-(x*x + y*y) for x, y in unique]
            matrix = [[sum(row[i]*row[j] for row in rows) for j in range(3)]
                      for i in range(3)]
            vector = [sum(row[i]*value for row, value in zip(rows, rhs))
                      for i in range(3)]
            solution = _solve_3x3(matrix, vector)
            if not solution:
                continue
            d, e, f = solution
            cx, cy = -d / 2.0, -e / 2.0
            radius_sq = cx*cx + cy*cy - f
            if radius_sq <= 1e-10:
                continue
            radius = math.sqrt(radius_sq)
            tolerance = max(0.04, radius * 0.0025)
            residuals = [abs(math.hypot(x-cx, y-cy)-radius) for x, y in unique]
            if max(residuals) > tolerance:
                continue

            angles = sorted(math.atan2(y-cy, x-cx) % (2*math.pi)
                            for x, y in unique)
            gaps = [((angles[(i+1) % len(angles)] - angles[i]) % (2*math.pi), i)
                    for i in range(len(angles))]
            largest_gap, gap_i = max(gaps)
            sweep = 2*math.pi - largest_gap
            if sweep < math.radians(8) or sweep > math.radians(350):
                continue

            tangent_scores = []
            for _, item, _ in selected:
                a, b = item["points"][0], item["points"][-1]
                mx, my = (a[0]+b[0])/2, (a[1]+b[1])/2
                vx, vy = b[0]-a[0], b[1]-a[1]
                rx, ry = mx-cx, my-cy
                denom = max(1e-12, math.hypot(vx, vy)*math.hypot(rx, ry))
                tangent_scores.append(abs((vx*rx+vy*ry)/denom))
            if sum(score <= 0.55 for score in tangent_scores) / len(tangent_scores) < 0.70:
                continue

            fitted_components.append({
                "center": (cx, cy), "radius": radius, "points": points,
                "selected": selected, "indices": [item[0] for item in selected],
                "medianLength": median_len
            })

    # Merge separated local components only when their fitted circles match.
    # This is what joins the two runs of the supplied door-swing arc.
    merged = []
    # Index representative circle centres. Search nearby cells only; this
    # avoids comparing every fitted component with every previous group.
    circle_cells = {}
    circle_cell_size = 0.12
    max_component_radius = max((c["radius"] for c in fitted_components), default=0.0)
    for component in fitted_components:
        cx_cell = math.floor(component["center"][0] / circle_cell_size)
        cy_cell = math.floor(component["center"][1] / circle_cell_size)
        target = None
        candidates = set()
        # Radius-dependent tolerances can exceed one cell, so derive a safe
        # search radius from the candidate's radius and inspect that square.
        # Use the largest possible reference radius to keep the search
        # conservative when a small candidate is compared with a large group.
        candidate_radius_tol = max(0.08, 0.003 * (component["radius"] + max_component_radius) / 2.0)
        search_cells = max(1, math.ceil(max(0.12, candidate_radius_tol * 2.0) / circle_cell_size) + 1)
        for dx in range(-search_cells, search_cells + 1):
            for dy in range(-search_cells, search_cells + 1):
                candidates.update(circle_cells.get((cx_cell + dx, cy_cell + dy), ()))
        for group_index in candidates:
            ref = merged[group_index][0]
            radius_tol = max(0.08, 0.003 * (component["radius"] + ref["radius"]) / 2)
            center_tol = max(0.12, radius_tol * 2.0)
            if (math.dist(component["center"], ref["center"]) <= center_tol and
                    abs(component["radius"] - ref["radius"]) <= radius_tol):
                target = group_index
                break
        if target is None:
            target = len(merged)
            merged.append([component])
            circle_cells.setdefault((cx_cell, cy_cell), set()).add(target)
        else:
            merged[target].append(component)

    output, consumed = [], set()
    for group in merged:
        selected = [entry for component in group for entry in component["selected"]]
        indices = [entry[0] for entry in selected]
        if len(indices) < 4:
            continue
        cx = sum(c["center"][0] * len(c["selected"]) for c in group) / sum(len(c["selected"]) for c in group)
        cy = sum(c["center"][1] * len(c["selected"]) for c in group) / sum(len(c["selected"]) for c in group)
        radius = sum(c["radius"] * len(c["selected"]) for c in group) / sum(len(c["selected"]) for c in group)
        points = [point for _, item, _ in selected for point in item["points"]]
        radial_error = max(abs(math.hypot(p[0]-cx, p[1]-cy)-radius) for p in points)
        if radial_error > max(0.05, radius * 0.003):
            continue

        angles = sorted(math.atan2(y-cy, x-cx) % (2*math.pi) for x, y in points)
        gaps = [((angles[(i+1) % len(angles)] - angles[i]) % (2*math.pi), i)
                for i in range(len(angles))]
        largest_gap, gap_i = max(gaps)
        sweep = 2*math.pi - largest_gap
        if sweep < math.radians(8) or sweep > math.radians(350):
            continue
        start_angle = angles[(gap_i+1) % len(angles)]
        kind = "circle" if sweep >= math.radians(330) else "arc"
        first = selected[0][1]
        output.append({
            "kind": kind, "center": (cx, cy), "radius": radius,
            "startAngle": start_angle,
            "sweep": 2*math.pi if kind == "circle" else sweep,
            "direction": 1, "path": first, "sourcePoints": points,
            "fragmentCount": len(selected), "indices": indices,
            "linetype": "Dashed", "dash_pattern": [group[0]["medianLength"]] * 2
        })
        consumed.update(indices)
    return output, consumed




def _group_disconnected_dash_fragments(
        paths,
        excluded_indices=None,
        min_fragments=3,
        angle_tolerance_deg=2.5,
        line_tolerance=0.8,
        min_gap=0.02,
        max_gap_to_length=8.0):

    """
    Group disconnected straight PDF strokes into logical dashed,
    hidden and centre-line CAD entities.

    Supports variable fragment lengths and gaps.
    Colour, layer, width and PDF dash descriptors are not
    mandatory matching conditions.

    Original physical dash segments are preserved.
    """

    excluded = set(excluded_indices or ())
    records = []

    for index, path in enumerate(paths):

        if index in excluded or path.get("closed"):
            continue

        pts = path.get("points") or []

        if len(pts) != 2:
            continue

        x1, y1 = pts[0]
        x2, y2 = pts[1]

        dx = x2 - x1
        dy = y2 - y1
        length = math.hypot(dx, dy)

        if length < 0.15:
            continue

        angle = math.atan2(dy, dx) % math.pi

        records.append({
            "index": index,
            "path": path,
            "points": pts,
            "length": length,
            "angle": angle,
            "midpoint": ((x1 + x2) / 2, (y1 + y2) / 2)
        })

    groups = []
    consumed = set()

    if len(records) < min_fragments:
        return groups, consumed

    angle_tolerance = math.radians(angle_tolerance_deg)

    def angle_difference(a, b):
        difference = abs(a - b) % math.pi
        return min(difference, math.pi - difference)

    def median(values):
        values = sorted(values)
        n = len(values)
        m = n // 2

        if n % 2:
            return values[m]

        return (values[m - 1] + values[m]) / 2.0

    # ---------------------------------------------------------
    # 1. Cluster fragments by direction.
    # ---------------------------------------------------------

    # Cluster directions using doubled angles.
    # This correctly treats 0 degrees and 180 degrees
    # as the same undirected line orientation.

    direction_clusters = []

    for item in records:

        matched = None

        for cluster in direction_clusters:

            sin_total = sum(
                math.sin(2 * entry["angle"])
                for entry in cluster
            )

            cos_total = sum(
                math.cos(2 * entry["angle"])
                for entry in cluster
            )

            reference = (
                math.atan2(sin_total, cos_total) / 2.0
            ) % math.pi

            if angle_difference(item["angle"], reference) <= angle_tolerance:
                matched = cluster
                break

        if matched is None:
            direction_clusters.append([item])
        else:
            matched.append(item)

    # ---------------------------------------------------------
    # 2. Separate parallel lines using perpendicular distance.
    # ---------------------------------------------------------

    baseline_clusters = []

    for direction_cluster in direction_clusters:

        sin_total = sum(
            math.sin(2 * item["angle"])
            for item in direction_cluster
        )

        cos_total = sum(
            math.cos(2 * item["angle"])
            for item in direction_cluster
        )

        reference_angle = (
            math.atan2(sin_total, cos_total) / 2.0
        ) % math.pi

        ux = math.cos(reference_angle)
        uy = math.sin(reference_angle)

        nx = -uy
        ny = ux

        for item in direction_cluster:

            mx, my = item["midpoint"]

            item["projection"] = mx * ux + my * uy
            item["offset"] = mx * nx + my * ny

        direction_cluster.sort(
            key=lambda item: item["offset"]
        )

        local_clusters = []

        for item in direction_cluster:

            matched = None

            for cluster in reversed(local_clusters):

                reference_offset = cluster[0]["offset"]

                tolerance = max(
                    line_tolerance,
                    min(item["length"], cluster[0]["length"]) * 0.04
                )

                if abs(item["offset"] - reference_offset) <= tolerance:
                    matched = cluster
                    break

                if item["offset"] - reference_offset > tolerance:
                    break

            if matched is None:
                local_clusters.append([item])
            else:
                matched.append(item)

        baseline_clusters.extend(local_clusters)

    # ---------------------------------------------------------
    # 3. Find repeated fragments along each baseline.
    # ---------------------------------------------------------

    for baseline in baseline_clusters:

        if len(baseline) < min_fragments:
            continue

        baseline.sort(
            key=lambda item: item["projection"]
        )

        run = []

        def finish_run(items):

            if len(items) < min_fragments:
                return

            indices = [item["index"] for item in items]

            if any(index in consumed for index in indices):
                return

            lengths = [item["length"] for item in items]
            median_length = median(lengths)

            if median_length <= 0:
                return

            # Permit variable-length centre-line patterns.
            # Reject only extreme isolated outliers.
            if min(lengths) < median_length * 0.08:
                return

            if max(lengths) > median_length * 12.0:
                return

            gaps = [
                items[i + 1]["projection"]
                - items[i]["projection"]
                - (
                    items[i]["projection"] -
                    items[i]["length"] / 2.0
                    - items[i]["projection"]
                    + items[i]["length"] / 2.0
                )
                for i in range(len(items) - 1)
            ]

            # Calculate actual projected end-to-start distances.
            gaps = []

            for i in range(len(items) - 1):

                current = items[i]
                following = items[i + 1]

                current_end = current["projection"] + current["length"] / 2.0
                following_start = following["projection"] - following["length"] / 2.0

                gaps.append(following_start - current_end)

            if not gaps:
                return

            for i, gap in enumerate(gaps):

                local_length = max(
                    items[i]["length"],
                    items[i + 1]["length"]
                )

                if gap < min_gap:
                    return

                if gap > max(
                    10.0,
                    local_length * max_gap_to_length
                ):
                    return

            first = items[0]["path"]

            segments = []

            for item in items:

                segments.append([
                    {
                        "x": round(item["points"][0][0], 6),
                        "y": round(item["points"][0][1], 6)
                    },
                    {
                        "x": round(item["points"][1][0], 6),
                        "y": round(item["points"][1][1], 6)
                    }
                ])

            median_gap = median(gaps)

            groups.append({
                "indices": indices,
                "segments": segments,
                "color": first.get("color"),
                "layer": first.get("layer"),
                "linetype": first.get("linetype", "Continuous"),
                "dash_pattern": first.get("dash_pattern", []),
                "width": first.get("width", 0.0),
                "fragmentCount": len(items),
                "recognitionFeatures": {
                    "medianDashLength": round(median_length, 6),
                    "medianGap": round(median_gap, 6),
                    "gapToDashRatio": round(
                        median_gap / median_length, 6
                    ),
                    "lengthVariation": round(
                        max(lengths) / min(lengths), 6
                    ),
                    "gapVariation": round(
                        max(gaps) / max(min(gaps), 1e-9), 6
                    )
                }
            })

            consumed.update(indices)

        for item in baseline:

            if not run:
                run = [item]
                continue

            previous = run[-1]

            previous_end = (
                previous["projection"] + previous["length"] / 2.0
            )

            current_start = (
                item["projection"] - item["length"] / 2.0
            )

            gap = current_start - previous_end

            local_limit = max(
                10.0,
                max(previous["length"], item["length"])
                * max_gap_to_length
            )

            if min_gap <= gap <= local_limit:
                run.append(item)
            else:
                finish_run(run)
                run = [item]

        finish_run(run)

    return groups, consumed

def extract_pdf_page(pdf_bytes, page_number=1, scale=1.0):
    # Large Django uploads are disk-backed TemporaryUploadedFile instances.
    # Accept their path directly to avoid copying the entire PDF into a second
    # Python bytes object before PyMuPDF opens it.
    if isinstance(pdf_bytes, (str, Path)):
        doc = fitz.open(str(pdf_bytes))
    else:
        doc = fitz.open(stream=pdf_bytes, filetype="pdf")
    try:
        if doc.needs_pass:
            raise ValueError("This PDF is password protected. Unlock it before importing.")
        total_pages = doc.page_count
        if page_number < 1 or page_number > total_pages:
            raise ValueError(f"Page number must be between 1 and {total_pages}.")
        page = doc.load_page(page_number - 1)
        page_height = float(page.rect.height)
        entities = []
        skipped = 0
        used_font_names = set()

        raw_paths = []
        for drawing in page.get_drawings():
            points = []
            paths = []

            def flush(closed=False):
                nonlocal points
                clean = []
                for p in points:
                    if not clean or abs(p[0]-clean[-1][0]) > 1e-6 or abs(p[1]-clean[-1][1]) > 1e-6:
                        clean.append(p)
                if len(clean) >= 2:
                    is_closed = bool(closed)
                    if len(clean) == 3 and (
                        abs(clean[0][0] - clean[-1][0]) <= 1e-6 and
                        abs(clean[0][1] - clean[-1][1]) <= 1e-6
                    ):
                        # Some PDFs encode a simple line as A->B->A and mark
                        # the drawing record closed. This is a retraced segment,
                        # not a closed polygon; normalize it to a native LINE.
                        clean.pop()
                        is_closed = False
                    if is_closed and (
                        abs(clean[0][0]-clean[-1][0]) > 1e-6 or
                        abs(clean[0][1]-clean[-1][1]) > 1e-6
                    ):
                        clean.append(clean[0])
                    paths.append({"points": clean, "closed": is_closed})
                points = []

            for item in drawing.get("items", []):
                kind = item[0]
                if kind == "l":
                    a, b = item[1], item[2]
                    if not points:
                        points.append(_xy(a))
                    elif math.dist(points[-1], _xy(a)) > 1e-4:
                        flush(False)
                        points.append(_xy(a))
                    points.append(_xy(b))
                elif kind == "c":
                    a, b, c, d = item[1], item[2], item[3], item[4]
                    if not points:
                        points.append(_xy(a))
                    elif math.dist(points[-1], _xy(a)) > 1e-4:
                        flush(False)
                        points.append(_xy(a))
                    points.extend(_cubic(a, b, c, d, steps=16))
                elif kind == "re":
                    flush(False)
                    rect = item[1]
                    corners = [(rect.x0, rect.y0), (rect.x1, rect.y0),
                               (rect.x1, rect.y1), (rect.x0, rect.y1), (rect.x0, rect.y0)]
                    paths.append({"points": corners, "closed": True})
                elif kind == "qu":
                    flush(False)
                    q = item[1]
                    corners = [_xy(q.ul), _xy(q.ur), _xy(q.lr), _xy(q.ll), _xy(q.ul)]
                    paths.append({"points": corners, "closed": True})
                else:
                    skipped += 1
            flush(bool(drawing.get("closePath")))

            color = _color_hex(drawing.get("color"))
            layer = str(drawing.get("layer") or "PDF_VECTOR")[:120]
            linetype, dash_pattern = _dash_info(drawing.get("dashes"))
            width = round(float(drawing.get("width") or 0.0), 6)
            for path in paths:
                raw_paths.append({
                    "points": path["points"],
                    "closed": path["closed"],
                    "color": color,
                    "layer": layer,
                    "linetype": linetype,
                    "dash_pattern": dash_pattern,
                    "width": width
                })

        # Reconstruct connected paths across PDF drawing records. Only join
        # endpoints that coincide within a small PDF-space tolerance. Interior
        # crossings do not connect paths; junctions with degree != 2 are kept
        # as chain boundaries so we never merge through a branch.
        merged_paths = _merge_connected_paths(raw_paths)
        regular_line_count = sum(1 for path in merged_paths if len(path["points"]) == 2)
        polyline_count = sum(1 for path in merged_paths if len(path["points"]) > 2)
        recognition_stats = {"circles": 0, "arcs": 0, "fragmentedCircles": 0,
                             "fragmentedArcs": 0, "fragmentGroups": 0,
                             "fragmentCandidates": 0, "unchangedPaths": 0}
        fragmented, consumed_fragment_indices = _group_fragmented_circular_paths(merged_paths)
        progressive, consumed_progressive_indices = _group_progressive_chord_arcs(merged_paths)
        # The progressive pass handles short straight chord strokes that cannot
        # individually pass an arc fit. Do not double-consume an existing group.
        progressive = [item for item in progressive
                       if not any(i in consumed_fragment_indices for i in item["indices"])]
        consumed_progressive_indices = {i for item in progressive for i in item["indices"]}
        fragmented.extend(progressive)
        consumed_fragment_indices.update(consumed_progressive_indices)

        # Recognize repeated disconnected dashed-line fragments.
        dash_groups, consumed_dash_indices = _group_disconnected_dash_fragments(
            merged_paths,
            excluded_indices=consumed_fragment_indices
        )

        print("\n===== SAFAR EDGE DASH RECOGNITION =====")
        print("Total merged paths:", len(merged_paths))
        print("Total dash groups:", len(dash_groups))
        print("Total consumed fragments:", len(consumed_dash_indices))

        for group_no, group in enumerate(dash_groups, 1):
            print(
                "GROUP", group_no,
                "Fragments:", group.get("fragmentCount"),
                "Features:", group.get("recognitionFeatures")
            )

        print("=======================================\n")

        dash_groups_by_start = {
            min(group["indices"]): group
            for group in dash_groups
        }

        recognition_stats["dashFragmentGroups"] = len(dash_groups)

        recognition_stats["dashFragmentSegments"] = sum(
            group["fragmentCount"] for group in dash_groups
        )

        recognition_stats["progressiveArcGroups"] = len(progressive)
        recognition_stats["fragmentCandidates"] = sum(
            1 for candidate_path in merged_paths
            if not candidate_path.get("closed") and
            _recognize_circular_path(candidate_path.get("points", []), False, min_arc_degrees=3.0)
        )
        fragmented_by_index = {min(item["indices"]): item for item in fragmented}
        for path_index, path in enumerate(merged_paths):

            if (
                path_index in consumed_fragment_indices
                and path_index not in fragmented_by_index
            ):
                continue

            if (
                path_index in consumed_dash_indices
                and path_index not in dash_groups_by_start
            ):
                continue

            if path_index in dash_groups_by_start:

                grouped_dash = dash_groups_by_start[path_index]

                segments = []

                for segment in grouped_dash["segments"]:

                    segments.append([
                        _convert_xy(
                            (segment[0]["x"], segment[0]["y"]),
                            page_height,
                            scale
                        ),
                        _convert_xy(
                            (segment[1]["x"], segment[1]["y"]),
                            page_height,
                            scale
                        )
                    ])

                entities.append({
                    "kind": "multiline",
                    "segments": segments,
                    "color": grouped_dash["color"],
                    "layer": grouped_dash["layer"],
                    "linetype": grouped_dash.get(
                        "linetype", "Continuous"
                    ),
                    "dashPattern": grouped_dash.get(
                        "dash_pattern", []
                    ),
                    "sourceWidth": grouped_dash.get("width", 0.0),
                    "sourcePointCount": len(segments) * 2,
                    "sourceFragmentCount": grouped_dash["fragmentCount"],
                    "physicalDashSegments": True,
                    "closed": False
                })

                recognition_stats["unchangedPaths"] += 1
                continue
            if path_index in consumed_fragment_indices and path_index not in fragmented_by_index:
                continue
            if path_index in fragmented_by_index:
                grouped = fragmented_by_index[path_index]
                center = _convert_xy(grouped["center"], page_height, scale)
                source_points = [_convert_xy(point, page_height, scale) for point in grouped["sourcePoints"]]
                common = {
                    "color": path["color"],
                    "layer": path["layer"],
                    "linetype": grouped.get(
                        "linetype", path.get("linetype", "Continuous")
                    ),
                    "dashPattern": grouped.get(
                        "dash_pattern", path.get("dash_pattern", [])
                    ),
                    "sourceWidth": path.get("width", 0.0),

                    # Store count only. Do not duplicate source coordinates.
                    "sourcePointCount": len(source_points),

                    "closed": grouped["kind"] == "circle",
                    "sourceFragmentCount": grouped["fragmentCount"]
                }
                if grouped["kind"] == "circle":
                    entities.append(dict(common, kind="circle", center=center,
                                         radius=round(grouped["radius"] * scale, 6)))
                    recognition_stats["circles"] += 1
                    recognition_stats["fragmentedCircles"] += 1
                else:
                    entities.append(dict(common, kind="arc", center=center,
                        radius=round(grouped["radius"] * scale, 6),
                        startAngle=round((-grouped["startAngle"]) % (2*math.pi), 10),
                        sweep=round(grouped["sweep"], 10), direction=-1))
                    recognition_stats["arcs"] += 1
                    recognition_stats["fragmentedArcs"] += 1
                recognition_stats["fragmentGroups"] += 1
                continue
            points = path["points"]
            converted = [_convert_xy(point, page_height, scale) for point in points]
            circular = _recognize_circular_path(points, bool(path["closed"]))
            common = {
                "color": path["color"],
                "layer": path["layer"],
                "linetype": path.get("linetype", "Continuous"),
                "dashPattern": path.get("dash_pattern", []),
                "sourceWidth": path.get("width", 0.0),

                # Actual coordinates are already stored in the points field.
                "sourcePointCount": len(converted),

                "closed": bool(path["closed"])
            }
            if circular:
                center = _convert_xy(circular["center"], page_height, scale)
                if circular["kind"] == "circle":
                    entities.append(dict(common, kind="circle", center=center,
                                         radius=round(circular["radius"] * scale, 6)))
                    recognition_stats["circles"] += 1
                else:
                    # Convert the PDF's downward-positive Y angles into CAD's
                    # upward-positive XY plane and reverse sweep direction.
                    entities.append(dict(common, kind="arc", center=center,
                        radius=round(circular["radius"] * scale, 6),
                        startAngle=round((-circular["startAngle"]) % (2*math.pi), 10),
                        sweep=round(circular["sweep"], 10),
                        direction=-int(circular["direction"])))
                    recognition_stats["arcs"] += 1
                continue
            kind = "line" if len(converted) == 2 else "polyline"
            entities.append(dict(common, kind=kind, points=converted))
            recognition_stats["unchangedPaths"] += 1

        # Preserve selectable/editable text as SAFAR EDGE TEXT sprite entities.
        text_dict = page.get_text("dict")
        for block in text_dict.get("blocks", []):
            if block.get("type") != 0:
                continue
            for line in block.get("lines", []):
                for span in line.get("spans", []):
                    text = (span.get("text") or "").strip()
                    bbox = span.get("bbox")
                    if not text or not bbox:
                        continue
                    x0, y0, x1, y1 = map(float, bbox)
                    size = max(0.25, float(span.get("size") or (y1 - y0) or 10.0)) * scale
                    font_name = str(span.get("font") or "Arial")[:100]
                    used_font_names.add(font_name)
                    color = int(span.get("color") or 0)
                    direction = line.get("dir") or (1.0, 0.0)
                    # PyMuPDF bbox is the authoritative text extent. Do not
                    # substitute canvas.measureText() for PDF world dimensions.
                    dx, dy = float(direction[0]), float(direction[1])
                    rotation = math.atan2(-dy, dx)
                    entities.append({"kind": "text", "text": text,
                                     "x": round(((x0 + x1) / 2) * scale, 6),
                                     "y": round((page_height - (y0 + y1) / 2) * scale, 6),
                                     "width": round(max(0.1, x1 - x0) * scale, 6),
                                     "textHeight": round(max(0.1, y1 - y0) * scale, 6),
                                     "height": round(size, 6), "color": color,
                                     "font": font_name,
                                     "fontFlags": int(span.get("flags") or 0),
                                     "rotation": round(rotation, 8),
                                     "bbox": [round(v * scale, 6) for v in (x0, y0, x1, y1)],
                                     "layer": "PDF_TEXT"})

        # Extract embedded fonts referenced by this page. Font bytes are returned
        # transiently to the browser and loaded with FontFace; no font binaries
        # are written to the user's project or bundled as static assets.
        font_assets = {}
        for font_info in page.get_fonts(full=True):
            xref = int(font_info[0])
            base_name = str(font_info[3] or "")[:100]
            if not base_name or base_name not in used_font_names or base_name in font_assets:
                continue
            try:
                extracted_name, extension, _font_type, font_bytes = doc.extract_font(xref)
                if not font_bytes or extension.lower() not in ("ttf", "otf"):
                    continue
                if len(font_bytes) > 2 * 1024 * 1024:
                    continue
                font_assets[base_name] = {
                    "format": "truetype" if extension.lower() == "ttf" else "opentype",
                    "data": base64.b64encode(font_bytes).decode("ascii")
                }
            except Exception:
                continue

        linetype_stats = {}
        for entity in entities:
            if entity.get("kind") in ("line", "polyline", "arc", "circle"):
                name = entity.get("linetype", "Continuous")
                linetype_stats[name] = linetype_stats.get(name, 0) + 1

        return {"page": page_number, "totalPages": total_pages,
                "pageWidth": round(float(page.rect.width) * scale, 6),
                "pageHeight": round(page_height * scale, 6),
                "entities": entities, "skippedItems": skipped,
                "geometryStats": {
                    "sourcePathCount": len(raw_paths),
                    "mergedPathCount": len(merged_paths),
                    "regularLineCount": regular_line_count,
                    "polylineCount": polyline_count,
                    "recognition": recognition_stats,
                    "reductionPercent": round(
                        (1 - (len(merged_paths) / max(1, len(raw_paths)))) * 100, 2
                    )
                },
                "linetypeStats": linetype_stats,
                "fontAssets": font_assets}
    finally:
        doc.close()
