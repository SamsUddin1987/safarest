/* SAFAREST SEIE 0.4.0 — visual PDF geometry review panel.
 * Mounts inside the existing CAD side panel. Uses the 0.3.0 review API;
 * does not mutate CAD geometry, selection, Undo/Redo, or project files.
 */
(function (global) {
  "use strict";

  const VERSION = "0.4.0";
  const PANEL_ID = "safarest-pdf-review-panel";
  const CLASS_OPTIONS = [
    ["circle", "Circle"],
    ["arc", "Arc"],
    ["line", "Line"],
    ["polyline", "Polyline"],
    ["dashed_line", "Dashed line"],
    ["dotted_line", "Dotted line"],
    ["center_line", "Centre line"],
    ["hidden_line", "Hidden line"],
    ["continuous_line", "Continuous line"],
    ["text", "Text"],
    ["other", "Other"]
  ];

  let panel = null;
  let busy = false;

  function el(tag, attrs, text) {
    const node = global.document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (key) {
      if (key === "className") node.className = attrs[key];
      else if (key === "style") node.style.cssText = attrs[key];
      else if (key === "type" || key === "title" || key === "id") node[key] = attrs[key];
      else node.setAttribute(key, attrs[key]);
    });
    if (text != null) node.textContent = text;
    return node;
  }

  function makePanel() {
    const existing = global.document.getElementById(PANEL_ID);
    if (existing) {
      panel = existing;
      return panel;
    }

    panel = el("section", {
      id: PANEL_ID,
      style: "flex:none;display:flex;flex-direction:column;gap:6px;padding:7px;background:rgba(20,29,40,.98);border:1px solid #52677d;border-radius:5px;color:#e6edf3;font:10px Segoe UI,Arial,sans-serif;pointer-events:auto;"
    });

    const heading = el("div", {
      style: "display:flex;align-items:center;justify-content:space-between;gap:5px;color:#9fe8e0;font-weight:700;font-size:9px;letter-spacing:.07em;"
    });
    heading.appendChild(el("span", {}, "PDF RECOGNITION REVIEW"));
    heading.appendChild(el("span", {
      id: "seie-pdf-review-version",
      style: "color:#9aa8b5;font-weight:500;letter-spacing:0;"
    }, VERSION));
    panel.appendChild(heading);

    panel.appendChild(el("div", {
      id: "seie-pdf-review-selection",
      style: "padding:6px;background:#101923;border:1px solid #34475a;border-radius:4px;color:#cbd5df;line-height:1.4;"
    }, "Select an imported PDF entity to review its recognition."));

    const details = el("div", {
      id: "seie-pdf-review-details",
      style: "display:grid;grid-template-columns:1fr 1fr;gap:4px;"
    });
    panel.appendChild(details);

    const classLabel = el("label", {
      style: "display:grid;gap:3px;color:#cbd5df;"
    }, "Correct classification");
    const classSelect = el("select", {
      id: "seie-pdf-review-class",
      style: "width:100%;min-width:0;padding:5px;background:#101923;color:#edf4fa;border:1px solid #52677d;border-radius:3px;"
    });
    CLASS_OPTIONS.forEach(function (option) {
      classSelect.appendChild(el("option", { value: option[0] }, option[1]));
    });
    classLabel.appendChild(classSelect);
    panel.appendChild(classLabel);

    const noteLabel = el("label", {
      style: "display:grid;gap:3px;color:#cbd5df;"
    }, "Review note / rejection reason");
    const note = el("textarea", {
      id: "seie-pdf-review-note",
      rows: "2",
      style: "width:100%;box-sizing:border-box;resize:vertical;padding:5px;background:#101923;color:#edf4fa;border:1px solid #52677d;border-radius:3px;font:10px Segoe UI,Arial,sans-serif;"
    });
    note.placeholder = "Optional for approval/correction; required for rejection";
    noteLabel.appendChild(note);
    panel.appendChild(noteLabel);

    const buttons = el("div", {
      style: "display:grid;grid-template-columns:1fr 1fr;gap:4px;"
    });
    const approve = el("button", {
      id: "seie-pdf-review-approve",
      type: "button",
      style: "padding:6px 3px;background:#14532d;color:#ecfdf5;border:1px solid #22c55e;border-radius:3px;font-weight:700;cursor:pointer;"
    }, "Approve");
    const correct = el("button", {
      id: "seie-pdf-review-correct",
      type: "button",
      style: "padding:6px 3px;background:#164e63;color:#ecfeff;border:1px solid #22d3ee;border-radius:3px;font-weight:700;cursor:pointer;"
    }, "Correct");
    const reject = el("button", {
      id: "seie-pdf-review-reject",
      type: "button",
      style: "grid-column:1 / -1;padding:6px 3px;background:#7f1d1d;color:#fef2f2;border:1px solid #f87171;border-radius:3px;font-weight:700;cursor:pointer;"
    }, "Reject recognition");
    buttons.append(approve, correct, reject);
    panel.appendChild(buttons);

    panel.appendChild(el("div", {
      id: "seie-pdf-review-status",
      role: "status",
      "aria-live": "polite",
      style: "min-height:25px;padding:5px;background:#101923;border-radius:3px;color:#aebdca;line-height:1.4;overflow-wrap:anywhere;"
    }, "Review actions store feedback only; they do not change CAD geometry."));

    approve.addEventListener("click", function () { submit("approval"); });
    correct.addEventListener("click", function () { submit("correction"); });
    reject.addEventListener("click", function () { submit("rejection"); });

    return panel;
  }

  function mount() {
    const host = global.document.getElementById("safar-cad-side-panel");
    if (!host) return false;
    const node = makePanel();
    if (node.parentElement !== host) host.appendChild(node);
    return true;
  }

  function setStatus(message, kind) {
    if (!panel) return;
    const status = panel.querySelector("#seie-pdf-review-status");
    if (!status) return;
    status.textContent = message;
    status.style.color = kind === "error" ? "#fca5a5" : kind === "success" ? "#86efac" : "#aebdca";
  }

  function addDetail(host, label, value) {
    const item = el("div", {
      style: "min-width:0;padding:5px;background:#101923;border-radius:3px;"
    });
    item.appendChild(el("div", {
      style: "color:#91a2b4;font-size:8px;margin-bottom:2px;"
    }, label));
    item.appendChild(el("div", {
      style: "color:#edf4fa;overflow-wrap:anywhere;"
    }, value == null || value === "" ? "—" : String(value)));
    host.appendChild(item);
  }

  function refresh() {
    if (!mount()) return;
    const api = global.SAFARESTPdfReview;
    const selection = api && typeof api.selected === "function"
      ? api.selected()
      : { selected_pdf_entity_count: 0, entities: [] };
    const entities = Array.isArray(selection.entities) ? selection.entities : [];
    const count = Number(selection.selected_pdf_entity_count) || 0;

    const summary = panel.querySelector("#seie-pdf-review-selection");
    const details = panel.querySelector("#seie-pdf-review-details");
    const correctButton = panel.querySelector("#seie-pdf-review-correct");
    const approveButton = panel.querySelector("#seie-pdf-review-approve");
    const rejectButton = panel.querySelector("#seie-pdf-review-reject");

    summary.textContent = count
      ? count + " imported PDF entity" + (count === 1 ? "" : "ies") + " selected."
      : "Select an imported PDF entity to review its recognition.";

    details.replaceChildren();
    if (count) {
      const first = entities[0] || {};
      addDetail(details, "Detected class", first.detected_class || "unknown");
      addDetail(details, "Linetype", first.linetype || "unknown");
      addDetail(details, "Source points", first.source_point_count);
      addDetail(details, "Vertices", first.vertex_count);
      addDetail(details, "Layer", first.layer || "—");
      addDetail(details, "Source reference", first.source_ref ? first.source_ref.slice(0, 42) : "—");
      addDetail(details, "Selected", count);
      const detected = String(first.detected_class || "").toLowerCase();
      const inferredClass = detected.indexOf("circle") >= 0 ? "circle"
        : detected.indexOf("arc") >= 0 ? "arc"
        : detected.indexOf("dashed") >= 0 ? "dashed_line"
        : detected.indexOf("dotted") >= 0 ? "dotted_line"
        : detected.indexOf("center") >= 0 || detected.indexOf("centre") >= 0 ? "center_line"
        : detected.indexOf("hidden") >= 0 ? "hidden_line"
        : detected.indexOf("polyline") >= 0 ? "polyline"
        : detected.indexOf("line") >= 0 ? "line"
        : "other";
      panel.querySelector("#seie-pdf-review-class").value = inferredClass;
      if (count > 1) {
        addDetail(details, "Review scope", "Same decision for all selected");
      }
    }

    const hasSelection = count > 0;
    [approveButton, rejectButton].forEach(button => {
      button.disabled = !hasSelection || busy;
      button.style.opacity = button.disabled ? ".45" : "1";
      button.style.cursor = button.disabled ? "not-allowed" : "pointer";
    });

    // A single corrected class must not be applied to a mixed multi-selection.
    correctButton.disabled = !hasSelection || count !== 1 || busy;
    correctButton.style.opacity = correctButton.disabled ? ".45" : "1";
    correctButton.style.cursor = correctButton.disabled ? "not-allowed" : "pointer";

    if (count > 1) {
      setStatus("Approval/rejection can cover the selection. Correct one entity at a time so different geometry classes are not accidentally assigned together.");
    } else if (!count) {
      setStatus("Review actions store feedback only; they do not change CAD geometry.");
    }
  }

  async function submit(decision) {
    const api = global.SAFARESTPdfReview;
    if (!api) {
      setStatus("PDF review API is not loaded. Check the SEIE script order.", "error");
      return;
    }
    const count = api.selected().selected_pdf_entity_count;
    if (!count) {
      setStatus("Select at least one imported PDF entity first.", "error");
      return;
    }
    if (decision === "correction" && count !== 1) {
      setStatus("Select exactly one PDF entity before correcting its class.", "error");
      return;
    }

    const note = panel.querySelector("#seie-pdf-review-note").value.trim();
    if (decision === "rejection" && !note) {
      setStatus("Enter a reason before rejecting recognition.", "error");
      return;
    }

    busy = true;
    refresh();
    setStatus("Submitting review…");
    try {
      let result;
      if (decision === "approval") {
        result = await api.approveSelected();
      } else if (decision === "correction") {
        const correctedClass = panel.querySelector("#seie-pdf-review-class").value;
        result = await api.correctSelected(correctedClass, note);
      } else {
        result = await api.rejectSelected(note);
      }
      setStatus(
        "Saved " + result.decision + " for " + result.reviewed_entity_count +
        " entity/entities. Event ID: " + result.event_id,
        "success"
      );
      panel.querySelector("#seie-pdf-review-note").value = "";
    } catch (error) {
      setStatus(error && error.message ? error.message : "Unable to save review.", "error");
    } finally {
      busy = false;
      refresh();
    }
  }

  global.SAFARESTPdfReviewPanel = Object.freeze({
    version: VERSION,
    mount: mount,
    refresh: refresh
  });

  // The CAD side panel is normally created during workspace initialization.
  // Mount immediately when available; the CAD selection refresh hook mounts
  // again safely if initialization creates it later.
  if (global.document.readyState === "loading") {
    global.document.addEventListener("DOMContentLoaded", refresh, { once: true });
  } else {
    refresh();
  }
  console.info("SAFAREST PDF geometry review panel ready: " + VERSION);
})(window);
