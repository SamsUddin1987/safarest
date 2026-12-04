import json
from django.shortcuts import render
from django.http import HttpResponse, JsonResponse, StreamingHttpResponse
import os
import tempfile
import subprocess
from pathlib import Path
from django.conf import settings
from django.views.decorators.csrf import ensure_csrf_cookie

# PDF UTILITIES
from .utils.pdf_mergefile import handle_mergefile_request
from .utils.pdf_mergepage import handle_mergepage_request
from .utils.pdf_split import handle_split_request
from .utils.pdf_rotate import handle_rotate_request
from .utils.pdf_crop import handle_crop_request
from .utils.pdf_unlock import handle_unlock_request
from .utils.pdf_lock import handle_lock_request
from .utils.pdf_shade import handle_shade_request, save_shade_sample
from .utils.pdf_to_word import handle_pdf_to_word_request
from .utils.cad_pdf_import import extract_pdf_page

# =========================
# GENERAL PAGES
# =========================

def home(request):
    return render(request, "home.html")

def about(request):
    return render(request, "about.html")

def assistant(request):
    return render(request, "assistant.html")

# =========================
# SAFAR EDGE PWA SERVICE WORKER
# =========================

def safaredge_service_worker(request):

    worker_path = (
        Path(settings.BASE_DIR)
        / "home"
        / "static"
        / "service-worker.js"
    )

    if not worker_path.exists():
        return HttpResponse(
            "Service worker file not found.",
            status=404
        )

    content = worker_path.read_text(encoding="utf-8")

    response = HttpResponse(
        content,
        content_type="application/javascript"
    )

    # Allow service worker to control the entire website.
    response["Service-Worker-Allowed"] = "/"

    # Prevent stale service worker scripts.
    response["Cache-Control"] = "no-cache"

    return response

# =========================
# UNIFIED ESTIMATION & CAD WORKSPACE
# =========================

@ensure_csrf_cookie
def workspace_view(request, tool_type='cad_default'):
    title_map = {
        'cad_default': 'CAD & Sheet Workspace',
        'footing': 'Footing Estimation',
        'beam': 'Beam Estimation',
        'column': 'Column Estimation',
        'slab': 'Slab Estimation',
        'retaining_wall': 'Retaining Wall Estimation',
        'sample': 'Sample Estimation',
    }
    
    context = {
        'tool_title': title_map.get(tool_type, 'CAD Workspace'),
        'tool_type': tool_type,
    }
    
    # Unified template for both CAD & Estimation submenus.
    # This workspace contains inline menu logic and frequently updated CAD
    # modules, so ask browsers/CDNs to revalidate the HTML on every visit.
    response = render(request, 'cad_workspace.html', context)
    response["Cache-Control"] = "no-store, no-cache, must-revalidate, max-age=0"
    response["Pragma"] = "no-cache"
    response["Expires"] = "0"
    return response

# Backward-compatibility alias (in case legacy URLs call cad_workspace)
cad_workspace = workspace_view

# =========================
# QA/QC
# =========================

def qaqc_moisture(request):
    return render(request, "qaqc/moisture.html")

def qaqc_sieve(request):
    return render(request, "qaqc/sieve.html")

def qaqc_cube(request):
    return render(request, "qaqc/cube.html")

def qaqc_silt(request):
    return render(request, "qaqc/silt.html")

def qaqc_bulkage(request):
    return render(request, "qaqc/bulkage.html")

# =========================
# SURVEY
# =========================

def sur_sympson(request):
    return render(request, "survey/sympson.html")

def sur_area(request):
    return render(request, "survey/area.html")

# =========================
# CIVIL APTITUDE
# =========================

def apt_weight(request):
    return render(request, "aptitude/weight.html")

def apt_area(request):
    return render(request, "aptitude/area.html")

def apt_volume(request):
    return render(request, "aptitude/volume.html")

# =========================
# PDF TOOLS
# =========================

def pdf_mergefile(request):
    return handle_mergefile_request(request)

def pdf_mergepage(request):
    return handle_mergepage_request(request)

def pdf_split(request):
    return handle_split_request(request)

def pdf_rotate(request):
    return handle_rotate_request(request)

def pdf_crop(request):
    return handle_crop_request(request)

def pdf_unlock(request):
    return handle_unlock_request(request)

def pdf_lock(request):
    return handle_lock_request(request)

def pdf_shade(request):
    return handle_shade_request(request)

def pdf_to_word(request):
    return handle_pdf_to_word_request(request)

# =========================
# UTILS
# =========================

def pdf_save_shade(request):
    return save_shade_sample(request)

def download_file(request):
    return HttpResponse("Download is handled via the Merge button.")

# ==========================================
# DWG TO DXF CONVERSION
# ==========================================

