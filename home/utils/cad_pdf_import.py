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
        for path in merged_paths:
            points = path["points"]
            converted = [_convert_xy(point, page_height, scale) for point in points]
            # A two-vertex path is a native LINE entity. Three or more connected
            # vertices are one native POLYLINE entity.
            kind = "line" if len(converted) == 2 else "polyline"
            entities.append({
                "kind": kind,
                "points": converted,
                "closed": bool(path["closed"]),
                "color": path["color"],
                "layer": path["layer"],
                "linetype": path.get("linetype", "Continuous"),
                "dashPattern": path.get("dash_pattern", []),
                "sourceWidth": path.get("width", 0.0)
            })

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
            if entity.get("kind") in ("line", "polyline"):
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
                    "reductionPercent": round(
                        (1 - (len(merged_paths) / max(1, len(raw_paths)))) * 100, 2
                    )
                },
                "linetypeStats": linetype_stats,
                "fontAssets": font_assets}
    finally:
        doc.close()
