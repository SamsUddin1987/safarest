"""Extract vector paths and text from a PDF page for SAFAR EDGE CAD."""
import math
import base64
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


def extract_pdf_page(pdf_bytes, page_number=1, scale=1.0):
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
                    if closed and (abs(clean[0][0]-clean[-1][0]) > 1e-6 or abs(clean[0][1]-clean[-1][1]) > 1e-6):
                        clean.append(clean[0])
                    paths.append({"points": [_convert_xy(p, page_height, scale) for p in clean],
                                  "closed": bool(closed)})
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
                    corners = [(rect.x0, rect.y0), (rect.x1, rect.y0), (rect.x1, rect.y1), (rect.x0, rect.y1), (rect.x0, rect.y0)]
                    paths.append({"points": [_convert_xy(p, page_height, scale) for p in corners], "closed": True})
                elif kind == "qu":
                    flush(False)
                    q = item[1]
                    corners = [_xy(q.ul), _xy(q.ur), _xy(q.lr), _xy(q.ll), _xy(q.ul)]
                    paths.append({"points": [_convert_xy(p, page_height, scale) for p in corners], "closed": True})
                else:
                    skipped += 1
            flush(bool(drawing.get("closePath")))

            color = _color_hex(drawing.get("color"))
            layer = str(drawing.get("layer") or "PDF_VECTOR")[:120]
            for path in paths:
                entities.append({"kind": "polyline", "points": path["points"],
                                 "closed": path["closed"], "color": color, "layer": layer})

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

        return {"page": page_number, "totalPages": total_pages,
                "pageWidth": round(float(page.rect.width) * scale, 6),
                "pageHeight": round(page_height * scale, 6),
                "entities": entities, "skippedItems": skipped,
                "fontAssets": font_assets}
    finally:
        doc.close()