def cad_convert_dwg(request):
    if request.method != "POST" or "file" not in request.FILES:
        return JsonResponse(
            {"error": "Please upload a DWG file."},
            status=400
        )

    uploaded = request.FILES["file"]

    if Path(uploaded.name).suffix.lower() != ".dwg":
        return JsonResponse(
            {"error": "Only DWG files can be converted."},
            status=400
        )

    converter = settings.ODA_CONVERTER_PATH

    if not converter or not Path(converter).is_file():
        return JsonResponse({
            "error": "ODA File Converter is not configured."
        }, status=501)

    with tempfile.TemporaryDirectory() as tmp:

        input_dir = Path(tmp) / "input"
        output_dir = Path(tmp) / "output"

        input_dir.mkdir()
        output_dir.mkdir()

        source = input_dir / Path(uploaded.name).name

        with source.open("wb") as destination:
            for chunk in uploaded.chunks():
                destination.write(chunk)

        try:
            subprocess.run(
                [
                    converter,
                    str(input_dir),
                    str(output_dir),
                    "ACAD2018",
                    "DXF",
                    "0",
                    "1",
                    "1"
                ],
                check=True,
                capture_output=True,
                text=True,
                timeout=120
            )

        except subprocess.TimeoutExpired:
            return JsonResponse(
                {"error": "DWG conversion timed out."},
                status=504
            )

        except (subprocess.CalledProcessError, OSError) as exc:
            return JsonResponse(
                {"error": str(exc)[:500]},
                status=500
            )

        converted = next(output_dir.rglob("*.dxf"), None)

        if converted is None:
            return JsonResponse(
                {"error": "DXF conversion failed."},
                status=500
            )

        response = HttpResponse(
            converted.read_bytes(),
            content_type="application/dxf"
        )

        response["Content-Disposition"] = (
            'attachment; filename="converted.dxf"'
        )

        return response

# ==========================================
# VECTOR PDF TO EDITABLE SAFAR EDGE ENTITIES
# ==========================================
def cad_import_pdf(request):
    if request.method != "POST" or "file" not in request.FILES:
        return JsonResponse({"error": "Please select a PDF file."}, status=400)
    uploaded = request.FILES["file"]
    if Path(uploaded.name).suffix.lower() != ".pdf":
        return JsonResponse({"error": "Only PDF files can be imported."}, status=400)
    if uploaded.size > 50 * 1024 * 1024:
        return JsonResponse({"error": "PDF is larger than the 50 MB import limit."}, status=413)
    try:
        page_number = int(request.POST.get("page", "1"))
        scale = float(request.POST.get("scale", "1"))
        if not (0.000001 <= scale <= 1000000) or not (scale == scale):
            raise ValueError("Scale must be a positive finite number.")
        # Django stores larger uploads in a temporary file. Let PyMuPDF open
        # that path directly instead of duplicating the full PDF in RAM.
        if hasattr(uploaded, "temporary_file_path"):
            pdf_source = uploaded.temporary_file_path()
        else:
            pdf_source = uploaded.read()
        payload = extract_pdf_page(pdf_source, page_number, scale)
        if not payload["entities"]:
            return JsonResponse({"error": "No vector paths or selectable text were found on this PDF page. It may be a scanned image; use it as a tracing reference."}, status=422)
        # Stage 1A: transfer the extraction as newline-delimited JSON records.
        # The extraction function still materializes its entity list; Stage 1B
        # will remove that server-side materialization. This stage avoids one
        # monolithic JSON response and lets the client receive bounded chunks.
        max_pdf_entities = 5_000_000
        entities = payload.pop("entities")
        if len(entities) > max_pdf_entities:
            return JsonResponse({
                "error": (
                    f"This PDF page contains {len(entities):,} entities; "
                    f"the current SAFAR EDGE design limit is {max_pdf_entities:,}."
                )
            }, status=413)
        if not entities:
            return JsonResponse({"error": "No vector paths or selectable text were found on this PDF page."}, status=422)

        # Keep individual transfer records bounded. The browser consumes
        # each record progressively for fresh imports instead of retaining
        # a second full-page entity array.
        chunk_size = 500
        def stream_records():
            yield json.dumps({"type": "meta", "data": payload}, separators=(",", ":")) + "\n"
            for offset in range(0, len(entities), chunk_size):
                yield json.dumps({"type": "entities", "data": entities[offset:offset + chunk_size]}, separators=(",", ":")) + "\n"
            yield json.dumps({"type": "complete", "count": len(entities)}, separators=(",", ":")) + "\n"

        response = StreamingHttpResponse(stream_records(), content_type="application/x-ndjson; charset=utf-8")
        response["Cache-Control"] = "no-store"
        response["X-Accel-Buffering"] = "no"
        response["X-PDF-Entity-Count"] = str(len(entities))
        response["X-PDF-Stream-Chunk-Size"] = str(chunk_size)
        response["X-PDF-Import-Mode"] = "ndjson-progressive-client"
        return response
    except ValueError as exc:
        return JsonResponse({"error": str(exc)}, status=400)
    except Exception as exc:
        return JsonResponse({"error": "Unable to read PDF: " + str(exc)[:300]}, status=400)
